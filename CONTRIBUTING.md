# Contribuer à InkFlow

Merci de contribuer au projet ! Ce guide décrit le workflow du dépôt public [`inkfloworg/inkflow`](https://github.com/inkfloworg/inkflow).

## 1. Préparer votre environnement local

```bash
git clone https://github.com/inkfloworg/inkflow.git
cd inkflow
npm install
npm test
```

## 2. Workflow Git

- **Propriétaires / mainteneurs (et agents autorisés)** : les commits et pushes directs sur `main` sont autorisés. La branche `main` est protégée contre les *force pushes* et la suppression : ne réécrivez jamais l'historique Git.
- **Contributeurs externes** : créez un fork du dépôt, ouvrez une branche descriptive puis soumettez une Pull Request vers `main` :

```bash
git checkout -b feat/ma-nouvelle-fonctionnalite
# ou
git checkout -b fix/correction-stylet
```

## 3. Vérifier avant de pousser ou de soumettre

Si vous modifiez un module dans `src/`, une feuille dans `src/styles/` ou le moteur Rust dans `src-rust/inkflow-engine/`, régénérez les artefacts correspondants (`app.js`, `styles.css`, `vendor/inkflow_engine.wasm` + `vendor/inkflow-engine-wasm.js`), puis vérifiez l'ensemble de la suite de tests (source et bundle production `dist/`) :

```bash
npm run build:app
npm run build:styles
npm run build:wasm   # si src-rust/inkflow-engine/ a été modifié
npm run test:rust    # tests unitaires natifs Rust
npm test
npm run build:dist
npm run test:dist
npm run verify:webview2
```

### Règles importantes
- **100 % hors-ligne** : n'ajoutez aucune dépendance CDN externe (toutes les bibliothèques doivent résider dans `vendor/` ou `node_modules`).
- **Performance & rendu adaptatif** : l'application s'adapte à la fréquence d'affichage de l'écran ; ne redessinez jamais le calque statique (`#inkCanvas`) pendant `pointermove`, passez par le calque actif (`#activeInkCanvas`) et invalidez `staticInkCache` uniquement lors d'une mutation.
- **Mémoire RAM** : tout canvas temporaire ou ressource PDF doit être libéré proprement lors du changement de page ou de cahier.

## 4. Ouvrir une Pull Request (contributeurs externes)

1. Poussez votre branche sur votre fork : `git push -u origin feat/ma-nouvelle-fonctionnalite`
2. Ouvrez une **Pull Request** vers `main` sur `inkfloworg/inkflow` en remplissant le modèle fourni.
3. Assurez-vous que le workflow **GitHub Actions CI** (`npm run build:app`, `npm run build:styles`, `npm test`, `npm run test:dist`, `npm run verify:webview2`, moteur Rust/WASM et vérification Rust/Tauri si `src-tauri/` est touché) passe au vert.
