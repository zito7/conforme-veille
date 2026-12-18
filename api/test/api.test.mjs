// 🧪 Conforme API: quotas, licences, tampering, certified reports — run with: node --test api/test
import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.mjs";
import { PLANS } from "../src/limits.mjs";
import L from "../../src/licence.js";

const kv = () => { const m = new Map(); return { get: async (k) => m.get(k) ?? null, put: async (k, v) => void m.set(k, v), m }; };
const lic = await L.generateKeys(), rep = await L.generateKeys();
const envBase = () => ({ QUOTA: kv(), HMAC_SECRET: "test-secret-" + Math.random(), LICENCE_PUBLIC_KEY: JSON.stringify(lic.publicJwk), REPORT_PRIVATE_KEY: JSON.stringify(rep.privateJwk) });
const call = (env, path, data, { key, ip = "1.2.3.4", method = "POST" } = {}) =>
  worker.fetch(new Request("https://api.test" + path, { method, headers: { "content-type": "application/json", origin: "https://zito7.github.io", "cf-connecting-ip": ip, ...(key ? { authorization: "Licence " + key } : {}) }, body: method === "POST" ? JSON.stringify(data) : undefined }), env).then(async (r) => ({ status: r.status, body: await r.json(), headers: r.headers }));
const pme = await L.issue(lic.privateJwk, { c: "Épicerie Tremblay", p: "pme", e: "2099-12-31" });
const items = (n) => Array.from({ length: n }, (_, i) => ({ row: i + 2, name: "P" + i, text: i % 2 ? "Thé vert biologique, garder au frais" : "Organic green tea, keep refrigerated" }));

test("classify: words come back with languages and a verdict", async () => {
  const r = await call(envBase(), "/v1/classify", { words: ["Thé", "vert", "Organic", "tea", "500g"] });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.langs, ["fr", "fr", "en", "en", "neutral"]);
  assert.equal(r.body.verdict.level, "pass");
  assert.equal(r.headers.get("access-control-allow-origin"), "https://zito7.github.io");
});

test("free trial: 50 products a day per IP, then refused — splitting the file does not help", async () => {
  const env = envBase();
  assert.equal((await call(env, "/v1/catalog", { items: items(30) })).status, 200);
  assert.equal((await call(env, "/v1/catalog", { items: items(20) })).status, 200);
  const r = await call(env, "/v1/catalog", { items: items(1) });
  assert.equal(r.status, 429); assert.equal(r.body.error, "quota");
  assert.equal((await call(env, "/v1/catalog", { items: items(10) }, { ip: "5.6.7.8" })).status, 200, "another visitor is not affected");
});

test("a valid paid licence lifts the limit", async () => {
  const env = envBase();
  for (let i = 0; i < 4; i++) assert.equal((await call(env, "/v1/catalog", { items: items(50) }, { key: pme })).status, 200);
});

test("a forged, edited or expired licence counts as the free trial", async () => {
  const env = envBase(), other = await L.generateKeys();
  const forged = await L.issue(other.privateJwk, { c: "Pirate", p: "pro", e: "2099-12-31" });
  const expired = await L.issue(lic.privateJwk, { c: "Ancien", p: "pro", e: "2020-01-01" });
  const [pb, ps] = pme.split(".");
  const editedSig = pb + "." + ps.slice(0, 10) + (ps[10] === "A" ? "B" : "A") + ps.slice(11);
  const editedPlan = L.b64u.enc(new TextEncoder().encode(JSON.stringify({ c: "Épicerie Tremblay", p: "pro", e: "2099-12-31" }))) + "." + ps;
  for (const k of [forged, expired, editedSig, editedPlan]) assert.equal((await call(env, "/v1/me", null, { key: k, method: "GET" })).body.plan, "free");
  assert.equal((await call(env, "/v1/me", null, { key: pme, method: "GET" })).body.plan, "pme");
});

test("a cancelled Stripe subscription switches the licence off", async () => {
  const env = { ...envBase(), STRIPE_KEY: "rk_test_x", __fetch: async () => new Response(JSON.stringify({ status: "canceled" }), { status: 200 }) };
  const k = await L.issue(lic.privateJwk, { c: "A", p: "pme", e: "2099-12-31", s: "sub_123" });
  assert.equal((await call(env, "/v1/me", null, { key: k, method: "GET" })).body.plan, "free");
  env.__fetch = async () => new Response(JSON.stringify({ status: "active" }), { status: 200 });
  assert.equal((await call(env, "/v1/me", null, { key: k, method: "GET" })).body.plan, "pme");
});

test("certified reports: refused on the trial, refused when results were edited", async () => {
  const env = envBase();
  const r = await call(env, "/v1/catalog", { items: items(4) }, { key: pme });
  assert.equal((await call(env, "/v1/certify", { type: "catalog", parts: [{ results: r.body.results, tag: r.body.tag }] })).status, 402);
  const edited = structuredClone(r.body.results); edited[0].verdict.level = "pass";
  assert.equal((await call(env, "/v1/certify", { type: "catalog", parts: [{ results: edited, tag: r.body.tag }] }, { key: pme })).body.error, "tampered");
  const ok = await call(env, "/v1/certify", { type: "catalog", name: "Boutique", parts: [{ results: r.body.results, tag: r.body.tag }] }, { key: pme });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.report.c, "Épicerie Tremblay", "company comes from the licence, not from the browser");
  assert.deepEqual([ok.body.report.s.pass, ok.body.report.s.fail], [2, 2]);
  const [bodyPart, sig] = ok.body.token.split(".");
  const key = await crypto.subtle.importKey("jwk", rep.publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  assert.ok(await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, L.b64u.dec(sig), new TextEncoder().encode(bodyPart)));
});

const site = {
  "https://shop.test/robots.txt": "User-agent: *\nDisallow: /admin\n",
  "https://shop.test/": `<html lang="en"><title>Home</title><body><p>Welcome to our store, we sell handmade candles.</p><a href="/about">About</a><a href="/fr/">FR</a><a href="/admin">x</a></body></html>`,
  "https://shop.test/about": `<html lang="en"><body><p>Our family has made candles with love for twenty years.</p></body></html>`,
  "https://shop.test/fr/": `<html lang="fr"><body><p>Bienvenue dans notre boutique, nous vendons des bougies faites à la main.</p><p>Free shipping on all orders this week only!</p></body></html>`,
};
const siteFetch = async (u) => (site[u] !== undefined ? { ok: true, status: 200, type: "text/html", text: site[u], url: u } : { ok: false, status: 404, type: "text/html", text: "" });

test("site crawl runs on the server, in sealed steps; the state cannot be reset", async () => {
  const env = { ...envBase(), __fetch: siteFetch };
  let r = await call(env, "/v1/site", { url: "https://shop.test/" }, { key: pme });
  const pages = [...r.body.pages];
  while (!r.body.done) { r = await call(env, "/v1/site", { state: r.body.state }, { key: pme }); pages.push(...r.body.pages); }
  assert.ok(!pages.some((p) => p.url.includes("/admin")), "robots.txt respected");
  assert.equal(pages.filter((p) => p.kind === "fr").length, 1);
  const forgedState = r.body.state.replace(/^./, (c) => (c === "e" ? "f" : "e"));
  assert.equal((await call(env, "/v1/site", { state: forgedState }, { key: pme })).body.error, "state");
  assert.equal((await call(env, "/v1/site", { state: r.body.state }, { ip: "9.9.9.9" })).status, 403, "a state belongs to whoever started it");
  const cert = await call(env, "/v1/certify", { type: "site", state: r.body.state, pages }, { key: pme });
  assert.equal(cert.status, 200); assert.equal(cert.body.report.s.origin, "https://shop.test");
  pages[0].kind = "fr";
  assert.equal((await call(env, "/v1/certify", { type: "site", state: r.body.state, pages }, { key: pme })).body.error, "tampered");
});

test("free trial: 10 pages of website a day", async () => {
  const env = { ...envBase(), __fetch: siteFetch };
  const r = await call(env, "/v1/site", { url: "https://shop.test/", maxPages: 999 });
  assert.equal(r.status, 200);
  const st = JSON.parse(new TextDecoder().decode(L.b64u.dec(r.body.state.split(".")[0])));
  assert.equal(st.max, PLANS.free.sitePages);
});

test("the server refuses to crawl private networks", async () => {
  for (const url of ["http://localhost/", "http://127.0.0.1/", "http://192.168.0.1/", "http://169.254.169.254/", "file:///etc/passwd"])
    assert.equal((await call(envBase(), "/v1/site", { url })).body.error, "url", url);
});

test("only the Conforme site may call the API from a browser; big bodies are refused", async () => {
  const r = await worker.fetch(new Request("https://api.test/v1/classify", { method: "POST", headers: { origin: "https://evil.test" }, body: "{}" }), envBase());
  assert.equal(r.headers.get("access-control-allow-origin"), null);
  const big = await call(envBase(), "/v1/classify", { words: ["x".repeat(2_100_000)] });
  assert.equal(big.status, 413);
});

test("site report is computed by the server over its own pages only", async () => {
  const env = { ...envBase(), __fetch: siteFetch };
  let r = await call(env, "/v1/site", { url: "https://shop.test/" });
  const pages = [...r.body.pages];
  while (!r.body.done) { r = await call(env, "/v1/site", { state: r.body.state }); pages.push(...r.body.pages); }
  const rep = await call(env, "/v1/site/report", { state: r.body.state, pages });
  assert.equal(rep.body.report.level, "warn"); assert.deepEqual(rep.body.report.missing, ["https://shop.test/about"]);
  assert.equal((await call(env, "/v1/site/report", { state: r.body.state, pages: pages.slice(1) })).body.error, "tampered");
});

test("the trial serves what is left of today's quota, then stops", async () => {
  const env = envBase();
  await call(env, "/v1/catalog", { items: items(8) });
  const r = await call(env, "/v1/catalog", { items: items(50) });
  assert.equal(r.status, 200); assert.equal(r.body.results.length, 42); assert.equal(r.body.quota.partial, true);
  assert.equal((await call(env, "/v1/catalog", { items: items(1) })).status, 429);
});

test("unchecked input: wrong types, nulls and huge values never crash or slip through", async () => {
  const env = envBase();
  const a = await call(env, "/v1/classify", { words: [1, {}, null, "Thé", ["x"]], marks: [{ x: 1 }, 5, "Zen"] });
  assert.equal(a.status, 200); assert.deepEqual(a.body.langs, ["fr"]);
  const b = await call(env, "/v1/catalog", { items: [{ row: "x", name: { a: 1 }, text: ["Organic tea"] }, null, 5].filter(Boolean).concat([{ text: "Thé vert" }]) });
  assert.equal(b.status, 200); assert.ok(b.body.results.every((r) => typeof r.name === "string" && Number.isFinite(r.row)));
  for (const url of [["https://a.test"], { href: "x" }, 42, "", "ftp://a.test"]) assert.equal((await call(env, "/v1/site", { url })).body.error, "url");
  assert.equal((await call(env, "/v1/certify", { type: { x: 1 } }, { key: pme })).body.error, "type");
  const raw = await worker.fetch(new Request("https://api.test/v1/classify", { method: "POST", headers: { origin: "https://zito7.github.io" }, body: "{not json" }), env);
  assert.equal(raw.status, 400);
});
