# Directives pour agents autonomes — InkFlow

La source de vérité technique et comportementale du projet est [`AGENTS.md`](AGENTS.md) : lis-la intégralement avant toute modification.

## Règles essentielles
- **Dépôt** : dépôt public `https://github.com/inkfloworg/inkflow.git` (organisation `inkfloworg`), branche principale `main`.
- **Workflow Git** : commits et pushes directs sur `main` autorisés. La branche `main` est protégée contre les *force pushes* et la suppression : ne jamais réécrire l'historique Git ni lancer `git push --force`.
- **Code & bundle** : les sources front-end sont dans `src/` et assemblées vers `app.js` via `npm run build:app` (vérifié par la CI). Ne pas éditer `app.js` manuellement sans modifier `src/` (sauf la clé publique via `scripts/bons-banquier.js`).
- **Rendu adaptatif** : l'application adapte automatiquement son rendu à la fréquence d'affichage de l'écran ; préserver l'architecture triple canvas (`#pdfBgCanvas`, `#inkCanvas`, `#activeInkCanvas`), `invalidateStaticInkCache()`, `cloneStrokeFast()` et le démarrage paresseux de Détente (`initDetenteStartup()`).
- **Hors-ligne strict** : zéro dépendance CDN externe ; conserver les bibliothèques locales dans `vendor/`.
- **Secrets & fichiers privés** : ne jamais lire, afficher, copier ni commiter de secret, jeton ou clé privée (notamment `Documents\InkFlow-banquier\cle-privee-bons.pem` et `clients.json` qui restent hors dépôt).

## Vérifications avant chaque push sur `main`
```bash
npm run build:app
npm test
npm run build:dist
npm run test:dist
npm run verify:webview2
```
À la fin de chaque tâche, vérifier `git fetch origin`, `git status -sb`, commiter et pousser sur `origin main` (sauf consigne contraire explicite).
