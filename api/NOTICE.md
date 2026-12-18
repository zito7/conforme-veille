# Composants de tiers

Conforme est © 2026 Joseph Lenz, tous droits réservés. Il utilise les composants suivants, chacun sous sa propre licence :

| Composant | Utilisation | Licence | Texte |
|---|---|---|---|
| [Tesseract.js](https://github.com/naptha/tesseract.js) 5 | Lecture du texte des photos | Apache-2.0 | `vendor/LICENSE-tesseract.js.md` |
| [tesseract.js-core](https://github.com/naptha/tesseract.js-core) | Moteur OCR en WebAssembly | Apache-2.0 | `vendor/LICENSE-tesseract.js-core` |
| Données de langue `fra` et `eng` ([tessdata_best](https://github.com/tesseract-ocr/tessdata_best), via @tesseract.js-data) | Reconnaissance du français et de l’anglais | Apache-2.0 / MIT | `vendor/lang/README-data.md` |
| [Archivo](https://github.com/Omnibus-Type/Archivo) (Omnibus-Type), via Fontsource | Police de caractères | SIL Open Font License 1.1 | `fonts/LICENSE-Archivo-OFL.txt` |
| [wordfreq](https://github.com/rspeer/wordfreq) (Robyn Speer) | Fréquences de mots utilisées par le serveur pour distinguer le français de l’anglais | Données : CC BY-SA 4.0 | https://creativecommons.org/licenses/by-sa/4.0/ |

Les listes de mots du serveur sont dérivées des données de wordfreq, elles-mêmes tirées notamment de Wikipédia, d’OpenSubtitles, de Google Books Ngrams et du Leeds Internet Corpus. Elles ne sont pas distribuées ; si elles l’étaient, ce serait sous la même licence CC BY-SA 4.0.
