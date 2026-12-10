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
- Code modifiable à la main dans l'onglet « Code », puis « Recompiler ».
- **Réglages de la pièce** : les paramètres du modèle (menus, curseurs, cases) se règlent dans l'appli, sans OpenSCAD.
- **Annuler / Rétablir** (Ctrl+Z / Ctrl+Maj+Z) : retour à n'importe quelle version précédente de la pièce.
- **Cotes en cm** affichées sur la pièce, vues Dessus / Face / Côté / Plateau.
- **📱 Téléphone** : QR code à scanner avec l'iPhone (même Wi-Fi) pour envoyer photos, PDF ou .stl directement dans l'appli.
  Windows demande une fois l'autorisation réseau : cliquer « Autoriser ».
- **Budget** : coût estimé en € par mois, avec plafond (Réglages) au-delà duquel l'appli demande confirmation.
- Erreurs expliquées simplement ; réessai automatique quand l'API est saturée.
- Glisser-déposer de photos, PDF ou .stl sur la fenêtre.

## Publier une mise à jour (les applis installées se mettent à jour seules)

1. `npm run set-version 0.5.0` (change la version dans les 3 fichiers).
2. Commit + Push.
3. GitHub → **Actions** → « Publier une version » → **Run workflow** (tu peux écrire les nouveautés : elles s'affichent dans la fenêtre de mise à jour).
4. ~15 min plus tard, la release `v0.5.0` est publiée avec `latest.json`. Au prochain démarrage (ou dans les 6 h), l'appli propose « Mettre à jour maintenant », télécharge, installe et redémarre.

Prérequis (une seule fois) :
- Le dépôt doit être **public** (sinon l'appli ne peut pas lire `latest.json`).
- Secrets GitHub (Settings → Secrets and variables → Actions) :
  - `TAURI_SIGNING_PRIVATE_KEY` = contenu du fichier `.updater-key/print3d.key`
  - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` = contenu de `.updater-key/mot-de-passe.txt`
- Garde une copie de la clé en lieu sûr (gestionnaire de mots de passe) : **sans elle, plus aucune mise à jour possible** pour les applis déjà installées.
- La première version avec la mise à jour automatique (0.4.0) doit être installée à la main ; les suivantes arrivent toutes seules.

## Obtenir les installateurs (.dmg / .msi) — le plus simple

1. Crée un dépôt GitHub (privé, ça marche) et pousse ce dossier.
2. Onglet **Actions** → « Publier une version » → **Run workflow**.
3. ~15 min plus tard : les installateurs sont dans **Releases** (.dmg universel Intel + Apple Silicon, .msi et .exe pour Windows).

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
