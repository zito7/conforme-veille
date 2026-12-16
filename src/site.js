// 🌐 Conforme — whole-website checks. Pure functions + a crawler that takes any fetch().
(function (root) {
  const C = typeof module !== "undefined" && module.exports ? require("./conforme.js") : root.Conforme;

  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", ecirc: "ê", ocirc: "ô", icirc: "î", ucirc: "û", laquo: "«", raquo: "»", hellip: "…", mdash: "—", ndash: "–" };
  const decode = (s) => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e.toLowerCase()] ?? m;
  });

  // 🧹 what a visitor actually reads: text, alt, title, placeholder, aria-label, button values
  function visibleText(html) {
    const h = String(html).replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template|iframe|code|pre)\b[\s\S]*?<\/\1>/gi, " ");
    const attrs = [];
    h.replace(/\s(alt|title|placeholder|aria-label)\s*=\s*("([^"]*)"|'([^']*)')/gi, (m, a, q, d, s) => { attrs.push(d ?? s); return m; });
    h.replace(/<input\b[^>]*type\s*=\s*["']?(submit|button)["']?[^>]*>/gi, (m) => { const v = m.match(/value\s*=\s*["']([^"']*)/i); if (v) attrs.push(v[1]); return m; });
    const body = h.replace(/<\/(p|div|li|h[1-6]|tr|td|th|section|article|header|footer|nav|button|a|label|option|br)\s*>|<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ");
    return decode(body + "\n" + attrs.join("\n")).replace(/[ \t\f\v ]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
  }

  const declaredLang = (html) => ((String(html).match(/<html\b[^>]*\blang\s*=\s*["']?([a-z]{2})/i) || [])[1] || "").toLowerCase();
  const title = (html) => decode(((String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || "").trim()).slice(0, 120);

  const SKIP = /\.(pdf|jpe?g|png|gif|webp|svg|ico|zip|mp4|mp3|webm|css|js|json|xml|woff2?|ttf|eot|docx?|xlsx?|pptx?)(\?|$)/i;
  function links(html, base) {
    const out = new Set(); let b;
    try { b = new URL(base); } catch { return []; }
    String(html).replace(/<a\b[^>]*\bhref\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (m, x, d, s, u) => {
      const href = decode(d ?? s ?? u ?? "").trim();
      if (!href || /^(mailto|tel|javascript|data):|^#/i.test(href)) return m;
      try { const url = new URL(href, b); url.hash = ""; if (url.origin === b.origin && !SKIP.test(url.pathname)) out.add(url.href); } catch {}
      return m;
    });
    return [...out];
  }

  function alternates(html, base) {
    const out = {};
    String(html).replace(/<link\b[^>]*>/gi, (tag) => {
      if (!/rel\s*=\s*["']?alternate/i.test(tag)) return tag;
      const hl = (tag.match(/hreflang\s*=\s*["']?([a-z-]+)/i) || [])[1], hr = (tag.match(/href\s*=\s*["']([^"']+)/i) || [])[1];
      if (hl && hr) try { out[hl.toLowerCase().slice(0, 2)] = new URL(decode(hr), base).href; } catch {}
      return tag;
    });
    return out;
  }

  // 🗣️ sentences a visitor would see in English on a French page
  function englishSentences(text, marks) {
    return text.split(/(?<=[.!?])\s+|\n|\s[|•·]\s/).map((s) => s.trim()).filter((s) => s.length > 3).filter((s) => {
      const c = C.analyzeText(s, marks).count;
      return c.en >= 3 && c.en >= 2 * c.fr;
    }).slice(0, 40);
  }

  function analyzePage(url, html, marks) {
    const text = visibleText(html);
    const a = C.analyzeText(text, marks);
    const lang = declaredLang(html);
    const share = a.frShare;
    const isFr = share == null ? lang === "fr" : share >= 0.6 || (lang === "fr" && share >= 0.4);
    const isEn = !isFr && share != null && share <= 0.4;
    return {
      url, title: title(html), lang, words: a.count.fr + a.count.en, frShare: share,
      kind: isFr ? "fr" : isEn ? "en" : "mixed",
      alternates: alternates(html, url),
      english: isFr || (!isEn) ? englishSentences(text, marks) : [],
      links: links(html, url),
    };
  }

  // 🔁 the French twin of an English page, by hreflang first, then by the usual URL patterns
  function frenchCandidates(url, alts) {
    const c = [];
    if (alts && alts.fr) c.push(alts.fr);
    try {
      const u = new URL(url), p = u.pathname;
      const swap = (path) => { const v = new URL(u.href); v.pathname = path; return v.href; };
      if (/(^|\/)en(\/|$)/.test(p)) c.push(swap(p.replace(/(^|\/)en(\/|$)/, "$1fr$2")));
      if (/(^|\/)en-ca(\/|$)/i.test(p)) c.push(swap(p.replace(/(^|\/)en-ca(\/|$)/i, "$1fr-ca$2")));
      c.push(swap("/fr" + (p === "/" ? "/" : p)));
      c.push(swap("/fr-ca" + (p === "/" ? "/" : p)));
      if (/^en\./.test(u.hostname)) { const v = new URL(u.href); v.hostname = u.hostname.replace(/^en\./, "fr."); c.push(v.href); }
      if (u.searchParams.get("lang")) { const v = new URL(u.href); v.searchParams.set("lang", "fr"); c.push(v.href); }
    } catch {}
    return [...new Set(c)];
  }

  const strip = (u) => u.replace(/\/$/, "");
  function siteReport(pages) {
    const by = new Map(pages.map((p) => [strip(p.url), p]));
    const fr = pages.filter((p) => p.kind === "fr"), en = pages.filter((p) => p.kind === "en");
    const missing = [];
    let paired = 0;
    for (const p of en) {
      const twin = frenchCandidates(p.url, p.alternates).map((u) => by.get(strip(u))).find((q) => q && q.kind === "fr");
      if (twin) paired++; else missing.push(p.url);
    }
    const coverage = en.length ? paired / en.length : fr.length ? 1 : 0;
    const untranslated = fr.filter((p) => p.english.length).map((p) => ({ url: p.url, sentences: p.english }));
    const nUn = untranslated.reduce((n, p) => n + p.sentences.length, 0);
    let level, key;
    if (!pages.length) { level = "unknown"; key = "siteEmpty"; }
    else if (!fr.length) { level = "fail"; key = "siteNoFrench"; }
    else if (coverage < 0.5) { level = "fail"; key = "siteLowCoverage"; }
    else if (coverage < 0.95 || nUn > 0) { level = "warn"; key = "siteGaps"; }
    else { level = "pass"; key = "siteOk"; }
    return { level, key, pages: pages.length, frPages: fr.length, enPages: en.length, mixed: pages.length - fr.length - en.length, coverage, missing, untranslated, untranslatedCount: nUn };
  }

  // 🤖 robots.txt: only the "User-agent: *" group, Disallow prefixes
  function robotsRules(txt) {
    const rules = []; let on = false;
    for (const raw of String(txt || "").split(/\r?\n/)) {
      const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
      const [k, ...v] = line.split(":"); const val = v.join(":").trim();
      if (/^user-agent$/i.test(k.trim())) on = val === "*";
      else if (on && /^disallow$/i.test(k.trim()) && val) rules.push(val);
    }
    return (path) => !rules.some((r) => path.startsWith(r));
  }

  // 🕷️ breadth-first crawl of one origin. fetchFn(url) → {ok, status, type, text}
  async function crawl(start, fetchFn, opts = {}) {
    const max = opts.maxPages || 60, marks = opts.marks, wait = opts.delayMs ?? 150;
    const origin = new URL(start).origin;
    let allowed = () => true;
    try { const r = await fetchFn(origin + "/robots.txt"); if (r.ok) allowed = robotsRules(r.text); } catch {}
    const queue = [new URL(start).href], seen = new Set(queue.map(strip)), pages = [], errors = [];
    // French entry points first: they are what we are looking for
    for (const u of [origin + "/fr/", origin + "/fr-ca/"]) if (!seen.has(strip(u))) { queue.push(u); seen.add(strip(u)); }
    while (queue.length && pages.length < max) {
      const url = queue.shift();
      if (!allowed(new URL(url).pathname)) continue;
      try {
        const r = await fetchFn(url);
        if (!r.ok || !/html/i.test(r.type || "text/html")) { if (r.status && r.status !== 404) errors.push({ url, status: r.status }); continue; }
        const p = analyzePage(r.url || url, r.text, marks);
        pages.push(p);
        opts.onProgress && opts.onProgress(pages.length, max, url);
        const next = [...Object.values(p.alternates), ...p.links];
        for (const n of next) { const k = strip(n); if (!seen.has(k) && n.startsWith(origin)) { seen.add(k); queue.push(n); } }
        // French twins jump the queue
        for (const c of frenchCandidates(p.url, p.alternates)) { const k = strip(c); if (!seen.has(k) && c.startsWith(origin)) { seen.add(k); queue.unshift(c); } }
      } catch (e) { errors.push({ url, status: String(e.message || e) }); }
      if (wait) await new Promise((r) => setTimeout(r, wait));
    }
    const slim = pages.map(({ links, ...p }) => p);
    return { start, origin, date: new Date().toISOString(), pages: slim, errors, report: siteReport(slim) };
  }

  // 📈 what changed since last time (for weekly checks)
  function diffReports(prev, cur) {
    if (!prev) return { isFirst: true, newMissing: cur.missing, fixedMissing: [], newSentences: cur.untranslatedCount, levelChanged: false };
    const pm = new Set(prev.missing), cm = new Set(cur.missing);
    return {
      isFirst: false,
      newMissing: cur.missing.filter((u) => !pm.has(u)),
      fixedMissing: prev.missing.filter((u) => !cm.has(u)),
      newSentences: cur.untranslatedCount - prev.untranslatedCount,
      levelChanged: prev.level !== cur.level, from: prev.level, to: cur.level,
    };
  }

  const api = { visibleText, declaredLang, title, links, alternates, englishSentences, analyzePage, frenchCandidates, siteReport, robotsRules, crawl, diffReports, decode };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ConformeSite = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
