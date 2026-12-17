// 🧪 billing bot: Stripe events → licence keys and emails (fake Stripe, real signatures)
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const B = require("../monitor/billing.js");
const L = require("../src/licence.js");

const END = 1798761600; // 2027-01-01
const sub = (plan, id = "sub_1", status = "active") => ({ id, object: "subscription", customer: "cus_1", status, metadata: {}, items: { data: [{ current_period_end: END, price: { id: "price_" + plan, lookup_key: "conforme_" + plan + "_monthly", metadata: { plan } } }] } });
const session = (extra = {}) => ({ id: "cs_1", mode: "subscription", subscription: "sub_1", payment_status: "paid", customer_details: { email: "proprio@epicerie.ca", name: "Marie Tremblay" }, custom_fields: [{ key: "entreprise", text: { value: "Épicerie Tremblay" } }], ...extra });
const ev = (type, object, id, created = 1797400000) => ({ id: id || "evt_" + type + Math.random(), type, created, data: { object } });

async function setup(subs) {
  const keys = await L.generateKeys();
  const get = async (p) => { const s = subs[p.split("/")[1]]; if (!s) throw new Error("404 " + p); return s; };
  return { keys, deps: { get, issue: (p) => L.issue(keys.privateJwk, p) } };
}
const keyFrom = (html) => decodeURIComponent(html.match(/#licence=([^"]+)/)[1]);

test("a paid checkout sends a valid licence for the right company, plan and date", async () => {
  const { keys, deps } = await setup({ sub_1: sub("pme") });
  const state = { licences: {} };
  const [m] = await B.handleEvent(ev("checkout.session.completed", session()), state, deps);
  assert.equal(m.to, "proprio@epicerie.ca");
  assert.match(m.subject, /licence PME/);
  const v = await L.verify(keys.publicJwk, keyFrom(m.html), "2026-12-20");
  assert.deepEqual([v.valid, v.plan, v.company, v.expires], [true, "pme", "Épicerie Tremblay", "2027-01-08"]);
  assert.equal(state.licences.sub_1.email, "proprio@epicerie.ca");
});

test("an unpaid async checkout waits; async success then sends", async () => {
  const { deps } = await setup({ sub_1: sub("pro") });
  const state = { licences: {} };
  assert.equal((await B.handleEvent(ev("checkout.session.completed", session({ payment_status: "unpaid" })), state, deps)).length, 0);
  const out = await B.handleEvent(ev("checkout.session.async_payment_succeeded", session()), state, deps);
  assert.equal(out.length, 1); assert.match(out[0].subject, /Détaillants/);
});

test("renewals send a fresh key; the first invoice does not double-send", async () => {
  const { keys, deps } = await setup({ sub_1: sub("pme") });
  const state = { licences: { sub_1: { company: "Épicerie Tremblay", email: "proprio@epicerie.ca", plan: "pme" } } };
  assert.equal((await B.handleEvent(ev("invoice.paid", { id: "in_0", billing_reason: "subscription_create", parent: { subscription_details: { subscription: "sub_1" } } }), state, deps)).length, 0);
  const [m] = await B.handleEvent(ev("invoice.paid", { id: "in_1", billing_reason: "subscription_cycle", customer_email: "proprio@epicerie.ca", parent: { subscription_details: { subscription: "sub_1" } } }), state, deps);
  assert.match(m.subject, /renouvelée/);
  assert.equal((await L.verify(keys.publicJwk, keyFrom(m.html), "2026-12-20")).company, "Épicerie Tremblay");
});

test("upgrading to the agency plan sends a Pro key right away", async () => {
  const { keys, deps } = await setup({});
  const state = { licences: { sub_1: { company: "Agence Nord", email: "a@n.ca", plan: "pme" } } };
  const [m] = await B.handleEvent(ev("customer.subscription.updated", sub("pro")), state, deps);
  assert.equal((await L.verify(keys.publicJwk, keyFrom(m.html), "2026-12-20")).plan, "pro");
  assert.equal(state.licences.sub_1.plan, "pro");
});

test("cancellation, failed payment and disputes notify the right people", async () => {
  const { deps } = await setup({});
  const state = { licences: { sub_1: { company: "A", email: "a@a.ca", plan: "pme", expires: "2027-01-08" } } };
  const c = await B.handleEvent(ev("customer.subscription.deleted", sub("pme", "sub_1", "canceled")), state, deps);
  assert.equal(c[0].to, "a@a.ca"); assert.equal(state.licences.sub_1.status, "canceled");
  const f = await B.handleEvent(ev("invoice.payment_failed", { id: "in_2", customer_email: "a@a.ca", attempt_count: 1, parent: { subscription_details: { subscription: "sub_1" } } }), state, deps);
  assert.deepEqual(f.map((x) => x.to), ["a@a.ca", "OWNER"]);
  const d = await B.handleEvent(ev("charge.dispute.created", { id: "dp_1", charge: "ch_1" }), state, deps);
  assert.equal(d[0].to, "OWNER");
});

test("the poller is idempotent and walks pages oldest first", async () => {
  const keys = await L.generateKeys();
  const all = [
    ev("checkout.session.completed", session(), "evt_b", 1797400100),
    ev("checkout.session.completed", { ...session(), subscription: "sub_2", custom_fields: [{ key: "entreprise", text: { value: "Deux" } }] }, "evt_a", 1797400000),
  ];
  const subs = { sub_1: sub("pme"), sub_2: sub("pro", "sub_2") };
  const get = async (p, q) => {
    if (p === "events") { const i = q.starting_after ? all.findIndex((e) => e.id === q.starting_after) + 1 : 0; return { data: all.slice(i, i + 1), has_more: i + 1 < all.length }; }
    return subs[p.split("/")[1]];
  };
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "bill-")), "billing.json");
  fs.writeFileSync(stateFile, JSON.stringify({ since: 0, seen: [], licences: {} }));
  const sent = [];
  const send = async (m) => { sent.push(m.subject + " " + m.to); return "ok"; };
  const r1 = await B.run({ get, issue: (p) => L.issue(keys.privateJwk, p), stateFile, send });
  assert.equal(r1.processed, 2); assert.equal(sent.length, 2);
  assert.match(sent[0], /Détaillants/); // evt_a is older, handled first
  await B.run({ get, issue: (p) => L.issue(keys.privateJwk, p), stateFile, send });
  assert.equal(sent.length, 2, "nothing is sent twice");
});

test("emails escape what customers typed", () => {
  const { html } = B.licenceEmail({ plan: "pme", company: "<script>x</script>", expires: "2027-01-01" }, "k.k", false);
  assert.ok(!html.includes("<script>x"));
});
