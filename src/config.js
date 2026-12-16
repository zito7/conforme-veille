// ⚙️ Conforme settings. Edit here, no code to touch elsewhere.
(function (root) {
  const CONFIG = {
    // 🔑 public half of the licence key pair (tools/licence.js keygen writes it)
    publicKey: {"kty":"EC","crv":"P-256","x":"02T43ZxyBGghZ6N_ZyMM1YxCdVMGdR1jLt9QO18ESU0","y":"qgcwMxgcio7R4jEAHzZO7K5FrCyHk1h9qhlW45t1vPM"},
    // 💳 Stripe Payment Links (Stripe dashboard → Payment Links). Leave "" to show the contact link instead.
    // Set each link's "after payment" page to: https://zito7.github.io/conforme/#merci
    stripe: { pme: "https://buy.stripe.com/test_bJeaEQ7FEaBc3lP5Xg4gg00", pro: "https://buy.stripe.com/test_3cIcMYaRQfVw7C571k4gg01" },
    // 🧾 Stripe customer portal login (cancel, change card, invoices). TEST MODE links: replace with live ones at launch.
    portal: "https://billing.stripe.com/p/login/test_bJeaEQ7FEaBc3lP5Xg4gg00",
    contact: "https://lenzjoseph.com",
  };
  if (typeof module !== "undefined" && module.exports) module.exports = CONFIG;
  else root.ConformeConfig = CONFIG;
})(typeof globalThis !== "undefined" ? globalThis : this);
