// 🧪 weekly check: crawl twice, compare, write emails (no network, no email sent)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");

const page = (lang, body, extra = "") => `<html lang="${lang}"><head><title>t</title>${extra}</head><body>${body}</body></html>`;
function site(withShippingFr) {
  const s = {
    "https://b.test/": page("en", `<p>Welcome to our candle shop, everything is handmade.</p><a href="/shipping">Shipping</a><a href="/fr/">Français</a>`),
    "https://b.test/shipping": page("en", `<p>We ship everywhere in Canada within three days.</p>`),
    "https://b.test/fr/": page("fr", `<p>Bienvenue dans notre boutique de bougies, tout est fait à la main.</p>`),
    "https://b.test/cat.csv": "Title,Body\nSoy candle,Hand poured with love\nBougie de soya,Coulée à la main\n",
  };
  if (withShippingFr) s["https://b.test/fr/shipping"] = page("fr", `<p>Nous livrons partout au Canada en trois jours.</p>`);
  return async (u) => (s[u] !== undefined ? { ok: true, status: 200, type: u.endsWith(".csv") ? "text/csv" : "text/html", text: s[u], url: u } : { ok: false, status: 404, type: "text/html", text: "" });
}

test("weekly check: first run, then a fix shows up as fixed", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "conf-"));
  const clients = path.join(tmp, "clients.json");
  fs.writeFileSync(clients, JSON.stringify([{ name: "Bougies Côté", site: "https://b.test/", catalogCsv: "https://b.test/cat.csv", emails: [] }]));
  process.env.CONFORME_CLIENTS = clients;
  delete require.cache[require.resolve("../monitor/monitor.js")];
  const M = require("../monitor/monitor.js");
  const stateFile = path.join(__dirname, "..", "monitor", "state", "bougies-cote.json");
  if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);

  const c = { name: "Bougies Côté", site: "https://b.test/", catalogCsv: "https://b.test/cat.csv" };
  const r1 = await M.checkClient(c, { fetchFn: site(false), delayMs: 0 });
  assert.equal(r1.level, "warn");
  assert.match(r1.html, /Première vérification/);
  assert.match(r1.html, /https:\/\/b\.test\/shipping/);
  assert.match(r1.html, /Catalogue :<\/b> 1 conformes/);

  const r2 = await M.checkClient(c, { fetchFn: site(true), delayMs: 0 });
  assert.equal(r2.level, "pass");
  assert.match(r2.html, /Corrigées depuis la semaine dernière \(1\)/);
  assert.match(r2.subject, /Bougies Côté · Conforme en apparence/);
  fs.unlinkSync(stateFile);
});

test("client names become safe file names", () => {
  const M = require("../monitor/monitor.js");
  assert.equal(M.slug("Épicerie Tremblay & Fils"), "epicerie-tremblay-fils");
});

test("emails escape anything coming from websites", () => {
  const M = require("../monitor/monitor.js");
  const h = M.emailHTML({ name: "<b>x</b>" }, null, {}, null, null);
  assert.ok(!h.includes("<b>x</b>")); assert.ok(h.includes("&lt;b&gt;x&lt;/b&gt;"));
});
