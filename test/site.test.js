// 🧪 website checks, on a fake site served from memory
const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../src/site.js");

const page = (lang, title, body, extra = "") => `<!doctype html><html lang="${lang}"><head><title>${title}</title>${extra}</head><body>${body}</body></html>`;
const SITE = {
  "https://shop.test/robots.txt": "User-agent: *\nDisallow: /admin\n",
  "https://shop.test/": page("en", "Home", `<h1>Welcome to our store</h1><p>We sell the best handmade candles and soaps in the city.</p><a href="/about">About us</a> <a href="/fr/">Français</a> <a href="/admin">Admin</a> <a href="/shipping">Shipping</a> <a href="/photo.jpg">pic</a> <a href="mailto:a@b.c">mail</a>`, `<link rel="alternate" hreflang="fr-ca" href="https://shop.test/fr/">`),
  "https://shop.test/about": page("en", "About", `<p>Our family has been making candles with love for over twenty years.</p><a href="/">Home</a>`),
  "https://shop.test/shipping": page("en", "Shipping", `<p>We ship everywhere in Canada within three business days.</p>`),
  "https://shop.test/fr/": page("fr", "Accueil", `<h1>Bienvenue dans notre boutique</h1><p>Nous vendons les meilleures bougies et savons faits à la main de la ville.</p><p>Free shipping on all orders over fifty dollars this week only!</p><img alt="Notre atelier de fabrication"><a href="/fr/about">À propos</a>`),
  "https://shop.test/fr/about": page("fr", "À propos", `<p>Notre famille fabrique des bougies avec amour depuis plus de vingt ans.</p>`),
  "https://shop.test/admin": page("en", "Admin", "<p>secret area only for the owners of the store</p>"),
};
const fakeFetch = async (url) => {
  const k = SITE[url] !== undefined ? url : SITE[url + "/"] !== undefined ? url + "/" : null;
  return k ? { ok: true, status: 200, type: url.endsWith(".txt") ? "text/plain" : "text/html", text: SITE[k], url: k } : { ok: false, status: 404, type: "text/html", text: "" };
};

test("visible text keeps words, alt text and button values, drops scripts and styles", () => {
  const t = S.visibleText(`<style>.a{color:red}</style><script>var hidden=1</script><p>Bonjour &amp; bienvenue</p><img alt="Une photo"><input type="submit" value="Envoyer">`);
  assert.match(t, /Bonjour & bienvenue/); assert.match(t, /Une photo/); assert.match(t, /Envoyer/);
  assert.doesNotMatch(t, /hidden|color/);
});

test("declared language, title and hreflang alternates are read", () => {
  const h = SITE["https://shop.test/"];
  assert.equal(S.declaredLang(h), "en");
  assert.equal(S.title(h), "Home");
  assert.deepEqual(S.alternates(h, "https://shop.test/"), { fr: "https://shop.test/fr/" });
});

test("links stay on the same site and skip files, mail and anchors", () => {
  const l = S.links(SITE["https://shop.test/"], "https://shop.test/");
  assert.ok(l.includes("https://shop.test/about"));
  assert.ok(!l.some((u) => /jpg|mailto/.test(u)));
  assert.ok(!S.links('<a href="https://other.test/x">x</a>', "https://shop.test/").length);
});

test("French twin candidates follow the usual URL patterns", () => {
  const c = S.frenchCandidates("https://shop.test/en/products?lang=en", {});
  assert.ok(c.includes("https://shop.test/fr/products?lang=en"));
  assert.ok(c.some((u) => u.endsWith("lang=fr")));
  assert.equal(S.frenchCandidates("https://x.test/a", { fr: "https://x.test/le-a" })[0], "https://x.test/le-a");
});

test("robots.txt Disallow is respected for User-agent *", () => {
  const ok = S.robotsRules("User-agent: Googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /cart\n");
  assert.equal(ok("/cart/1"), false); assert.equal(ok("/products"), true);
});

test("English sentences hiding on a French page are found", () => {
  const p = S.analyzePage("https://shop.test/fr/", SITE["https://shop.test/fr/"]);
  assert.equal(p.kind, "fr");
  assert.equal(p.english.length, 1);
  assert.match(p.english[0], /Free shipping/);
});

test("crawl: respects robots, finds French pages, reports gaps", async () => {
  const r = await S.crawl("https://shop.test/", fakeFetch, { delayMs: 0 });
  const urls = r.pages.map((p) => p.url);
  assert.ok(!urls.some((u) => u.includes("/admin")));
  assert.equal(r.report.frPages, 2);
  assert.equal(r.report.enPages, 3);
  assert.deepEqual(r.report.missing, ["https://shop.test/shipping"]);
  assert.ok(Math.abs(r.report.coverage - 2 / 3) < 1e-9);
  assert.equal(r.report.level, "warn");
  assert.equal(r.report.untranslatedCount, 1);
});

test("an English-only site fails", () => {
  const p = S.analyzePage("https://a.test/", page("en", "x", "<p>Welcome to our store, we sell candles and soaps.</p>"));
  assert.equal(S.siteReport([p]).level, "fail");
  assert.equal(S.siteReport([p]).key, "siteNoFrench");
});

test("a fully French site passes", () => {
  const p = S.analyzePage("https://a.test/", page("fr", "x", "<p>Bienvenue dans notre boutique de bougies faites à la main.</p>"));
  assert.equal(S.siteReport([p]).level, "pass");
});

test("crawl stops at the page limit", async () => {
  const r = await S.crawl("https://shop.test/", fakeFetch, { delayMs: 0, maxPages: 2 });
  assert.equal(r.pages.length, 2);
});

test("weekly diff shows new and fixed gaps", () => {
  const a = { level: "warn", missing: ["/a", "/b"], untranslatedCount: 3 };
  const b = { level: "fail", missing: ["/b", "/c"], untranslatedCount: 5 };
  const d = S.diffReports(a, b);
  assert.deepEqual(d.newMissing, ["/c"]); assert.deepEqual(d.fixedMissing, ["/a"]);
  assert.equal(d.newSentences, 2); assert.equal(d.levelChanged, true);
  assert.equal(S.diffReports(null, b).isFirst, true);
});

test("HTML entities decode, numeric included", () => {
  assert.equal(S.decode("&eacute;t&#233; &#x2019; &nbsp;"), "été ’  ");
});
