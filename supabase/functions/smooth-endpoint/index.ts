// Relio CRM — stillgelegt am 14.12.2026 (Sicherheitsprüfung W1-16).
// Die frühere Fassung las die fälligen Aufgaben aller Firmen und mailte sie an fest eingetragene Postfächer.
// Der alte Quelltext liegt in der Prüfablage (quellen/supabase-functions-live/relio). Eine neue Erinnerung
// muss je Firma an deren eigene Konten gehen.
Deno.serve(() => new Response(JSON.stringify({ error: "stillgelegt" }), { status: 410, headers: { "Content-Type": "application/json" } }));
