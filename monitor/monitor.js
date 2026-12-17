#!/usr/bin/env node
// 📬 Conforme weekly check: crawls each client's site (and catalogue CSV), compares with last week, emails a report.
//   node monitor/monitor.js                 → check everyone in monitor/clients.json and send emails (needs RESEND_API_KEY)
//   node monitor/monitor.js --dry-run       → same, but writes the emails to monitor/out/ instead of sending
const fs = require("fs"), path = require("path");
const C = require("../src/conforme.js"), S = require("../src/site.js");

const DIR = __dirname;
const CLIENTS = process.env.CONFORME_CLIENTS || path.join(DIR, "clients.json");
const STATE = path.join(DIR, "state"), OUT = path.join(DIR, "out");
const UA = "ConformeBot/1.0 (+https://zito7.github.io/conforme/)";
const LVL = { pass: ["Conforme en apparence", "#08703c"], warn: ["À corriger", "#9a5b00"], fail: ["Non conforme", "#d7192d"], unknown: ["Aucune page lue", "#5b6478"] };
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const slug = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

async function fetchPage(url) {
  const r = await fetch(url, { headers: { "user-agent": UA }, redirect: "follow", signal: AbortSignal.timeout(20000) });
  const type = r.headers.get("content-type") || "";
  return { ok: r.ok, status: r.status, type, text: /html|text|csv/i.test(type) ? await r.text() : "", url: r.url };
}

// ✉️ the weekly email, plain HTML that survives every mail client
function emailHTML(client, site, diff, cat, catPrev) {
  const r = site && site.report, [label, color] = LVL[r ? r.level : "unknown"];
  const li = (a) => a.map((u) => `<li style="margin:2px 0">${esc(u)}</li>`).join("");
  let h = `<div style="font-family:Arial,sans-serif;max-width:640px;color:#0d1220">
<div style="background:#003da5;color:#fff;padding:16px 20px;border-radius:10px 10px 0 0"><b style="font-size:18px">Conforme · vérification hebdomadaire</b><br>${esc(client.name)}</div>
<div style="border:1px solid #d5ddeb;border-top:0;padding:18px 20px;border-radius:0 0 10px 10px">`;
  if (r) {
    h += `<div style="background:${color};color:#fff;padding:12px 14px;border-radius:8px;font-weight:bold;font-size:16px">${label}</div>
<p>${esc(site.origin)} · ${r.pages} pages lues · ${r.frPages} pages françaises · couverture française ${Math.round(r.coverage * 100)} % · ${r.untranslatedCount} phrases anglaises</p>`;
    if (diff.isFirst) h += `<p><b>Première vérification.</b> Les prochaines vous montreront ce qui a changé.</p>`;
    else {
      if (diff.levelChanged) h += `<p><b>Le verdict a changé :</b> ${esc(LVL[diff.from][0])} → ${esc(LVL[diff.to][0])}</p>`;
      if (diff.newMissing.length) h += `<p><b>Nouvelles pages sans version française (${diff.newMissing.length})</b></p><ul>${li(diff.newMissing.slice(0, 20))}</ul>`;
      if (diff.fixedMissing.length) h += `<p><b>Corrigées depuis la semaine dernière (${diff.fixedMissing.length})</b></p><ul>${li(diff.fixedMissing.slice(0, 20))}</ul>`;
      if (diff.newSentences > 0) h += `<p><b>${diff.newSentences} nouvelle(s) phrase(s) en anglais</b> sur des pages françaises.</p>`;
      if (!diff.levelChanged && !diff.newMissing.length && !diff.fixedMissing.length && diff.newSentences <= 0) h += `<p>Rien de nouveau cette semaine.</p>`;
    }
    if (r.missing.length) h += `<p><b>Toutes les pages sans version française (${r.missing.length})</b></p><ul>${li(r.missing.slice(0, 30))}</ul>`;
    if (r.untranslated.length) h += `<p><b>Anglais sur des pages françaises</b></p>` + r.untranslated.slice(0, 8).map((p) => `<p style="margin:6px 0"><span style="color:#003da5">${esc(p.url)}</span><br>${p.sentences.slice(0, 4).map((s) => `<span style="color:#d7192d">« ${esc(s)} »</span>`).join("<br>")}</p>`).join("");
  }
  if (cat) {
    const s = cat.summary;
    h += `<p style="margin-top:18px"><b>Catalogue :</b> ${s.pass} conformes · ${s.warn} à corriger · ${s.fail} non conformes${catPrev ? ` (semaine dernière : ${catPrev.fail} non conformes)` : ""}</p>`;
    const bad = cat.items.filter((i) => i.verdict.level === "fail").slice(0, 15);
    if (bad.length) h += `<ul>${bad.map((i) => `<li>${esc(i.name)} — ${esc(i.english.join(", "))}</li>`).join("")}</ul>`;
  }
  h += `<p style="font-size:12px;color:#4f5a70;margin-top:18px">Ouvrez <a href="https://zito7.github.io/conforme/">Conforme</a> pour le détail et le rapport PDF. Conforme est une aide à la vérification, pas un avis juridique.</p></div></div>`;
  return h;
}

async function send(to, subject, html) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: "Bearer " + process.env.RESEND_API_KEY, "content-type": "application/json" },
    body: JSON.stringify({ from: process.env.MONITOR_FROM || "Conforme <onboarding@resend.dev>", to, subject, html }),
  });
  if (!r.ok) throw new Error("Resend " + r.status + " " + (await r.text()));
}

async function checkClient(client, opts) {
  const key = slug(client.name), file = path.join(STATE, key + ".json");
  const prev = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const fetchFn = opts.fetchFn || fetchPage;
  let site = null, diff = null, cat = null;
  if (client.site) {
    site = await S.crawl(client.site, fetchFn, { maxPages: client.maxPages || 100, delayMs: opts.delayMs ?? 300, marks: new Set((client.marks || []).map(C.norm)) });
    diff = S.diffReports(prev.site, site.report);
  }
  if (client.catalogCsv) {
    const r = await fetchFn(client.catalogCsv);
    if (r.ok) cat = C.analyzeCatalog(r.text, new Set((client.marks || []).map(C.norm)));
  }
  const html = emailHTML(client, site, diff || {}, cat, prev.catalog);
  const level = site ? site.report.level : cat ? (cat.summary.fail ? "fail" : cat.summary.warn ? "warn" : "pass") : "unknown";
  const subject = `Conforme · ${client.name} · ${LVL[level][0]}`;
  fs.mkdirSync(STATE, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ date: new Date().toISOString(), site: site && site.report, catalog: cat && cat.summary }, null, 1));
  return { key, html, subject, level };
}

async function main(argv = process.argv.slice(2), opts = {}) {
  const dry = argv.includes("--dry-run");
  const clients = JSON.parse(fs.readFileSync(CLIENTS, "utf8"));
  if (!dry && !process.env.RESEND_API_KEY) { console.error("RESEND_API_KEY is missing (or use --dry-run)"); process.exit(1); }
  let failures = 0;
  for (const client of clients) {
    try {
      const r = await checkClient(client, opts);
      if (dry || !client.emails || !client.emails.length) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, r.key + ".html"), r.html); console.log("📝", client.name, "→", r.level, "(monitor/out/" + r.key + ".html)"); }
      else { await send(client.emails, r.subject, r.html); console.log("📬", client.name, "→", r.level, "sent to", client.emails.join(", ")); }
    } catch (e) { failures++; console.error("❌", client.name, e.message); }
  }
  if (failures) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = { emailHTML, checkClient, main, slug };
