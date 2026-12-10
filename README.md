# Print3D Claude

Appli Windows + Mac : tu décris une pièce (texte et/ou photo), Claude écrit le modèle OpenSCAD,
l'appli le compile et l'affiche en 3D sur le plateau de l'A1 mini, puis tu l'exportes en STL
ou tu l'ouvres directement dans Bambu Studio pour lancer l'impression.

## Fonctionnement

| Étape | Où | Détail |
|---|---|---|
| Génération | API Claude (ta clé) | Claude renvoie un fichier `.scad` paramétrique complet |
| Compilation | Dans l'appli (OpenSCAD WebAssembly, backend Manifold) | Aucun logiciel à installer. Police dispo : Liberation Sans |
| Correction | Automatique | Si le code ne compile pas, l'erreur est renvoyée à Claude (2 essais max) |
| Aperçu | three.js | Plateau 180 × 180, volume en rouge si la pièce dépasse |
| Impression | Bambu Studio | « Exporter STL » ou « Ouvrir dans Bambu Studio » → trancher → Imprimer (cloud ou LAN) |

- Clé API stockée dans le **trousseau du système** (Keychain macOS / Gestionnaire d'identifiants Windows), jamais en clair, jamais exposée à l'interface web.
- Projets (conversation + code) sauvegardés localement : on peut rouvrir une pièce et demander une modification.
- Code modifiable à la main dans l'onglet « Code OpenSCAD », puis « Recompiler ».

## Obtenir les installateurs (.dmg / .msi) — le plus simple

1. Crée un dépôt GitHub (privé, ça marche) et pousse ce dossier.
2. Onglet **Actions** → « Build Windows + Mac » → **Run workflow**.
3. ~15 min plus tard : télécharge les artifacts `print3d-macos-latest` (.dmg universel Intel + Apple Silicon) et `print3d-windows-latest` (.msi + .exe).

Pour une release : `git tag v0.1.0 && git push --tags` → brouillon de release avec les installateurs.

## Compiler soi-même

Prérequis : Node 20+, Rust stable (https://rustup.rs). Windows : « Desktop development with C++ » (Visual Studio Build Tools).

```bash
npm install
npm run tauri dev     # lancement en développement
npm run tauri build   # installateur dans src-tauri/target/release/bundle/
```

## Premier lancement

- **Mac** : l'appli n'est pas signée → clic droit sur l'appli → Ouvrir (une fois). Ou : `xattr -dr com.apple.quarantine "/Applications/Print3D Claude.app"`.
- **Windows** : SmartScreen → « Informations complémentaires » → « Exécuter quand même ».
- Réglages → colle ta clé API (console.anthropic.com → API Keys), choisis le modèle, vérifie le chemin de Bambu Studio (détecté automatiquement).

## Coût

Facturé sur ta clé API selon le modèle choisi. Le compteur en bas à gauche affiche les tokens de la session.
Sonnet suffit pour la plupart des boîtes et supports ; Opus pour les pièces complexes.

## Structure

```
src/                      interface React
  App.tsx                 chat, projets, actions
  components/Viewer.tsx   aperçu 3D (three.js)
  lib/openscad.worker.ts  compilation OpenSCAD WASM
public/fonts/             Liberation Sans (SIL OFL 1.1)
src-tauri/src/lib.rs      backend : API Claude, trousseau, projets, Bambu Studio
.github/workflows/        build Windows + Mac
```

Licences : OpenSCAD (GPL-2.0, via openscad-wasm-prebuilt), polices Liberation (SIL OFL 1.1).
