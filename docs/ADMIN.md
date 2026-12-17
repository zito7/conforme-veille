# 🛠️ Faire tourner Conforme (guide du propriétaire)

Le site public (zito7/conforme) n’a que l’interface. Le moteur d’analyse tourne sur le serveur Conforme (Cloudflare Worker, dossier `api/` de ce dépôt privé), qui vérifie à chaque demande la licence, l’abonnement Stripe et la limite du jour.

## 0. Mettre le serveur en ligne (Cloudflare)

1. Crée ton compte sur cloudflare.com (gratuit). Note ton **Account ID** (Workers & Pages, colonne de droite).
2. Crée un jeton : **My Profile → API Tokens → Create Token → modèle « Edit Cloudflare Workers »**.
3. Ensuite, depuis `api/` :

```bash
export CLOUDFLARE_API_TOKEN=…  CLOUDFLARE_ACCOUNT_ID=…
npx wrangler kv namespace create QUOTA          # copie l’id dans wrangler.toml
npx wrangler secret put HMAC_SECRET             # une longue chaîne aléatoire (openssl rand -hex 32)
npx wrangler secret put REPORT_PRIVATE_KEY      # contenu de report-private.jwk
npx wrangler secret put STRIPE_KEY              # clé restreinte Stripe, lecture des abonnements
npx wrangler deploy --var LICENCE_PUBLIC_KEY:"$(node -p 'JSON.stringify(require("../src/config.js").publicKey)')"
```

4. Mets l’adresse `https://conforme-api.<ton-sous-domaine>.workers.dev` dans `src/config.js` du dépôt public (`api`), et pousse.

Limites (fichier `api/src/limits.mjs`) : essai 50 produits, 10 pages et 20 000 mots par jour et par adresse IP ; PME et Détaillants beaucoup plus. Sur le forfait gratuit de Cloudflare, le travail est découpé en petits morceaux (50 produits, 6 pages par appel). Passe à Workers Paid (5 $ US/mois) si les gros catalogues donnent des erreurs.


## 1. Paiements Stripe (déjà en place en mode test)

Déjà créés dans ton compte Stripe **en mode test** :

| Élément | Valeur |
|---|---|
| Produit « Conforme PME » | 49 $ CA / mois, code fiscal SaaS (`txcd_10103001`), taxes en sus |
| Produit « Conforme Détaillants et agences » | 199 $ CA / mois |
| Payment Links | branchés sur les boutons « S’abonner » (`src/config.js`), retour vers `#merci` |
| Portail client | changement de carte, factures, passage PME ↔ agences, annulation en fin de période ; bouton dans Mon espace |

Les liens demandent l’adresse de facturation, le numéro de TPS/TVQ du client (facultatif) et le **nom de l’entreprise**, qui va sur la licence.

**Taxes :** tant que tes ventes taxables restent sous 30 000 $ sur quatre trimestres, tu es un « petit fournisseur » et tu n’as pas à percevoir la TPS/TVQ. Au-delà, inscris-toi à Revenu Québec, ajoute l’inscription dans Stripe Tax et active `automatic_tax` sur les Payment Links. Les prix sont déjà configurés pour ça.

**Passer en mode réel :** active ton compte Stripe (identité, compte bancaire), refais les produits, liens et portail en mode réel (ou copie-les depuis le mode test dans le tableau de bord), puis remplace les trois liens `test_…` dans `src/config.js`.

## 2. Licences automatiques (le « robot de facturation »)

`monitor/billing.js` lit les événements Stripe toutes les 15 minutes et :

- après un paiement : crée la licence (forfait, nom d’entreprise, valide jusqu’à la fin de la période + 7 jours) et l’envoie par courriel avec un bouton **« Activer ma licence en un clic »** ;
- à chaque renouvellement payé ou changement de forfait : envoie une nouvelle clé ;
- paiement refusé : prévient le client et toi ; annulation : prévient le client ;
- contestation, remboursement, alerte de fraude : te prévient.

Mise en place, dans le dépôt privé (voir section 3) :

1. Copie `monitor/billing-workflow-template.yml` en `.github/workflows/billing.yml`.
2. Dans Stripe : **Développeurs → Clés API → Créer une clé restreinte** avec, en lecture seule : Events, Checkout Sessions, Subscriptions, Customers, Invoices.
3. Secrets du dépôt : `STRIPE_RESTRICTED_KEY` (la clé restreinte), `CONFORME_PRIVATE_KEY` (le contenu de `private.jwk`), `RESEND_API_KEY`. Variables : `MONITOR_FROM`, `OWNER_EMAIL` (ton courriel), `PORTAL_URL` (le lien du portail client).

Émission manuelle toujours possible :

```bash
node tools/licence.js issue "Épicerie Tremblay" pme 2027-01-16 client@exemple.ca
```

⚠️ La clé privée (`private.jwk`) signe les licences. Garde-la hors du dépôt public (le `.gitignore` la bloque) et fais-en une copie de sauvegarde. Si tu la perds, refais `node tools/licence.js keygen` : toutes les anciennes clés cesseront de fonctionner.

## 3. Vérification hebdomadaire par courriel (forfait 199 $)

Les données des clients restent privées, donc dans un **dépôt privé** séparé :

1. Crée un dépôt privé `conforme-veille` et copies-y `src/`, `monitor/` et `package.json`.
2. Renomme `monitor/workflow-template.yml` en `.github/workflows/weekly.yml`.
3. Copie `monitor/clients.example.json` en `monitor/clients.json` et remplis un bloc par client (site, catalogue CSV public s’il y en a un, marques, courriels).
4. Sur [resend.com](https://resend.com) : vérifie ton domaine, crée une clé d’API, puis dans le dépôt : **Settings → Secrets → Actions** → `RESEND_API_KEY`, et **Variables** → `MONITOR_FROM` = `Conforme <alertes@ton-domaine.com>`.
5. Onglet **Actions → conforme-weekly → Run workflow** pour un premier essai. Ensuite, ça part tout seul chaque lundi matin.

Essai sans envoyer : `node monitor/monitor.js --dry-run` écrit les courriels dans `monitor/out/`.

## 5. Avant chaque mise en ligne

```bash
npm test
```
