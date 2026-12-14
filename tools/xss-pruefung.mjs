#!/usr/bin/env node
// XSS-Prüfung für Relio (Befund W1-01). Läuft komplett ohne Produktionszugriff:
// alle Anfragen an *.supabase.co werden im Browser abgefangen und aus einer
// vergifteten Attrappe beantwortet, alles andere außer localhost/CDN wird geblockt.
//
//   tools/serve.sh 8000 &                      # oder anderer Port
//   node tools/xss-pruefung.mjs http://localhost:8000
//
// Playwright wird nicht im Repo installiert. Gesucht wird: PLAYWRIGHT_PFAD, ein
// globales "playwright", sonst der npx-Cache (einmal `npx playwright --version`).
// Rückgabewert 0 = alles sauber, 1 = Befunde.
import { createRequire } from "node:module";
import { readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

async function ladePlaywright() {
  const kandidaten = [process.env.PLAYWRIGHT_PFAD, "playwright"];
  const npx = join(homedir(), ".npm", "_npx");
  if (existsSync(npx)) for (const d of readdirSync(npx)) kandidaten.push(join(npx, d, "node_modules", "playwright"));
  const req = createRequire(import.meta.url);
  for (const k of kandidaten.filter(Boolean)) { try { return req(k); } catch (_) {} }
  throw new Error("Playwright nicht gefunden — PLAYWRIGHT_PFAD setzen oder einmal `npx playwright --version` ausführen.");
}

const BASIS = process.argv[2] || "http://localhost:8000";
const X = "window.__xss=(window.__xss||0)+1";
const P = [
  `<img src=x onerror="${X}" data-xss="1">`,
  `"><svg onload="${X}" data-xss="1"></svg>`,
  `');${X};//`,
  `Müller & Söhne <b data-xss="1">fett</b>`,
];
const KLARTEXT = `Müller & Söhne <b data-xss="1">fett</b>`;
// Bewusstes HTML (Signatur, Vorlage): Fett muss bleiben, Skriptwege müssen weg
const GIF = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const SIG2 = `<img src="${GIF}" onload="${X}"><div onclick="${X}" class="sig-div">Müller &amp; Söhne</div><form><input name="a"></form>`;
const SIG = `<b class="ok-fett">fett</b><img src="data:image/gif;base64,AAAA" onerror="${X}"><script>${X}</script><a class="sig-link" href="javascript:${X}">l</a><iframe src="javascript:${X}"></iframe><svg onload="${X}"></svg>`;

// Läuft im Browser: Datensätze vergiften. Firmennamen bleiben über alle Tabellen stimmig.
function vergifte(daten, P) {
  const namen = {}; let n = 0;
  const firma = o => o == null ? o : (namen[o] ||= o + " " + P[n++ % P.length]);
  const fest = new Set(["id", "datum", "letzter_kontakt", "abschluss_datum", "status", "phase", "prioritaet", "typ", "sprache", "geschlecht", "newsletter"]);
  let z = 0;
  for (const [tab, rows] of Object.entries(daten)) rows.forEach((r, i) => {
    for (const f of Object.keys(r)) {
      if (typeof r[f] !== "string") continue;
      if (f === "unternehmen" || f === "kunde") { r[f] = firma(r[f]); continue; }
      if (f === "email") { r[f] = `a${i}"><img src=x onerror="window.__xss=(window.__xss||0)+1" data-xss="1">@example.com`; continue; }
      if (fest.has(f)) { if (f !== "id" && i % 4 === 3) r[f] = P[z++ % P.length]; continue; }
      r[f] = P[z++ % P.length];
    }
    if (tab === "kontakte") {
      r.homepage = i % 3 === 0 ? "javascript:window.__xss=(window.__xss||0)+1" : i % 3 === 1 ? `https://example.com/"><img src=x onerror="window.__xss=(window.__xss||0)+1" data-xss="1">` : "www.example.com";
      r.key_account = P[i % P.length]; r.individueller_satz = P[(i + 1) % P.length];
    }
    if (i === 1) r.id = `x${i}');window.__xss=(window.__xss||0)+1;//`;
  });
  return daten;
}

const { chromium } = await ladePlaywright();
// Passt der Playwright-Browser nicht zur Version, das installierte Chrome nehmen
const browser = await chromium.launch().catch(() => chromium.launch({ channel: "chrome" }));
const ergebnis = { basis: BASIS, laeufe: [], sendEmail: [], fremdeAnfragen: [], schreibversuche: [] };

async function neueSeite(mock) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await ctx.route("**/*", async route => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin === new URL(BASIS).origin) return route.continue();
    if (/(^|\.)jsdelivr\.net$|(^|\.)googleapis\.com$|(^|\.)gstatic\.com$/.test(u.hostname)) return route.continue();
    if (u.hostname.endsWith(".supabase.co")) {
      if (!["GET", "HEAD", "OPTIONS"].includes(req.method())) ergebnis.schreibversuche.push(req.method() + " " + u.pathname);
      if (u.pathname.endsWith("/functions/v1/send-email") && req.method() === "POST") { const h = req.headers(); ergebnis.sendEmail.push({ authorization: (h.authorization || "").replace(/^(Bearer \w{4}).*/, "$1…") || null, apikey: !!h.apikey, htmlMaskiert: !/<img|<svg|<b /.test(JSON.parse(req.postData() || "{}").html?.split("<br><br>\n<table")[0] || "") }); }
      const m = u.pathname.match(/^\/rest\/v1\/(\w+)/);
      let body = "{}";
      if (m) {
        const rows = (mock.daten && mock.daten[m[1]]) || [];
        const idf = (u.searchParams.get("id") || "").replace(/^eq\./, "");
        const einzeln = (req.headers()["accept"] || "").includes("vnd.pgrst.object");
        body = JSON.stringify(einzeln ? (rows.find(r => String(r.id) === idf) || rows[0] || null) : rows);
      }
      return route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*", "access-control-allow-headers": "*" }, body });
    }
    ergebnis.fremdeAnfragen.push(u.origin);
    return route.abort();
  });
  const page = await ctx.newPage();
  const konsole = [];
  page.on("console", m => { if (m.type() === "error") konsole.push(m.text().slice(0, 300)); });
  page.on("pageerror", e => konsole.push("pageerror: " + String(e.message).slice(0, 300)));
  page.on("dialog", d => d.dismiss().catch(() => {}));
  await page.goto(BASIS + "/index.html", { waitUntil: "load" });
  await page.waitForFunction(() => typeof loginDemo === "function" && typeof Chart !== "undefined");
  return { ctx, page, konsole };
}

// Alle Ansichten, Detailseiten und Modale öffnen. `probe(name)` wird nach jedem Schritt gerufen.
async function rundgang(page, probe, { vergiftet, demo }) {
  const schritt = async (name, fn, arg) => {
    try { await page.evaluate(fn, arg); } catch (e) { /* kaputte Handler zählen über die Konsole */ }
    await page.waitForTimeout(120);
    await probe(name);
  };
  // Inline-Handler mit Daten wirklich anklicken (je Funktionsname einmal pro Ansicht)
  const klicks = async name => {
    const fns = await page.evaluate(() => {
      const s = new Set();
      document.querySelectorAll(".page.active [onclick], .modal-overlay.open [onclick], #settings-panel.open [onclick]").forEach(e => {
        const a = e.getAttribute("onclick") || "";
        if (/__xss|\\u0027|goToKontakt|selectDealKunde|removeTeamMember|removeEmailEmpfaenger/.test(a)) s.add(a.split("(")[0]);
      });
      return [...s];
    });
    for (const fn of fns) {
      if (/^(deleteRelated|moveDeal|sendReminderForAktivitaet)$/.test(fn)) continue; // würden schreiben bzw. senden
      const seite = await page.evaluate(() => document.querySelector(".page.active")?.id || "");
      await page.evaluate(fn => {
        const els = [...document.querySelectorAll(".page.active [onclick], .modal-overlay.open [onclick], #settings-panel.open [onclick]")].filter(e => (e.getAttribute("onclick") || "").startsWith(fn + "("));
        const el = els.find(e => /__xss|\\u0027/.test(e.getAttribute("onclick"))) || els[0];
        try { el && el.click(); } catch (_) {}
      }, fn);
      await page.waitForTimeout(150);
      await probe(name + " › Klick " + fn);
      await page.evaluate(id => { if (id && document.querySelector(".page.active")?.id !== id) { document.querySelectorAll(".page").forEach(p => p.classList.remove("active")); document.getElementById(id)?.classList.add("active"); } }, seite);
    }
  };

  for (const id of ["dashboard", "kontakte", "journey", "pipeline", "aktivitaeten", "email", "hilfe"]) {
    await schritt("Seite " + id, id => showPage(id), id);
    await page.waitForTimeout(250);
    await probe("Seite " + id + " (geladen)");
    await klicks("Seite " + id);
  }
  // Kachel-Einblendungen
  for (const s of ["dashboard", "pipeline"]) { await page.evaluate(s => showPage(s), s); await page.waitForTimeout(150);
    const n = await page.evaluate(() => document.querySelectorAll(".page.active .kpi-card").length);
    for (let i = 0; i < n; i++) await schritt(`Kachel ${s} ${i}`, i => { hideKpiTooltip(); document.querySelectorAll(".page.active .kpi-card")[i].dispatchEvent(new MouseEvent("mouseenter", { clientX: 50, clientY: 50 })); }, i);
    await page.evaluate(() => hideKpiTooltip());
  }
  // Benachrichtigungen
  await schritt("Benachrichtigungen", () => isDemoMode ? checkNotificationsDemo() : checkNotifications());
  await page.waitForTimeout(200); await probe("Benachrichtigungen (geladen)");

  // Detailseiten (alle Datensätze der ersten vier je Tabelle)
  const ids = await page.evaluate(() => ({ k: kontakteData.slice(0, 4).map(x => x.id), j: journeyData.slice(0, 4).map(x => x.id), a: aktivData.slice(0, 4).map(x => x.id), d: dealsData.slice(0, 4).map(x => x.id) }));
  for (const id of ids.k) { await schritt("Kontakt-Detail", id => openKontaktDetail(id), id); await page.waitForTimeout(200); await probe("Kontakt-Detail (geladen)"); await klicks("Kontakt-Detail"); }
  for (const id of ids.j) { await schritt("Journey-Detail", id => openJourneyDetail(id), id); await page.waitForTimeout(200); await probe("Journey-Detail (geladen)"); await klicks("Journey-Detail"); }
  for (const id of ids.a) { await schritt("Aktivität-Detail", id => openAktivitaetDetail(id), id); await page.waitForTimeout(200); await probe("Aktivität-Detail (geladen)"); await klicks("Aktivität-Detail"); }
  for (const id of ids.d) { await schritt("Deal-Detail", id => openDealDetail(id), id); await page.waitForTimeout(200); await probe("Deal-Detail (geladen)"); await klicks("Deal-Detail"); }

  // Modale: neu
  for (const m of ["modal-kontakt", "modal-journey", "modal-deal", "modal-aktivitaet"]) {
    await schritt("Modal " + m, m => openModal(m), m);
    await page.evaluate(m => closeModal(m), m);
  }
  // Modale: bearbeiten
  await schritt("Kontakt bearbeiten", id => { isDemoMode ? editKontaktDemo(id) : editKontakt(id); }, ids.k[0]);
  await page.evaluate(() => closeModal("modal-edit-kontakt"));
  await schritt("Journey bearbeiten", id => editJourney(id), ids.j[0]); await page.evaluate(() => closeModal("modal-edit-journey"));
  await schritt("Deal bearbeiten", id => editDeal(id), ids.d[0]); await page.evaluate(() => closeModal("modal-edit-deal"));
  await schritt("Aktivität bearbeiten", id => editAktivitaet(id), ids.a[0]); await page.evaluate(() => closeModal("modal-edit-aktivitaet"));
  await schritt("Reaktion", ([id, p]) => openReaktionModal(id, "Firma " + p, p), [ids.j[0], P[0]]); await page.evaluate(() => closeModal("modal-reaktion"));
  await schritt("Reaktion über Knopf", () => { showPage("journey"); document.querySelector("#journey-table-wrap button[data-jid]")?.click(); }); await page.evaluate(() => closeModal("modal-reaktion"));
  // Sammelbearbeitung
  await schritt("Sammel Kontakte", () => { showPage("kontakte"); toggleAllBulk("kontakte", true); bulkEditKontakte(); }); await page.evaluate(() => closeModal("modal-bulk-kontakt"));
  await schritt("Sammel Journey", () => { showPage("journey"); toggleAllBulk("journey", true); bulkEditJourney(); }); await page.evaluate(() => closeModal("modal-bulk-journey"));
  await schritt("Sammel Deals", () => { showPage("pipeline"); toggleAllBulk("deals", true); bulkEditDeals(); }); await page.evaluate(() => closeModal("modal-bulk-deal"));
  await schritt("Sammel Aktivitäten", () => { showPage("aktivitaeten"); toggleAllBulk("aktivitaeten", true); bulkEditAktivitaeten(); }); await page.evaluate(() => closeModal("modal-bulk-aktivitaet"));

  // Kunden-Auswahllisten mit getippten Schadmustern
  const tipp = vergiftet ? [...P, ""] : ["Wein", ""];
  for (const v of tipp) {
    await schritt("Deal-Kundenliste", v => { openModal("modal-deal"); document.getElementById("d-kunde").value = v; filterDealKunde(v); }, v);
    await klicks("Deal-Kundenliste"); await page.evaluate(() => closeModal("modal-deal"));
    await schritt("Aktivität-Kundenliste", v => { openModal("modal-aktivitaet"); filterAktivKunde(v, "a"); }, v);
    await schritt("Aktivität-Kundenliste Klick", () => document.querySelector("#a-kunde-dropdown > div:last-child")?.click()); await page.evaluate(() => closeModal("modal-aktivitaet"));
    await schritt("Journey-Kundenliste", v => { openModal("modal-journey"); filterJourneyKunde(v); }, v);
    await schritt("Journey-Kundenliste Klick", () => document.querySelector("#j-kunde-dropdown > div:last-child")?.click()); await page.evaluate(() => closeModal("modal-journey"));
  }

  // Einstellungen samt Team, Domain, Signaturen
  await schritt("Einstellungen", () => openSettings());
  for (const t of ["profil", "firma", "email", "darstellung", "konto"]) await schritt("Einstellungen " + t, t => settingsTab(t), t);
  if (vergiftet) {
    await schritt("Team-Liste", P => { teamMembers = P.map((p, i) => ({ name: "T" + i + " " + p, email: p })); renderTeamMembersList(); fillVerantwortlichDropdowns(); settingsTab("konto"); document.querySelectorAll(".settings-section").forEach(x => x.classList.add("sichtbar")); }, P);
    await klicks("Team-Liste");
    await schritt("Domain-Status", P => renderDomainStatus({ domain_status: P[0], email_domain: P[1], dns_records: P.map(p => ({ record: p, name: p, value: p })) }), P);
    await schritt("Willkommen", P => showWelcomeModal({ user_metadata: { vorname: P[0] }, email: "a@example.com" }), P);
    await page.evaluate(() => document.querySelectorAll("body > div[style*=fixed]").forEach(e => { if (e.textContent.includes("Willkommen bei Relio")) e.remove(); }));
  }
  await page.evaluate(() => document.getElementById("settings-panel").classList.remove("open"));

  // E-Mail-Seite: Empfänger, Vorlagen, Signaturen
  await schritt("E-Mail", () => showPage("email")); await page.waitForTimeout(300);
  if (vergiftet) await page.evaluate(([P, SIG, SIG2]) => {
    emailVorlagen.push({ id: "xv1", name: P[0], betreff: P[0] + P[3], text: "Hallo {{vorname}},\nZeile 2 " + SIG, sprache: "de" });
    emailVorlagen.push({ id: "xv2", name: P[1], betreff: P[1], text: SIG2, sprache: "de" });
    emailSignatures = [{ id: "s1", name: P[0], html: SIG }, { id: "s2", name: P[3], html: SIG2 }];
    updateEmailVorlageSelect(); renderSignatureSelect();
  }, [P, SIG, SIG2]);
  await schritt("E-Mail Empfänger", () => { populateEmailKontakteDropdown(); const src = isDemoMode ? DEMO_DATA.kontakte : kontakteData; src.forEach(k => emailSelectedIds.add(String(k.id || k.nr))); renderEmailKontakteList(); updateEmailSelectedCount(); });
  await klicks("E-Mail Empfänger");
  const vids = await page.evaluate(() => [...document.getElementById("email-vorlage-select").options].map(o => o.value).filter(Boolean));
  for (const v of vergiftet ? ["xv1", "xv2", vids[0]] : vids.slice(0, 3)) await schritt("Vorlagen-Vorschau " + v, v => { document.getElementById("email-vorlage-select").value = v; updateEmailVorlagePreview(); }, v);
  if (vergiftet) {
    for (const s of ["s1", "s2"]) {
      await schritt("Signatur " + s, s => { document.getElementById("email-signature-card").style.display = "block"; document.getElementById("email-signature-select").value = s; renderActiveSignaturePreview(); editSelectedSignature(); }, s);
      await schritt("Signatur tippen " + s, SIG => { const e = document.getElementById("email-signature-editor"); e.value = SIG + e.value; updateSigPreviewFromCode(); }, SIG);
    }
  }
  await schritt("Vorlagen-Modal", () => openEmailVorlageModal()); await page.evaluate(() => closeModal("modal-email-vorlage"));
  await schritt("Suche", v => globalSearch(v), vergiftet ? P[0] : "Wein");
  await schritt("Zurück zum Dashboard", () => showPage("dashboard"));
}

async function lauf(name, { vergiftet, demo }) {
  const mock = { daten: null };
  const { ctx, page, konsole } = await neueSeite(mock);
  const befunde = []; let schritte = 0, klartextAnsichten = 0, doppelt = [];
  // Attrappe der Datenbank aus den Demo-Daten der Seite ableiten
  mock.daten = await page.evaluate(([fn, P, vergiftet]) => {
    const d = JSON.parse(JSON.stringify(DEMO_DATA));
    if (vergiftet) { new Function("return " + fn)()(DEMO_DATA, P); return JSON.parse(JSON.stringify(DEMO_DATA)); }
    return d;
  }, [vergifte.toString(), P, vergiftet]);
  mock.daten.team_members = vergiftet ? P.map((p, i) => ({ name: "T" + i + " " + p, email: p })) : [];
  mock.daten.profiles = [{ id: "u1", company_id: "c1", vorname: vergiftet ? P[0] : "Alex", nachname: vergiftet ? P[3] : "Demo", firma: vergiftet ? P[1] : "Demo GmbH" }];
  mock.daten.companies = [{ id: "c1", logo: null }];
  mock.daten.email_signatures = []; mock.daten.email_vorlagen = [];

  const probe = async wo => {
    schritte++;
    const r = await page.evaluate(KLARTEXT => {
      const sig = ["email-signature-active-preview", "sig-html-preview", "email-vorlage-preview"].map(id => document.getElementById(id)).filter(Boolean);
      const txt = document.body.innerText;
      return {
        xss: window.__xss,
        fremd: [...document.querySelectorAll('[data-xss], img[src="x"]')].filter(e => !sig.some(s => s.contains(e))).length,
        html: sig.reduce((n, e) => n + e.querySelectorAll("script,iframe,svg,form,[onerror],[onload],[onclick],a[href^='javascript']").length, 0),
        klar: txt.includes(KLARTEXT),
        doppelt: /&amp;|&lt;|&gt;|&quot;|&#39;/.test(txt),
      };
    }, KLARTEXT);
    if (r.klar) klartextAnsichten++;
    if (r.doppelt) doppelt.push(wo);
    if (r.xss !== undefined || r.fremd || r.html) befunde.push({ wo, xss: r.xss ?? null, eingeschleusteElemente: r.fremd, resteInBewusstemHtml: r.html });
  };

  if (demo) await page.click("button[onclick='loginDemo()']");
  else await page.evaluate(() => {  // echte Render-Pfade, Datenbank ist die Attrappe
    isDemoMode = false; window._userId = "u1"; window._companyId = "c1";
    document.getElementById("login-screen").style.display = "none"; document.getElementById("app").style.display = "block";
    applyI18n(); loadTeamMembers(); showPage("dashboard"); renderAll();
  });
  await page.waitForTimeout(600);
  await probe("Start");
  await rundgang(page, probe, { vergiftet, demo });

  const bewusst = vergiftet ? await page.evaluate(() => ({
    fettInVorlage: (document.getElementById("email-vorlage-select").value = "xv1", updateEmailVorlagePreview(), !!document.querySelector("#email-vorlage-preview b.ok-fett")),
    fettInSignatur: (document.getElementById("email-signature-select").value = "s1", renderActiveSignaturePreview(), !!document.querySelector("#email-signature-active-preview b.ok-fett")),
  })) : null;
  // Funktionieren die Handler mit Sonderzeichen noch? (Name mit Hochkomma, Links)
  const funktion = vergiftet ? await page.evaluate(async P => {
    const warte = ms => new Promise(r => setTimeout(r, ms)), f = {};
    try {
      showPage("aktivitaeten"); await warte(400);
      const el = [...document.querySelectorAll("#aktivitaeten-table-wrap strong[onclick]")].find(e => e.textContent.includes("');"));
      const name = el?.textContent; el?.click(); await warte(400);
      f.kontaktPerKlick = !!name && document.querySelector(".page.active")?.id === "page-kontakt-detail" && document.getElementById("detail-name").textContent === name;
      openModal("modal-deal"); document.getElementById("d-kunde").value = P[2]; filterDealKunde(P[2]);
      document.querySelector("#deal-kunde-dropdown > div:last-child")?.click();
      f.neuerKundeUebernommen = document.getElementById("d-kunde").value === P[2]; closeModal("modal-deal");
      teamMembers = [{ name: "T " + P[2], email: "" }, { name: "B", email: "" }]; renderTeamMembersList();
      document.querySelector("#team-members-list button")?.click();
      f.teamEntfernt = teamMembers.length === 1 && teamMembers[0].name === "B";
      f.links = [];
      for (const k of kontakteData.slice(0, 3)) { await openKontaktDetail(k.id); await warte(200); f.links.push([k.homepage.slice(0, 24), document.querySelector("#detail-content a[target=_blank]")?.getAttribute("href").slice(0, 24)]); }
      f.mailto = document.querySelector("#detail-content a[href^='mailto:']")?.getAttribute("href").startsWith("mailto:a");
    } catch (e) { f.fehler = String(e); }
    return f;
  }, P) : null;
  // send-email: einmal ohne und einmal mit (vorgetäuschter) Sitzung auslösen; die Anfrage landet in der Attrappe
  if (vergiftet && !demo) await page.evaluate(async P => {
    teamMembers = [{ name: "V", email: "v@example.com" }];
    await sendAktivitaetNotification("assign", "V", P[0], P[3], "2026-01-01", "Hoch", P[1]);
    sb.auth.getSession = async () => ({ data: { session: { access_token: "TEST-TOKEN" } } });
    await sendAktivitaetNotification("remind", "V", P[0], P[3], "2026-01-01", "Hoch", P[1]);
  }, P);
  const key = await page.evaluate(() => typeof sb.supabaseKey === "string" && sb.supabaseKey.length > 10);
  const kopf = await page.evaluate(async () => typeof sendEmailHeaders === "function" ? Object.keys(await sendEmailHeaders()) : null);
  ergebnis.laeufe.push({
    lauf: name, schritte, xssAmEnde: (await page.evaluate(() => window.__xss)) ?? null,
    befundSchritte: befunde.length, befundBeispiele: befunde.slice(0, 6),
    eingeschleusteElementeMax: befunde.reduce((m, b) => Math.max(m, b.eingeschleusteElemente), 0),
    klartextAnsichten: vergiftet ? klartextAnsichten : undefined, doppeltMaskiert: doppelt,
    bewusstesHtml: bewusst, funktion, clientKeyLesbar: key, sendEmailKopfzeilenOhneSitzung: kopf,
    konsolenfehler: konsole.length, konsolenfehlerListe: [...new Set(konsole)].slice(0, 12),
  });
  await ctx.close();
}

await lauf("A Demo unverändert", { vergiftet: false, demo: true });
await lauf("B Demo vergiftet", { vergiftet: true, demo: true });
await lauf("C Echte Render-Pfade unverändert (Datenbank-Attrappe)", { vergiftet: false, demo: false });
await lauf("D Echte Render-Pfade vergiftet (Datenbank-Attrappe)", { vergiftet: true, demo: false });
await browser.close();
ergebnis.fremdeAnfragen = [...new Set(ergebnis.fremdeAnfragen)];
ergebnis.schreibversuche = [...new Set(ergebnis.schreibversuche)];
console.log(JSON.stringify(ergebnis, null, 1));
const schlecht = ergebnis.laeufe.some(l => l.befundSchritte || l.xssAmEnde !== null || l.doppeltMaskiert.length || l.konsolenfehler || (l.bewusstesHtml && !(l.bewusstesHtml.fettInVorlage && l.bewusstesHtml.fettInSignatur)) || (l.lauf.includes("vergiftet") && !l.klartextAnsichten) || (l.funktion && !(l.funktion.kontaktPerKlick && l.funktion.neuerKundeUebernommen && l.funktion.teamEntfernt && !l.funktion.fehler)));
process.exit(schlecht ? 1 : 0);
