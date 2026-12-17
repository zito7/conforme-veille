#!/usr/bin/env node
// 💳 Conforme billing bot: reads Stripe events, sends licence keys, keeps them alive while subscriptions are paid.
// Runs on a schedule (GitHub Actions), so Conforme still needs no server of its own.
//   node monitor/billing.js            → process new Stripe events and send emails
//   node monitor/billing.js --dry-run  → same, but emails go to monitor/out/ instead of being sent
// Env: STRIPE_API_KEY (restricted key: read Events, Checkout Sessions, Subscriptions, Customers, Invoices),
//      CONFORME_PRIVATE_KEY (the private.jwk content), RESEND_API_KEY, MONITOR_FROM, OWNER_EMAIL
const fs = require("fs"), path = require("path");
const L = require("../src/licence.js");

const APP = "https://zito7.github.io/conforme/";
const STATE = path.join(__dirname, "state", "billing.json"), OUT = path.join(__dirname, "out");
const GRACE_DAYS = 7;
const TYPES = [
  "checkout.session.completed", "checkout.session.async_payment_succeeded",
  "invoice.paid", "invoice.payment_failed",
  "customer.subscription.updated", "customer.subscription.deleted",
  "charge.dispute.created", "charge.refunded", "radar.early_fraud_warning.created",
];
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = (unix) => new Date(unix * 1000).toISOString().slice(0, 10);

// 🔌 tiny Stripe REST client (no SDK needed for a handful of GETs)
function stripeApi(key) {
  return async function get(p, params = {}) {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) (Array.isArray(v) ? v : [v]).forEach((x) => q.append(k, x));
    const r = await fetch("https://api.stripe.com/v1/" + p + (q.toString() ? "?" + q : ""), { headers: { authorization: "Bearer " + key, "stripe-version": "2026-11-18.endive" } });
    const d = await r.json();
    if (!r.ok) throw new Error("Stripe " + r.status + ": " + (d.error && d.error.message));
    return d;
  };
}

// 🧭 what the subscription buys and until when (period end moved to items in recent API versions)
function planOf(sub) {
  const item = sub.items && sub.items.data && sub.items.data[0];
  const price = item && item.price;
  return (price && price.metadata && price.metadata.plan) || (sub.metadata && sub.metadata.plan) || (price && price.lookup_key && (price.lookup_key.includes("pro") ? "pro" : "pme")) || "pme";
}
function periodEnd(sub) {
  const item = sub.items && sub.items.data && sub.items.data[0];
  return (item && item.current_period_end) || sub.current_period_end;
}
const expiry = (sub) => day(periodEnd(sub) + GRACE_DAYS * 86400);

function companyFromSession(s) {
  const f = (s.custom_fields || []).find((x) => x.key === "entreprise");
  return (f && f.text && f.text.value) || (s.customer_details && (s.customer_details.business_name || s.customer_details.name)) || "";
}

// ✉️ emails (French first: Conforme's customers are in Québec)
const frame = (title, body) => `<div style="font-family:Arial,sans-serif;max-width:600px;color:#0d1220"><div style="background:#003da5;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0;font-size:18px;font-weight:bold">${esc(title)}</div><div style="border:1px solid #d5ddeb;border-top:0;padding:18px 20px;border-radius:0 0 10px 10px">${body}<p style="font-size:12px;color:#4f5a70;margin-top:20px">Conforme · <a href="${APP}">${APP.replace("https://", "")}</a> · Gérer votre abonnement : <a href="{{PORTAL}}">portail client</a></p></div></div>`;
function licenceEmail(rec, key, renewal) {
  const link = APP + "#licence=" + encodeURIComponent(key);
  const plan = L.PLANS[rec.plan].label;
  return {
    subject: renewal ? `Conforme · votre licence ${plan} est renouvelée` : `Conforme · votre licence ${plan}`,
    html: frame(renewal ? "Licence renouvelée" : "Bienvenue dans Conforme", `<p>Bonjour,</p><p>${renewal ? "Merci, votre paiement est reçu." : "Merci pour votre abonnement !"} Voici votre licence <b>${esc(plan)}</b> pour <b>${esc(rec.company)}</b>, valide jusqu’au <b>${esc(rec.expires)}</b>.</p>
<p><a href="${link}" style="display:inline-block;background:#003da5;color:#fff;padding:12px 18px;border-radius:8px;text-decoration:none;font-weight:bold">Activer ma licence en un clic</a></p>
<p style="font-size:13px">Ou copiez cette clé dans <b>Mon espace → Licence</b> :</p><p style="font-family:monospace;font-size:11px;word-break:break-all;background:#eef3fb;padding:10px;border-radius:6px">${esc(key)}</p>
<p style="font-size:13px">À chaque renouvellement, vous recevrez automatiquement une nouvelle clé.</p>`),
  };
}
const notice = (subject, title, text) => ({ subject, html: frame(title, `<p>${text}</p>`) });

// 🧠 one event → actions. Pure apart from the injected get/issue.
async function handleEvent(ev, state, deps) {
  const { get, issue } = deps, out = [];
  const o = ev.data.object;
  const saveAndSend = async (sub, company, email, renewal) => {
    const rec = { subscription: sub.id, customer: typeof sub.customer === "string" ? sub.customer : sub.customer.id, plan: planOf(sub), company: company || "Votre entreprise", email, expires: expiry(sub), status: sub.status };
    const key = await issue({ c: rec.company, p: rec.plan, e: rec.expires, i: day(ev.created), m: rec.email, s: sub.id }); // s: the server checks this subscription is still paid
    state.licences[sub.id] = rec;
    out.push({ to: rec.email, ...licenceEmail(rec, key, renewal), kind: renewal ? "renewal" : "licence" });
  };

  switch (ev.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded": {
      if (o.mode !== "subscription" || !o.subscription) break;
      if (o.payment_status !== "paid" && o.payment_status !== "no_payment_required") break; // async methods finish later
      const sub = await get("subscriptions/" + o.subscription, { "expand[]": "items.data.price" });
      await saveAndSend(sub, companyFromSession(o), o.customer_details && o.customer_details.email, false);
      break;
    }
    case "invoice.paid": {
      // the first invoice is handled by checkout; renewals and plan changes send a fresh key
      if (!["subscription_cycle", "subscription_update"].includes(o.billing_reason)) break;
      const subId = (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription) || o.subscription;
      if (!subId) break;
      const sub = await get("subscriptions/" + subId, { "expand[]": "items.data.price" });
      const prev = state.licences[sub.id] || {};
      await saveAndSend(sub, prev.company, o.customer_email || prev.email, true);
      break;
    }
    case "customer.subscription.updated": {
      const prev = state.licences[o.id];
      if (!prev) break;
      const plan = planOf(o);
      if (plan !== prev.plan && o.status === "active") await saveAndSend(o, prev.company, prev.email, true);
      else prev.status = o.status;
      break;
    }
    case "customer.subscription.deleted": {
      const prev = state.licences[o.id];
      if (!prev) break;
      prev.status = "canceled";
      out.push({ to: prev.email, kind: "canceled", ...notice("Conforme · abonnement terminé", "Abonnement terminé", `Votre abonnement à Conforme pour ${esc(prev.company)} est terminé. Votre licence reste valide jusqu’au ${esc(prev.expires)}. Vos analyses restent dans votre navigateur ; la version d’essai reste disponible. Merci et à bientôt !`) });
      break;
    }
    case "invoice.payment_failed": {
      const subId = (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription) || o.subscription;
      const prev = subId && state.licences[subId];
      out.push({ to: o.customer_email || (prev && prev.email), kind: "payment_failed", ...notice("Conforme · paiement refusé", "Paiement refusé", `Le paiement de votre abonnement Conforme n’a pas pu être prélevé. Stripe va réessayer automatiquement. Pour mettre à jour votre carte, ouvrez le portail client (lien plus bas).`) });
      out.push({ to: "OWNER", kind: "owner", ...notice("Conforme · paiement refusé (" + (o.customer_email || subId) + ")", "Paiement refusé", `Facture ${esc(o.id)} · ${esc(o.customer_email)} · tentative ${esc(o.attempt_count)}.`) });
      break;
    }
    case "charge.dispute.created":
    case "charge.refunded":
    case "radar.early_fraud_warning.created": {
      const label = { "charge.dispute.created": "Contestation (dispute)", "charge.refunded": "Remboursement", "radar.early_fraud_warning.created": "Alerte de fraude" }[ev.type];
      out.push({ to: "OWNER", kind: "owner", ...notice("Conforme · " + label, label, `${esc(label)} sur ${esc(o.charge || o.id)}. Vérifiez dans le tableau de bord Stripe, et révoquez la licence si besoin en ne la renouvelant pas.`) });
      break;
    }
  }
  return out;
}

async function sendEmail(msg, dry) {
  const to = msg.to === "OWNER" ? process.env.OWNER_EMAIL : msg.to;
  const html = msg.html.replace("{{PORTAL}}", process.env.PORTAL_URL || APP);
  if (dry || !to) { fs.mkdirSync(OUT, { recursive: true }); const f = path.join(OUT, `billing-${Date.now()}-${msg.kind}.html`); fs.writeFileSync(f, `<!-- to: ${to} | ${msg.subject} -->\n` + html); return "written " + path.basename(f); }
  const r = await fetch("https://api.resend.com/emails", { method: "POST", headers: { authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" }, body: JSON.stringify({ from: process.env.MONITOR_FROM || "Conforme <onboarding@resend.dev>", to: [to], subject: msg.subject, html }) });
  if (!r.ok) throw new Error("Resend " + r.status + " " + (await r.text()));
  return "sent to " + to;
}

const loadState = (f = STATE) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : { since: Math.floor(Date.now() / 1000) - 3 * 86400, seen: [], licences: {} });

async function run({ dry = false, get, issue, stateFile = STATE, send = sendEmail } = {}) {
  const state = loadState(stateFile);
  const events = [];
  let starting_after;
  for (let page = 0; page < 20; page++) {
    const r = await get("events", { "types[]": TYPES, "created[gte]": String(state.since), limit: "100", ...(starting_after ? { starting_after } : {}) });
    events.push(...r.data);
    if (!r.has_more) break;
    starting_after = r.data[r.data.length - 1].id;
  }
  events.sort((a, b) => a.created - b.created);
  const seen = new Set(state.seen), log = [];
  for (const ev of events) {
    if (seen.has(ev.id)) continue;
    const msgs = await handleEvent(ev, state, { get, issue });
    for (const m of msgs) log.push(ev.type + " → " + (await send(m, dry)));
    seen.add(ev.id); state.since = Math.max(state.since, ev.created - 60);
  }
  state.seen = [...seen].slice(-1000);
  fs.mkdirSync(path.dirname(stateFile), { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 1));
  return { processed: events.length, log };
}

if (require.main === module) {
  (async () => {
    const dry = process.argv.includes("--dry-run");
    for (const k of ["STRIPE_API_KEY", "CONFORME_PRIVATE_KEY"]) if (!process.env[k]) { console.error(k + " is missing"); process.exit(1); }
    if (!dry && !process.env.RESEND_API_KEY) { console.error("RESEND_API_KEY is missing (or use --dry-run)"); process.exit(1); }
    const priv = JSON.parse(process.env.CONFORME_PRIVATE_KEY);
    const r = await run({ dry, get: stripeApi(process.env.STRIPE_API_KEY), issue: (p) => L.issue(priv, p) });
    console.log(`💳 ${r.processed} event(s)`); r.log.forEach((l) => console.log("  " + l));
  })().catch((e) => { console.error("❌", e.message); process.exit(1); });
}
module.exports = { handleEvent, planOf, periodEnd, expiry, companyFromSession, licenceEmail, run, TYPES };
