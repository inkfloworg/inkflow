# InkFlow (ex-Plume Studio Pro) — Contexte Technique & Directives

## Projet & Dépôt
- **Nom** : InkFlow — dépôt GitHub : `https://github.com/inkfloworg/inkflow.git` (organisation `inkfloworg`).
- Application de prise de notes manuscrites 100 % locale et hors-ligne (HTML/CSS/JS Vanilla : `index.html`, `styles.css`, `app.js`, IndexedDB, `vendor/pdf.min.js`, `vendor/pdf.worker.min.js`, `vendor/pdf-lib.min.js`), compilable en `.exe` Windows natif via Tauri v2 (`src-tauri/`).
- Reverse Engineer Anything (REA) est intégré : skill dans `.agents/skills/reverse-engineer-anything/`, serveur MCP dans `mcp.json`, et lanceur CLI via `scripts/rea-cli.js` (`npm run rea`).

## Fonctionnalités & Exigences UI déjà implémentées (ne pas régresser)
- **Interface épurée** : pas de radar, pas de bouton "Web PC", pas de bouton "Page infinie" en haut à gauche, pas d'affichage du nom du cahier/page en plein écran ; options d'outils (stylo, gomme, surligneur, formes, lasso, texte) masquées par défaut derrière le bouton `#btnToggleToolOptions` ; tiroir latéral ne décalant jamais la barre d'outils.
- **Page infinie** avec Pinch-to-Zoom (tactile 2 doigts + `Ctrl+Molette`), Pan libre, fonds personnalisables (quadrillé, Seyès, pointillé, ligné, ingénieur, sombre, blueprint).
- **Stylet Windows Ink** (`PointerEvent` + `getCoalescedEvents`) :
  - Bouton Gomme (`buttons & 32` / `button === 5`) : gomme temporaire au maintien, retour auto au stylo au relâchement.
  - 2e bouton stylet (`buttons & (2|8|16)` / `button === 2|3|4`) : lasso temporaire au maintien, retour auto au stylo au relâchement.
  - Roue de couleurs radiale (`#radialColorWheel`) : maintien immobile ~340 ms avec le bouton lasso.
  - Formes géométriques auto (`Hold-to-Shape`, activable via `#autoShapeToggle`) : maintien immobile ~460 ms en fin de tracé (cercle/ellipse, flèche, ligne, rectangle, triangle).
- **Cartes de texte clavier** (`.world-text-card`), éditeur LaTeX avec aperçu direct, reconnaissance manuscrite (texte & équations).
- **PDF 100 % hors-ligne** : import via `pdfjs-dist` (worker local), rendu HiDPI verrouillé sur `#pdfBgCanvas` avec Lazy Loading `{k-1, k, k+1}` en RAM, binaire PDF stocké séparément dans IndexedDB, import sans plafond de pages, erreurs de fichiers vides ou corrompus affichées via `#pdfImportErrorBanner`, export vectoriel annoté via `pdf-lib`.

## Architecture Performance & rendu adaptatif (règles critiques)
- L'application adapte automatiquement son rendu à la fréquence d'affichage de l'écran.
- **Triple canvas** :
  - `#pdfBgCanvas` (fond + PDF verrouillé),
  - `#inkCanvas` (statique + cache bitmap `staticInkCache` avec marge 420 px → Pan en 1 seul `ctx.drawImage` à ~0.15 ms/frame),
  - `#activeInkCanvas` (trait actif rendu en O(1) incrémental via `renderIncrementalStrokeTail` / `_renderedUpToIndex` à ~0.008 ms/move même sur 500 points).
- Toujours appeler `invalidateStaticInkCache()` sur toute mutation du calque statique (Undo/Redo, Gomme, Lasso, Effacer page, changement de page/cahier).
- Préserver `cloneStrokeFast()` dans `clonePageContent()` pour garder le cache `WeakMap` (`strokePathCache`) intact à travers l'historique Undo/Redo.
- Sauvegarde IndexedDB différée (`SAVE_DEBOUNCE_DELAY_MS = 500 ms`), annulée pendant l'écriture et purgée (`flushPendingPageSaves()`) avant tout changement de page/cahier.
- Nettoyage RAM strict : `releaseCanvasMemory`, `destroyPdfDocumentResources`, `cleanupAppResources`.
- Détente paresseuse : au démarrage, seul `initDetenteStartup()` s'exécute (achats de la boutique appliqués, solde dans « Nouveau cahier », bouton latéral, départ différé des bons du banquier). L'écran est dans `<template id="detentePageTemplate">` et se construit à la première ouverture (`initDetentePage()` : écouteurs, roulette, jeux). Aucun timer, intervalle ni `requestAnimationFrame` Détente avant cette ouverture ; ne pas y remettre de travail de démarrage.

## Bons du banquier (Détente)
- Envoyer des jetons : `node scripts/bons-banquier.js emettre <montant> (--pour <nom|code client> | --tous) [--pret | --retrait] [--message "…"]` (`--retrait` enlève des jetons) ; corriger un envoi : `annuler <id>`. Publié directement sur `main` via `gh api`. Détails et sécurité : `docs/BONS-BANQUIER.md`.
- Le carnet de clients (`Documents\InkFlow-banquier\clients.json`) reste hors dépôt, comme la clé.
- La clé privée reste hors dépôt (`Documents\InkFlow-banquier\cle-privee-bons.pem`) : ne jamais la lire dans une réponse, la copier ou la commiter.

## Vérifications obligatoires après chaque modification
- `npm run build:app` (si `src/` a été modifié : régénère `app.js` à commiter avec les sources)
- `npm test` (tests unitaires (39/39) + benchmarks de fluidité + Google Drive / hors connexion)
- `npm run build:dist` puis `npm run test:dist` (validation du bundle minifié pour Tauri v2)
- `npm run verify:webview2` (4/4 vérifications PDF.js local, stylet, Tauri v2 IPC)
- `npm run tauri:build` (génération du `.exe` natif Windows sous Windows ou cross-compilation avec SDK xwin configuré)
- Zéro dépendance CDN externe ; utiliser `() => ...` dans `.replace()` lors du bundling HTML autonome.

## Synchronisation GitHub obligatoire (à chaque tâche)
- À la fin de **chaque tâche**, vérifier impérativement l'état du dépôt Git et du remote GitHub (`git fetch origin`, `git status -sb`, comparaison `HEAD` vs `origin/main`).
- `main` est protégée contre les force pushes et la suppression : les commits et pushes directs des mainteneurs et agents autorisés y restent permis. Ne jamais réécrire l'historique ni exécuter `git push --force`.
- Commiter toutes les modifications de la tâche avec un message clair et effectuer `git push origin main` (ne jamais laisser de modifications ou de commits non poussés à la fin d'une tâche).
- Confirmer dans le compte-rendu final que le dépôt GitHub est synchronisé (branche, hash du dernier commit, `working tree clean`).
- Note Windows : si `git` n'est pas dans le `PATH` du terminal, utiliser `"C:\Program Files\Git\cmd\git.exe"`.
