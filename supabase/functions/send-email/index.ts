// Relio CRM — Mailversand über Resend.
// Seit 14.12.2026 (Sicherheitsprüfung W1-03): nur mit angemeldetem Konto. Der öffentliche anon-Schlüssel reicht nicht.
const RESEND_API_KEY = Deno.env.get("RESEND_API_KEY");
const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY");
const ALLOWED_ORIGIN = "*";
const corsHeaders = {
  "Access-Control-Allow-Origin": ALLOWED_ORIGIN,
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Simple HTML -> plain text fallback so every email is multipart, not HTML-only.
function htmlToText(html: string) {
  return html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h[1-6])>/gi, "\n\n").replace(/<a[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, "$2 ($1)").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/\n{3,}/g, "\n\n").trim();
}

/** Angemeldetes Konto zum Token (null, wenn keins oder nur der anon-Schlüssel). Geprüft wird beim Auth-Server. */
async function angemeldet(req: Request): Promise<{ id: string } | null> {
  const auth = req.headers.get("authorization") || "";
  const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  if (!token || !SUPABASE_URL || !SUPABASE_ANON_KEY || token === SUPABASE_ANON_KEY) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, { headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY } });
    if (!r.ok) return null;
    const u = await r.json();
    return u && typeof u.id === "string" && u.id ? { id: u.id } : null;
  } catch {
    return null;
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);
  const konto = await angemeldet(req);
  if (!konto) return json({ error: "Bitte anmelden" }, 401);
  try {
    const body = await req.json();
    const { to, subject, html, from, fromName, replyTo, bcc, text, unsubscribeTo } = body;
    if (!to || !subject || !html) return json({ error: "to, subject und html sind erforderlich" }, 400);
    if (!RESEND_API_KEY) return json({ error: "RESEND_API_KEY nicht konfiguriert" }, 500);
    const fromAddress = from || "info@paironloop.com";
    const fromHeader = fromName ? `${fromName} <${fromAddress}>` : fromAddress;
    const unsubAddress = unsubscribeTo || fromAddress;
    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${RESEND_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: fromHeader,
        to: [to],
        bcc: bcc || undefined,
        reply_to: replyTo || fromAddress,
        subject,
        html,
        text: text || htmlToText(html),
        headers: { "List-Unsubscribe": `<mailto:${unsubAddress}?subject=Unsubscribe>` },
      }),
    });
    const data = await resendRes.json();
    if (!resendRes.ok) return json({ error: data.message || "Resend-Fehler", details: data }, resendRes.status);
    console.log(`[send-email] gesendet von Konto ${konto.id}`);
    return json({ success: true, id: data.id });
  } catch (err) {
    return json({ error: (err as Error).message || "Unbekannter Fehler" }, 500);
  }
});
