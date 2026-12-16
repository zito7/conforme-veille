// 💾 Conforme — "Mon espace": companies, analyses, settings. IndexedDB in the browser, memory elsewhere.
(function (root) {
  const DB = "conforme", OS = "kv", VERSION = 1;
  const mem = new Map();
  let dbp = null;
  function open() {
    if (typeof indexedDB === "undefined") return Promise.resolve(null);
    if (!dbp) dbp = new Promise((res) => {
      try {
        const r = indexedDB.open(DB, VERSION);
        r.onupgradeneeded = () => r.result.createObjectStore(OS);
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      } catch (e) { res(null); }
    });
    return dbp;
  }
  async function get(k, d) {
    const db = await open();
    if (!db) return mem.has(k) ? structuredClone(mem.get(k)) : d;
    return new Promise((res) => { const t = db.transaction(OS).objectStore(OS).get(k); t.onsuccess = () => res(t.result === undefined ? d : t.result); t.onerror = () => res(d); });
  }
  async function set(k, v) {
    const db = await open();
    if (!db) { mem.set(k, structuredClone(v)); return; }
    return new Promise((res) => { const t = db.transaction(OS, "readwrite"); t.objectStore(OS).put(v, k); t.oncomplete = () => res(); t.onerror = () => res(); });
  }

  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  async function load() {
    let companies = await get("companies", null);
    if (!companies || !companies.length) companies = [{ id: uid(), name: "", logo: "", marks: [] }];
    const settings = await get("settings", { current: companies[0].id, licence: "", lang: "" });
    if (!companies.some((c) => c.id === settings.current)) settings.current = companies[0].id;
    const analyses = await get("analyses", []);
    return { companies, settings, analyses };
  }
  const save = (s) => Promise.all([set("companies", s.companies), set("settings", s.settings), set("analyses", s.analyses)]);

  // 🗃️ keep history lean: details are trimmed, the summary always stays
  function addAnalysis(state, a, max) {
    const item = { id: uid(), date: new Date().toISOString(), companyId: state.settings.current, ...a };
    state.analyses.unshift(item);
    const mine = state.analyses.filter((x) => x.companyId === item.companyId);
    if (isFinite(max) && mine.length > max) { const drop = new Set(mine.slice(max).map((x) => x.id)); state.analyses = state.analyses.filter((x) => !drop.has(x.id)); }
    return item;
  }

  function exportJSON(state) { return JSON.stringify({ app: "conforme", version: 1, exported: new Date().toISOString(), ...state }, null, 1); }
  function importJSON(text) {
    const d = JSON.parse(text);
    if (d.app !== "conforme" || !Array.isArray(d.companies) || !Array.isArray(d.analyses)) throw new Error("not a Conforme backup");
    return { companies: d.companies, settings: d.settings || { current: d.companies[0].id }, analyses: d.analyses };
  }

  // 📈 one compliance score per analysis, for the progress chart (0–100)
  function score(a) {
    const s = a.summary || {};
    if (a.type === "catalog") { const t = (s.pass || 0) + (s.warn || 0) + (s.fail || 0); return t ? Math.round(((s.pass || 0) + 0.5 * (s.warn || 0)) / t * 100) : null; }
    if (a.type === "site") return s.coverage == null ? null : Math.round(s.coverage * 100 * (s.untranslatedCount ? 0.9 : 1));
    return { pass: 100, warn: 50, fail: 0 }[a.level] ?? null;
  }

  const api = { load, save, addAnalysis, exportJSON, importJSON, score, uid, _get: get, _set: set };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ConformeStore = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
