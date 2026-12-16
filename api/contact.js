/**
 * POST /api/contact — the server side of the site's forms.
 *
 * The forms are plain HTML (<form action="/api/contact" method="post">), so they
 * work with JavaScript turned off. The browser posts the fields here; this
 * Vercel Function emails them to you through Resend, then redirects to
 * /thank-you/ (303 See Other, so a refresh doesn't resend the form).
 *
 * Environment variables (Vercel > Project > Settings > Environment Variables):
 *   RESEND_API_KEY  required. From resend.com > API Keys
 *   CONTACT_TO      where messages go (default hjmiranda02@gmail.com)
 *   CONTACT_FROM    sender. "onboarding@resend.dev" works for testing; for real
 *                   use, verify your domain in Resend and use e.g. site@hjmiranda.com
 */

const TO = process.env.CONTACT_TO || "hjmiranda02@gmail.com";
const FROM = process.env.CONTACT_FROM || "HJ Miranda site <onboarding@resend.dev>";
const MAX_FIELD = 5000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Field names from the old Contact Form 7 forms -> readable labels for the email
const LABELS = {
  "your-name": "Name",
  "your-email": "Email",
  "your-website": "Website",
  "your-need": "What they need",
  "your-budget": "Budget",
  "your-timeline": "Timeline",
  "your-message": "Message"
};

const go = (request, path) => Response.redirect(new URL(path, request.url), 303);

export async function POST(request) {
  // Only accept posts from this site's own pages
  const origin = request.headers.get("origin");
  if (origin && new URL(origin).host !== new URL(request.url).host) {
    return new Response("Forbidden", { status: 403 });
  }

  let form;
  try {
    form = await request.formData();
  } catch {
    return new Response("Bad request", { status: 400 });
  }

  // Spam traps: hidden fields people never see. Bots fill them in.
  // Pretend it worked so the bot learns nothing.
  if (form.get("_gotcha") || form.get("_wpcf7_ak_hp_textarea")) return go(request, "/thank-you/");

  const fields = [];
  for (const [key, value] of form.entries()) {
    if (key.startsWith("_") || typeof value !== "string" || !value.trim()) continue;
    fields.push([LABELS[key] || key, value.trim().slice(0, MAX_FIELD)]);
  }

  const email = form.get("your-email") || form.get("email") || "";
  const name = form.get("your-name") || form.get("name") || "Someone";
  if (!EMAIL.test(email) || fields.length === 0) return go(request, "/message-failed/");

  const page = request.headers.get("referer") || "unknown page";
  const text = `${fields.map(([k, v]) => `${k}:\n${v}`).join("\n\n")}\n\n---\nSent from ${page} (form: ${form.get("_form") || "contact"})`;

  if (!process.env.RESEND_API_KEY) {
    console.error("RESEND_API_KEY is not set");
    return go(request, "/message-failed/");
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: FROM,
      to: [TO],
      reply_to: email,
      subject: `New message from ${String(name).slice(0, 80)} (hjmiranda.com)`,
      text
    })
  });

  if (!res.ok) {
    console.error("Resend error", res.status, await res.text());
    return go(request, "/message-failed/");
  }
  return go(request, "/thank-you/");
}

export function GET(request) {
  return go(request, "/");
}
