// ⚜️ Conforme API — Cloudflare Worker. The analysis engine lives only here, never in the browser.
// Every request is checked: licence signature, Stripe subscription, and a daily quota (per licence, or per IP for the free trial).
import C from "../../src/conforme.js";
import S from "../../src/site.js";
import L from "../../src/licence.js";
import { PLANS, CHUNK, CHUNK_CHARS, BATCH } from "./limits.mjs";

const ORIGINS = ["https://zito7.github.io", "http://localhost:8765"];
const MAX_BODY = 2_000_000;
const enc = new TextEncoder();
const b64u = L.b64u;
const today = () => new Date().toISOString().slice(0, 10);

// ---------- crypto helpers ----------
async function sha256(s) { return b64u.enc(await crypto.subtle.digest("SHA-256", enc.encode(s))); }
async function hmacKey(env) { return crypto.subtle.importKey("raw", enc.encode(env.HMAC_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]); }
async function tag(env, obj) { return b64u.enc(await crypto.subtle.sign("HMAC", await hmacKey(env), enc.encode(JSON.stringify(obj)))); }
async function checkTag(env, obj, t) { try { return await crypto.subtle.verify("HMAC", await hmacKey(env), b64u.dec(String(t || "")), enc.encode(JSON.stringify(obj))); } catch { return false; } }
async function seal(env, state) { const body = b64u.enc(enc.encode(JSON.stringify(state))); return body + "." + (await tag(env, body)); }
async function unseal(env, token) {
  const [body, t] = String(token || "").split(".");
  if (!body || !(await checkTag(env, body, t))) return null;
  return JSON.parse(new TextDecoder().decode(b64u.dec(body)));
}

// ---------- who is asking ----------
async function subscriptionActive(env, subId) {
  if (!subId || !env.STRIPE_KEY) return true; // owner-issued licences have no subscription to check
  const cacheKey = new Request("https://cache.conforme/sub/" + subId);
  const cache = globalThis.caches && caches.default;
  const hit = cache && (await cache.match(cacheKey));
  if (hit) return (await hit.text()) === "1";
  const r = await (env.__fetch || fetch)("https://api.stripe.com/v1/subscriptions/" + subId, { headers: { authorization: "Bearer " + env.STRIPE_KEY } });
  const ok = r.ok && ["active", "trialing", "past_due"].includes((await r.json()).status);
  if (cache) await cache.put(cacheKey, new Response(ok ? "1" : "0", { headers: { "cache-control": "max-age=3600" } }));
  return ok;
}
async function whoIs(req, env) {
  const auth = req.headers.get("authorization") || "";
  const key = auth.startsWith("Licence ") ? auth.slice(8).trim() : "";
  if (key) {
    const v = await L.verify(JSON.parse(env.LICENCE_PUBLIC_KEY), key);
    if (v.valid) {
      const p = JSON.parse(new TextDecoder().decode(b64u.dec(key.split(".")[0])));
      if (await subscriptionActive(env, p.s)) return { plan: v.plan, company: v.company, id: "l:" + (await sha256(key)).slice(0, 22) };
    }
  }
  const ip = req.headers.get("cf-connecting-ip") || "0.0.0.0";
  return { plan: "free", company: "", id: "ip:" + (await sha256(env.HMAC_SECRET + ip)).slice(0, 22) };
}

// ---------- daily quotas (KV) ----------
async function spend(env, who, kind, n, partial) {
  const limit = PLANS[who.plan][kind];
  const k = `${today()}:${who.id}:${kind}`;
  const used = parseInt((await env.QUOTA.get(k)) || "0", 10);
  if (partial && used < limit && used + n > limit) n = limit - used; // serve what is left today
  if (used + n > limit || n <= 0 && used >= limit) return { ok: false, used, limit };
  await env.QUOTA.put(k, String(used + n), { expirationTtl: 172800 });
  return { ok: true, used: used + n, limit, n };
}

// ---------- HTTP plumbing ----------
function cors(req) {
  const o = req.headers.get("origin");
  return ORIGINS.includes(o) ? { "access-control-allow-origin": o, "access-control-allow-headers": "content-type, authorization", "access-control-allow-methods": "POST, GET, OPTIONS", "access-control-max-age": "86400", vary: "origin" } : {};
}
const json = (req, data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", ...cors(req) } });
const fail = (req, status, error, extra) => json(req, { error, ...extra }, status);
async function body(req) {
  const len = +(req.headers.get("content-length") || 0);
  if (len > MAX_BODY) throw Object.assign(new Error("too large"), { status: 413 });
  const t = await req.text();
  if (t.length > MAX_BODY) throw Object.assign(new Error("too large"), { status: 413 });
  return JSON.parse(t || "{}");
}
const strs = (a, max, n) => (Array.isArray(a) ? a.filter((x) => typeof x === "string").slice(0, n).map((x) => x.slice(0, max)) : []);
const markSet = (m) => new Set(strs(m, 80, 500).flatMap((x) => C.tokenize(x)).map(C.norm));

// ---------- endpoints ----------
// 📝📷 words → languages + verdict (text box and photo OCR)
async function classify(req, env, who) {
  const b = await body(req);
  const words = strs(b.words, 60, 5000), marks = markSet(b.marks);
  const q = await spend(env, who, "words", words.length);
  if (!q.ok) return fail(req, 429, "quota", q);
  const langs = words.map((w) => C.classify(w, marks));
  const count = { fr: 0, en: 0, mark: 0, neutral: 0 }; langs.forEach((l) => count[l]++);
  let verdict;
  if (b.mode === "sign" && Array.isArray(b.boxes) && b.boxes.length === words.length) {
    verdict = C.verdictSign(b.boxes.map((x, i) => ({ lang: langs[i], w: +x.w || 0, h: +x.h || 0 })));
    if (!isFinite(verdict.ratio)) verdict.ratio = null;
  } else verdict = C.verdictLabel(count);
  const result = { langs, count, verdict };
  return json(req, { ...result, tag: await tag(env, { k: "classify", words, result }), quota: q });
}

// 🛒 up to 50 products per call; the browser only parses the CSV
async function catalog(req, env, who) {
  const b = await body(req);
  const items = (Array.isArray(b.items) ? b.items : []).slice(0, CHUNK).filter((i) => i && typeof i === "object").map((i) => ({ row: Number.isFinite(+i.row) ? Math.trunc(+i.row) : 0, name: typeof i.name === "string" ? i.name.slice(0, 200) : "", text: typeof i.text === "string" ? i.text.slice(0, 20000) : "" }));
  if (items.reduce((n, i) => n + i.text.length, 0) > CHUNK_CHARS) return fail(req, 400, "chunk");
  const q = await spend(env, who, "catalog", items.length, true);
  if (!q.ok) return fail(req, 429, "quota", q);
  q.partial = q.n < items.length;
  items.length = q.n;
  const marks = markSet(b.marks);
  const results = items.map((i) => {
    const a = C.analyzeText(i.text, marks), v = C.verdictLabel(a.count);
    const english = [...new Set(a.words.filter((w) => w.lang === "en").map((w) => C.norm(w.text)))].slice(0, 8);
    return { row: i.row, name: i.name, count: a.count, frShare: a.frShare, verdict: v, english };
  });
  return json(req, { results, tag: await tag(env, { k: "catalog", results }), quota: q });
}

// 🌐 crawl a site a few pages at a time; the state token is sealed so nobody can reset counters
async function siteCrawl(req, env, who) {
  const b = await body(req);
  const fetchFn = env.__fetch || fetchPage;
  let st;
  if (b.state) { st = await unseal(env, b.state); if (!st) return fail(req, 400, "state"); if (st.who !== who.id) return fail(req, 403, "state"); }
  else {
    let u; try { if (typeof b.url !== "string" || b.url.length > 2000) throw 0; u = new URL(b.url); } catch { return fail(req, 400, "url"); }
    if (!/^https?:$/.test(u.protocol) || (!env.DEV_ALLOW_LOCAL && /^(localhost|127\.|10\.|192\.168\.|169\.254\.|\[)/.test(u.hostname) || u.hostname.endsWith(".internal"))) return fail(req, 400, "url");
    let rules = [];
    try { const r = await fetchFn(u.origin + "/robots.txt"); if (r.ok) rules = robotsList(r.text); } catch {}
    const max = Math.min(PLANS[who.plan].sitePages, Math.max(1, parseInt(b.maxPages, 10) || PLANS[who.plan].sitePages));
    st = { id: crypto.randomUUID(), who: who.id, o: u.origin, start: u.href, q: [u.href, u.origin + "/fr/", u.origin + "/fr-ca/"], seen: [], n: 0, max, rb: rules, d: "", sizes: [] };
    st.seen = st.q.map(strip);
  }
  let room = Math.min(BATCH, st.max - st.n);
  const q = await spend(env, who, "sitePages", Math.max(0, room), true);
  if (!q.ok) return fail(req, 429, "quota", q);
  room = q.n;
  const marks = markSet(b.marks), allowed = (p) => !st.rb.some((r) => p.startsWith(r));
  const pages = [];
  while (st.q.length && pages.length < room) {
    const url = st.q.shift();
    if (!allowed(new URL(url).pathname)) continue;
    try {
      const r = await fetchFn(url);
      if (!r.ok || !/html/i.test(r.type || "")) continue;
      const p = S.analyzePage(r.url || url, r.text, marks);
      const next = [...S.frenchCandidates(p.url, p.alternates), ...Object.values(p.alternates), ...p.links];
      for (const nx of next) { const k = strip(nx); if (nx.startsWith(st.o) && !st.seen.includes(k) && st.seen.length < 5000) { st.seen.push(k); st.q.push(nx); } }
      const { links, ...slim } = p;
      pages.push(slim);
    } catch {}
  }
  st.n += pages.length;
  st.d = await sha256(st.d + JSON.stringify(pages));
  st.sizes.push(pages.length);
  const done = !st.q.length || st.n >= st.max || pages.length === 0 || q.used >= q.limit;
  return json(req, { pages, done, state: await seal(env, st), origin: st.o, quota: q });
}
const strip = (u) => u.replace(/\/$/, "");
function robotsList(txt) { const out = []; let on = false; for (const raw of String(txt).split(/\r?\n/)) { const line = raw.replace(/#.*/, "").trim(); if (!line) continue; const [k, ...v] = line.split(":"); const val = v.join(":").trim(); if (/^user-agent$/i.test(k.trim())) on = val === "*"; else if (on && /^disallow$/i.test(k.trim()) && val) out.push(val); } return out.slice(0, 200); }
async function fetchPage(url) {
  const r = await fetch(url, { headers: { "user-agent": "ConformeBot/1.0 (+https://zito7.github.io/conforme/)" }, redirect: "follow", cf: { cacheTtl: 300 } });
  const type = r.headers.get("content-type") || "";
  return { ok: r.ok, status: r.status, type, text: /html|text/i.test(type) ? (await r.text()).slice(0, 1_500_000) : "", url: r.url };
}

// 🧾 certified report: only for paid plans, only over results this server produced
async function certify(req, env, who) {
  if (!PLANS[who.plan].certify) return fail(req, 402, "plan");
  const b = await body(req);
  const type = typeof b.type === "string" ? b.type : "";
  let level, summary, hashInput;
  if (type === "catalog") {
    const parts = Array.isArray(b.parts) ? b.parts.slice(0, 2000) : [];
    for (const p of parts) if (!(await checkTag(env, { k: "catalog", results: p.results }, p.tag))) return fail(req, 400, "tampered");
    const all = parts.flatMap((p) => p.results);
    summary = { pass: 0, warn: 0, fail: 0, unknown: 0 }; all.forEach((i) => summary[i.verdict.level]++);
    summary.total = all.length; level = summary.fail ? "fail" : summary.warn ? "warn" : "pass"; hashInput = all;
  } else if (type === "site") {
    const st = await unseal(env, b.state);
    if (!st || st.who !== who.id) return fail(req, 400, "tampered");
    const pages = Array.isArray(b.pages) ? b.pages : [];
    let d = "", i = 0;
    for (const n of st.sizes) { d = await sha256(d + JSON.stringify(pages.slice(i, i + n))); i += n; }
    if (d !== st.d || i !== pages.length) return fail(req, 400, "tampered");
    const r = S.siteReport(pages);
    level = r.level; summary = { pages: r.pages, frPages: r.frPages, enPages: r.enPages, coverage: Math.round(r.coverage * 1000) / 1000, untranslatedCount: r.untranslatedCount, origin: st.o };
    hashInput = { missing: r.missing, untranslated: r.untranslated };
  } else if (type === "photo" || type === "text") {
    if (!(await checkTag(env, { k: "classify", words: b.words, result: b.result }, b.tag))) return fail(req, 400, "tampered");
    level = b.result.verdict.level; summary = { ...b.result.count, ratio: b.result.verdict.ratio ?? null }; hashInput = { words: b.words, langs: b.result.langs };
  } else return fail(req, 400, "type");
  const payload = { v: 1, id: crypto.randomUUID(), t: type, c: who.company, n: String(b.name || "").slice(0, 120), d: new Date().toISOString(), l: level, s: summary, h: await sha256(JSON.stringify(hashInput)) };
  const token = await L.issue(JSON.parse(env.REPORT_PRIVATE_KEY), payload);
  return json(req, { token, report: payload });
}

// 📊 the report for a finished crawl: the pages must be exactly the ones this server sent
async function siteReport(req, env, who) {
  const b = await body(req);
  const st = await unseal(env, b.state);
  if (!st || st.who !== who.id) return fail(req, 400, "tampered");
  const pages = Array.isArray(b.pages) ? b.pages : [];
  let d = "", i = 0;
  for (const n of st.sizes) { d = await sha256(d + JSON.stringify(pages.slice(i, i + n))); i += n; }
  if (d !== st.d || i !== pages.length) return fail(req, 400, "tampered");
  return json(req, { report: S.siteReport(pages), origin: st.o });
}

async function me(req, env, who) { return json(req, { plan: who.plan, company: who.company, limits: PLANS[who.plan] }); }

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(req) });
    const path = new URL(req.url).pathname;
    try {
      const who = await whoIs(req, env);
      if (req.method === "GET" && path === "/v1/me") return await me(req, env, who);
      if (req.method !== "POST") return fail(req, 404, "not found");
      if (path === "/v1/classify") return await classify(req, env, who);
      if (path === "/v1/catalog") return await catalog(req, env, who);
      if (path === "/v1/site") return await siteCrawl(req, env, who);
      if (path === "/v1/site/report") return await siteReport(req, env, who);
      if (path === "/v1/certify") return await certify(req, env, who);
      return fail(req, 404, "not found");
    } catch (e) { return fail(req, e.status || 400, e.status === 413 ? "too large" : "bad request"); }
  },
};
