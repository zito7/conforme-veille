# 🔒 Conforme · veille et facturation (privé)

Données des clients et robots planifiés de [Conforme](https://github.com/zito7/conforme). Ne jamais rendre ce dépôt public.

| Fichier | Rôle |
|---|---|
| `monitor/clients.json` | Un bloc par client de la veille hebdomadaire (voir `clients.example.json` dans le dépôt public) |
| `.github/workflows/weekly.yml` | Chaque lundi : vérifie les sites et catalogues, envoie le rapport par courriel |
| `.github/workflows/billing.yml` | Toutes les 15 min : paiements Stripe → clés de licence par courriel |
| `monitor/state/` | Ce qui a déjà été vu, pour comparer et ne rien envoyer deux fois |

Secrets (Settings → Secrets and variables → Actions) : `STRIPE_RESTRICTED_KEY`, `CONFORME_PRIVATE_KEY`, `RESEND_API_KEY`.
Variables : `MONITOR_FROM`, `OWNER_EMAIL`, `PORTAL_URL`.

`src/` est une copie du moteur du dépôt public : recopie-la après chaque mise à jour.

© 2026 Joseph Lenz. Tous droits réservés.
