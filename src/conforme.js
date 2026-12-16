// ⚜️ Conforme — Loi 96 checks for labels, signs and catalogues. Runs in the browser and in Node.
(function (root) {
  const LEX = typeof module !== "undefined" && module.exports ? require("./lexicon.js") : root.ConformeLexicon;
  const FR = new Set(LEX.fr.split(" "));
  const EN = new Set(LEX.en.split(" "));
  const ACCENT = /[àâçéèêëîïôûùüÿœæ]/;
  // 🤝 short words that exist in both languages or carry no language
  const BOTH = new Set("a à x de la le en on in is it an as or ou et no non ok oui go max mini net bio pro eco éco vs n° no.".split(" "));
  const UNITS = /^(\d+([.,]\d+)?)(ml|l|g|kg|mg|oz|lb|lbs|cm|mm|m|%|w|v|mah|°c|°f|\$)?$/i;

  const norm = (w) => w.toLowerCase().normalize("NFC").replace(/^[^a-zà-ÿœæ0-9]+|[^a-zà-ÿœæ0-9]+$/g, "");

  // 🔤 split text into word tokens, keeping their original form
  function tokenize(text) {
    return (String(text).match(/[A-Za-zÀ-ÖØ-öø-ÿŒœÆæ0-9][A-Za-zÀ-ÖØ-öø-ÿŒœÆæ0-9'’.,%°$-]*/g) || [])
      .flatMap((t) => t.split(/['’]/).filter(Boolean).map((p) => p))
      .map((t) => t.replace(/[.,-]+$/, ""))
      .filter((t) => t.length);
  }

  // 🏷️ fr | en | mark (a trademark the user declared) | neutral (numbers, units, unknown, both)
  function classify(word, marks) {
    const w = norm(word);
    if (!w) return "neutral";
    if (marks && marks.has(w)) return "mark";
    if (UNITS.test(w) || /^\d/.test(w)) return "neutral";
    if (w.length < 2 || BOTH.has(w)) return "neutral";
    if (FR.has(w)) return "fr";
    if (EN.has(w)) return "en";
    if (ACCENT.test(w)) return "fr";
    return "neutral";
  }

  function count(words) {
    const c = { fr: 0, en: 0, mark: 0, neutral: 0 };
    for (const w of words) c[w.lang]++;
    return c;
  }

  // 📝 any free text: a product description, a web page, a menu
  function analyzeText(text, marks) {
    const words = tokenize(text).map((t) => ({ text: t, lang: classify(t, marks) }));
    const c = count(words);
    const known = c.fr + c.en;
    return { words, count: c, frShare: known ? c.fr / known : null };
  }

  // 📦 product inscription: French required; another language may appear, never more prominently.
  // Trademarks may stay in another language, but generic words stay subject to the rule.
  function verdictLabel(c) {
    if (c.fr + c.en === 0) return { level: "unknown", key: "noText" };
    if (c.fr === 0) return { level: "fail", key: "labelNoFrench" };
    if (c.en > c.fr) return { level: "warn", key: "labelLessFrench" };
    return { level: "pass", key: "labelOk" };
  }

  // 🪧 public sign or poster: with a non-French trademark, French must clearly predominate,
  // which the regulation reads as at least twice the space. We measure OCR box areas.
  function verdictSign(boxes) {
    let fr = 0, other = 0;
    for (const b of boxes) {
      const a = Math.max(0, b.w) * Math.max(0, b.h);
      if (b.lang === "fr") fr += a;
      else if (b.lang === "en" || b.lang === "mark") other += a;
    }
    const ratio = other ? fr / other : fr ? Infinity : 0;
    if (!fr && !other) return { level: "unknown", key: "noText", ratio, fr, other };
    if (!fr) return { level: "fail", key: "signNoFrench", ratio, fr, other };
    if (ratio >= 2) return { level: "pass", key: "signOk", ratio, fr, other };
    if (ratio >= 1) return { level: "warn", key: "signEqual", ratio, fr, other };
    return { level: "fail", key: "signLess", ratio, fr, other };
  }

  // 🧾 CSV with quotes, commas or semicolons (Shopify, WooCommerce and Excel exports)
  function parseCSV(text) {
    const s = String(text).replace(/^﻿/, "");
    const first = s.split(/\r?\n/)[0] || "";
    const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : first.includes("\t") && !first.includes(",") ? "\t" : ",";
    const rows = []; let row = [], cell = "", q = false;
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (q) {
        if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') q = false;
        else cell += ch;
      } else if (ch === '"') q = true;
      else if (ch === sep) { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && s[i + 1] === "\n") i++;
        row.push(cell); cell = "";
        if (row.some((x) => x.trim() !== "")) rows.push(row);
        row = [];
      } else cell += ch;
    }
    row.push(cell);
    if (row.some((x) => x.trim() !== "")) rows.push(row);
    return rows;
  }

  const stripHTML = (h) => String(h).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#39;|&rsquo;/g, "'");

  // 🛒 catalogue: which text columns to check, then one verdict per product
  function guessColumns(header) {
    const want = /(title|titre|nom|name|description|body|desc|résumé|summary|caract|feature)/i;
    const skip = /(handle|sku|id$|url|image|price|prix|vendor|tag|seo|status|barcode|weight|qty|inventory|variant|option.*value|gtin|mpn|_en$|\(en\)|english|anglais)/i;
    return header.map((h, i) => (want.test(h) && !skip.test(h) ? i : -1)).filter((i) => i >= 0);
  }

  function analyzeCatalog(csv, marks, cols) {
    const rows = parseCSV(csv);
    if (rows.length < 2) return { header: rows[0] || [], cols: [], items: [], summary: { pass: 0, warn: 0, fail: 0, unknown: 0 } };
    const header = rows[0];
    const use = cols && cols.length ? cols : guessColumns(header);
    const nameCol = use[0] ?? 0;
    const items = [];
    for (let r = 1; r < rows.length; r++) {
      const text = use.map((i) => stripHTML(rows[r][i] || "")).join(" \n ");
      if (!text.trim()) continue;
      const a = analyzeText(text, marks);
      const v = verdictLabel(a.count);
      const english = [...new Set(a.words.filter((w) => w.lang === "en").map((w) => norm(w.text)))].slice(0, 8);
      items.push({ row: r + 1, name: stripHTML(rows[r][nameCol] || "").trim().slice(0, 80), count: a.count, frShare: a.frShare, verdict: v, english });
    }
    const summary = { pass: 0, warn: 0, fail: 0, unknown: 0 };
    items.forEach((i) => summary[i.verdict.level]++);
    return { header, cols: use, items, summary };
  }

  // 💸 Charter of the French Language: $3,000–$30,000 per offence for a business,
  // doubled for a second offence and tripled after; each day can count as a separate offence.
  function fineRange(offences, repeat) {
    const k = repeat >= 2 ? 3 : repeat === 1 ? 2 : 1;
    return { min: 3000 * k * offences, max: 30000 * k * offences };
  }

  const api = { tokenize, classify, norm, analyzeText, verdictLabel, verdictSign, parseCSV, guessColumns, analyzeCatalog, stripHTML, fineRange };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Conforme = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
