// 🔑 Conforme — signed licence keys (ECDSA P-256). Verified offline, no server.
// key = base64url(JSON payload) + "." + base64url(signature)
// payload = { c: company, p: "pme" | "pro", e: "YYYY-MM-DD" (expiry), i: "YYYY-MM-DD" (issued), m?: email }
(function (root) {
  const subtle = () => (globalThis.crypto && globalThis.crypto.subtle) || require("crypto").webcrypto.subtle;
  const ALG = { name: "ECDSA", namedCurve: "P-256" }, SIG = { name: "ECDSA", hash: "SHA-256" };

  const PLANS = {
    free: { label: "Essai", catalog: 50, sitePages: 10, brandedPdf: false, companies: 1, history: 20 },
    pme: { label: "PME", catalog: Infinity, sitePages: 200, brandedPdf: true, companies: 1, history: Infinity },
    pro: { label: "Détaillants et agences", catalog: Infinity, sitePages: 1000, brandedPdf: true, companies: 25, history: Infinity },
  };

  const b64u = {
    enc(bytes) { let s = ""; new Uint8Array(bytes).forEach((b) => (s += String.fromCharCode(b))); return (typeof btoa === "function" ? btoa(s) : Buffer.from(s, "binary").toString("base64")).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); },
    dec(str) { const s = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4); const bin = typeof atob === "function" ? atob(s) : Buffer.from(s, "base64").toString("binary"); return Uint8Array.from(bin, (c) => c.charCodeAt(0)); },
  };
  const utf8 = { enc: (s) => new TextEncoder().encode(s), dec: (b) => new TextDecoder().decode(b) };

  async function generateKeys() {
    const k = await subtle().generateKey(ALG, true, ["sign", "verify"]);
    return { privateJwk: await subtle().exportKey("jwk", k.privateKey), publicJwk: await subtle().exportKey("jwk", k.publicKey) };
  }

  async function issue(privateJwk, payload) {
    const key = await subtle().importKey("jwk", privateJwk, ALG, false, ["sign"]);
    const body = b64u.enc(utf8.enc(JSON.stringify(payload)));
    const sig = await subtle().sign(SIG, key, utf8.enc(body));
    return body + "." + b64u.enc(sig);
  }

  // ✅ {valid, plan, company, expires, reason}
  async function verify(publicJwk, licenceKey, today) {
    try {
      const [body, sig] = String(licenceKey || "").trim().split(".");
      if (!body || !sig) return { valid: false, plan: "free", reason: "format" };
      const key = await subtle().importKey("jwk", publicJwk, ALG, false, ["verify"]);
      const ok = await subtle().verify(SIG, key, b64u.dec(sig), utf8.enc(body));
      if (!ok) return { valid: false, plan: "free", reason: "signature" };
      const p = JSON.parse(utf8.dec(b64u.dec(body)));
      const now = today || new Date().toLocaleDateString("en-CA");
      if (!PLANS[p.p]) return { valid: false, plan: "free", reason: "plan" };
      if (p.e && p.e < now) return { valid: false, plan: "free", reason: "expired", company: p.c, expires: p.e };
      return { valid: true, plan: p.p, company: p.c, expires: p.e, email: p.m };
    } catch (e) { return { valid: false, plan: "free", reason: "format" }; }
  }

  const limits = (plan) => PLANS[plan] || PLANS.free;

  const api = { PLANS, generateKeys, issue, verify, limits, b64u };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ConformeLicence = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
