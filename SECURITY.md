# Politique de Sécurité — InkFlow

## Posture de sécurité du dépôt (`inkfloworg/inkflow`)

- **Dépôt public sous gouvernance `inkfloworg`** : l'accès d'écriture est réservé aux propriétaires et mainteneurs autorisés de l'organisation.
- **Protection de `main`** : les *force pushes* et la suppression de la branche `main` sont bloqués par ruleset ; les commits et pushes directs des mainteneurs sont vérifiés par l'intégration continue (**GitHub Actions CI**).
- **Contrôles automatisés** :
  - **Dependabot Alerts & Security Updates** activés pour les dépendances Node.js (`npm`), Rust (`Cargo`) et GitHub Actions.
  - **Secret Scanning & Push Protection** activés pour bloquer la publication accidentelle de jetons ou secrets.
  - **CodeQL Code Scanning** activé sur le dépôt.
- **Exécution 100 % locale** : InkFlow traite tous les cahiers, traits vectoriels et fichiers PDF **100 % en local et hors-ligne** (via IndexedDB, `pdfjs-dist` local et `pdf-lib`). Aucune note ni aucun document PDF n'est envoyé vers un serveur externe, hormis l'intégration Google Drive facultative (déclenchée explicitement par l'utilisateur) et la lecture publique des bons signés en ECDSA P-256 (`credits/bons.json`).

## Signaler une vulnérabilité

Si vous identifiez une vulnérabilité (dans l'application Web, la configuration CSP/capabilities Tauri v2, un script ou les dépendances), **n'ouvrez pas d'issue publique** : utilisez le canal **GitHub Private Vulnerability Reporting** (`Security → Advisories → Report a vulnerability` sur `https://github.com/inkfloworg/inkflow/security/advisories/new`).
