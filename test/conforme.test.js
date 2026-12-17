// 🧪 node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("../src/conforme.js");
const langs = (t, m) => C.analyzeText(t, m).words.map((w) => w.lang).join(" ");

test("clear French words are French", () => {
  assert.equal(langs("Garder hors de la portée des enfants").replace(/neutral ?/g, "").trim(), "fr fr fr fr fr");
});

test("clear English words are English", () => {
  assert.equal(langs("Keep out of reach"), "en en en en");
});

test("accents mark an unknown word as French", () => {
  assert.equal(C.classify("croustillantéâ"), "fr");
});

test("numbers, units and shared words stay neutral", () => {
  for (const w of ["500", "500g", "1,5L", "12%", "bio", "et", "a"]) assert.equal(C.classify(w), "neutral", w);
});

test("declared trademarks are set aside", () => {
  const m = new Set(["zen", "leaf"]);
  assert.equal(C.classify("Leaf", m), "mark");
  assert.equal(C.classify("Leaf"), "en");
});

test("apostrophes split French elisions", () => {
  assert.deepEqual(C.tokenize("l’eau d'érable"), ["l", "eau", "d", "érable"]);
});

test("English-only label fails", () => {
  const a = C.analyzeText("Organic Green Tea, keep refrigerated");
  assert.equal(C.verdictLabel(a.count).level, "fail");
});

test("bilingual label with French at least equal passes", () => {
  const a = C.analyzeText("Thé vert biologique, garder au frais. Organic green tea, keep refrigerated");
  assert.equal(C.verdictLabel(a.count).level, "pass");
});

test("a trademark alone does not make a label fail on English words it contains", () => {
  const a = C.analyzeText("Green Leaf thé vert biologique", new Set(["green", "leaf"]));
  assert.equal(C.verdictLabel(a.count).level, "pass");
});

test("more English than French is flagged", () => {
  const a = C.analyzeText("Thé vert. Premium organic green tea from the mountains, hand picked");
  assert.equal(C.verdictLabel(a.count).level, "warn");
});

test("signs: French twice the space passes, equal space warns, less fails", () => {
  const box = (lang, w, h) => ({ lang, w, h });
  assert.equal(C.verdictSign([box("fr", 200, 40), box("mark", 100, 40)]).level, "pass");
  assert.equal(C.verdictSign([box("fr", 100, 40), box("en", 100, 40)]).level, "warn");
  assert.equal(C.verdictSign([box("fr", 50, 20), box("en", 300, 60)]).level, "fail");
  assert.equal(C.verdictSign([box("en", 300, 60)]).level, "fail");
});

test("neutral words do not count against a sign", () => {
  assert.equal(C.verdictSign([box2("fr", 100, 20), box2("neutral", 900, 90)]).level, "pass");
  function box2(lang, w, h) { return { lang, w, h }; }
});

test("CSV parser handles quotes, commas, newlines and semicolons", () => {
  const rows = C.parseCSV('Title,Body\n"Tea, green","Line 1\nLine ""2"""\n');
  assert.deepEqual(rows, [["Title", "Body"], ["Tea, green", 'Line 1\nLine "2"']]);
  assert.deepEqual(C.parseCSV("nom;description\nThé;Vert"), [["nom", "description"], ["Thé", "Vert"]]);
});

test("Shopify export: picks title and body, skips handle, price and images", () => {
  const h = ["Handle", "Title", "Body (HTML)", "Vendor", "Variant Price", "Image Src"];
  assert.deepEqual(C.guessColumns(h), [1, 2]);
});

test("catalogue verdicts per product, HTML stripped", () => {
  const csv = "Handle,Title,Body (HTML)\n" +
    "a,Organic Green Tea,<p>Fresh and delicious tea from the mountains</p>\n" +
    "b,Thé vert biologique,<p>Un thé frais et délicieux des montagnes</p>\n";
  const r = C.analyzeCatalog(csv);
  assert.equal(r.items.length, 2);
  assert.equal(r.items[0].verdict.level, "fail");
  assert.equal(r.items[1].verdict.level, "pass");
  assert.deepEqual(r.summary, { pass: 1, warn: 0, fail: 1, unknown: 0 });
  assert.ok(r.items[0].english.includes("organic"));
});

test("fines follow the Charter: doubled then tripled for repeat offences", () => {
  assert.deepEqual(C.fineRange(1, 0), { min: 3000, max: 30000 });
  assert.deepEqual(C.fineRange(1, 1), { min: 6000, max: 60000 });
  assert.deepEqual(C.fineRange(2, 2), { min: 18000, max: 180000 });
});

test("the lexicon has no word in both languages", () => {
  const L = require("../src/lexicon.js");
  const fr = new Set(L.fr.split(" "));
  assert.ok(L.en.split(" ").every((w) => !fr.has(w)));
  assert.ok(fr.size > 20000);
});
