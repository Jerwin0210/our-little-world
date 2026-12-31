// Sends a phone notification to the other person when one of you adds something.
// Called by a database trigger (see push.sql), never by the website.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
webpush.setVapidDetails(
  "mailto:jerwin.cuchapin@gmail.com",
  Deno.env.get("VAPID_PUBLIC_KEY")!,
  Deno.env.get("VAPID_PRIVATE_KEY")!,
);

const PEOPLE = ["Erwin", "Vonna"];
const other = (n?: string) => PEOPLE.find((p) => p !== n);
const cut = (s?: string, n = 90) => (s && s.length > n ? s.slice(0, n - 1) + "…" : s || "");
const json = (o: unknown, status = 200) =>
  new Response(JSON.stringify(o), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.headers.get("x-webhook-secret") !== Deno.env.get("WEBHOOK_SECRET")) return json({ error: "forbidden" }, 403);
  const { table, record: r } = await req.json();

  let to: string | undefined, title = "", body = "", tab = "home";
  if (table === "notes") {
    to = r.to_name; tab = "notes";
    if (r.kind === "letter") { title = `${r.from_name} wrote you a letter 💌`; body = `Open when ${r.title}`; }   // never reveal the letter itself
    else { title = `${r.from_name} left you a note 💌`; body = cut(r.body); }
  } else if (table === "photos") {
    to = other(r.added_by); tab = "photos";
    title = `${r.added_by} added new photos 📸`; body = r.caption ? cut(r.caption) : "Come see! 🥰";
  } else if (table === "dates") {
    to = other(r.added_by); tab = "dates";
    title = r.status === "planned" ? `${r.added_by} planned a date 📅` : r.status === "done" ? `${r.added_by} saved a memory 📖` : `${r.added_by} has a date idea 💭`;
    body = `${r.emoji || ""} ${r.title}`.trim();
  } else if (table === "songs") {
    to = other(r.added_by); tab = "music";
    title = `${r.added_by} added a song 🎵`; body = cut([r.title, r.artist].filter(Boolean).join(" · ")) || "Come listen! 🎧";
  } else {
    return json({ skipped: "unknown table" });
  }
  if (!to) return json({ skipped: "no recipient" });

  const { data: subs, error } = await sb.from("push_subs").select("*").eq("name", to);
  if (error) return json({ error: error.message }, 500);

  const payload = JSON.stringify({ title, body, tab, tag: table });
  let sent = 0;
  for (const s of subs || []) {
    // uploading 10 photos at once should give one ping, not ten
    if (table === "photos" && s.last_photo_push && Date.now() - new Date(s.last_photo_push).getTime() < 120_000) continue;
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400 });
      sent++;
      if (table === "photos") await sb.from("push_subs").update({ last_photo_push: new Date().toISOString() }).eq("id", s.id);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await sb.from("push_subs").delete().eq("id", s.id);   // phone unsubscribed
      else console.error("push failed", code, (e as { body?: string }).body);
    }
  }
  return json({ to, sent, devices: subs?.length || 0 });
});
