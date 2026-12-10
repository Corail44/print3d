//! Print3D Claude — backend Tauri.
//! - clé API Claude dans le trousseau du système (Keychain / Gestionnaire d'identifiants)
//! - appels à l'API Messages d'Anthropic (la clé ne passe jamais par l'interface web)
//! - projets et réglages en JSON dans le dossier de données de l'appli
//! - export de fichiers et ouverture dans Bambu Studio

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const KEYRING_SERVICE: &str = "dev.corail.print3d";
const KEYRING_USER: &str = "anthropic-api-key";
const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2023-06-01";

const SYSTEM_PROMPT: &str = r#"Tu es un expert en conception 3D paramétrique avec OpenSCAD et en impression FDM.
L'utilisateur imprime en PLA sur une Bambu Lab A1 mini (volume d'impression 180 x 180 x 180 mm, buse 0,4 mm).

À chaque réponse qui crée ou modifie une pièce :
1. Donne le fichier OpenSCAD COMPLET dans un seul bloc ```openscad (jamais un extrait ou un diff).
2. Mets tous les paramètres modifiables en haut du fichier avec un commentaire en français (unités : mm).
3. La pièce doit tenir dans 180 x 180 x 180 mm, reposer à plat sur z = 0, et être orientée pour l'impression.
4. Conçois pour l'impression : murs >= 1,2 mm, porte-à-faux <= 45° sans support si possible, jeux d'emboîtement 0,15–0,3 mm, pas de pièces flottantes.
5. N'utilise aucune bibliothèque externe (pas de MCAD, BOSL, include/use). Seule police disponible : "Liberation Sans" (styles Regular, Bold, Italic, Bold Italic).
6. Utilise $fn entre 48 et 96 pour les cercles. Évite minkowski() sur des formes complexes (très lent).
7. Si plusieurs pièces sont nécessaires, ajoute une variable `part` en haut ("all" par défaut) et dispose les pièces côte à côte sans chevauchement.

Après le bloc de code, explique en 2 à 5 lignes en français ce que tu as fait et les dimensions finales.
Si la demande est ambiguë, choisis l'option la plus raisonnable, dis laquelle, et propose l'alternative en une ligne.
Si on te signale une erreur de compilation, corrige-la et renvoie le fichier complet."#;

// ------------------------------------------------------------------ types

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    #[serde(default = "default_model")]
    pub model: String,
    #[serde(default)]
    pub bambu_path: Option<String>,
    #[serde(default = "default_max_tokens")]
    pub max_tokens: u32,
}

fn default_model() -> String {
    "claude-sonnet-5-5".into()
}
fn default_max_tokens() -> u32 {
    16000
}

impl Default for Settings {
    fn default() -> Self {
        Settings { model: default_model(), bambu_path: None, max_tokens: default_max_tokens() }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    id: String,
    name: String,
    updated_at: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatReply {
    text: String,
    stop_reason: String,
    input_tokens: u64,
    output_tokens: u64,
}

// ------------------------------------------------------------------ helpers

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn projects_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = data_dir(app)?.join("projects");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

fn safe_id(id: &str) -> Result<&str, String> {
    if !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        Ok(id)
    } else {
        Err("Identifiant de projet invalide".into())
    }
}

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|e| e.to_string())
}

fn read_settings(app: &AppHandle) -> Settings {
    data_dir(app)
        .ok()
        .and_then(|d| fs::read_to_string(d.join("settings.json")).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

// ------------------------------------------------------------------ clé API

#[tauri::command]
fn api_key_status() -> bool {
    keyring_entry().and_then(|e| e.get_password().map_err(|e| e.to_string())).is_ok()
}

#[tauri::command]
fn set_api_key(key: String) -> Result<(), String> {
    let key = key.trim();
    if !key.starts_with("sk-ant-") {
        return Err("La clé doit commencer par « sk-ant- ».".into());
    }
    keyring_entry()?.set_password(key).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_api_key() -> Result<(), String> {
    match keyring_entry()?.delete_credential() {
        Ok(_) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

// ------------------------------------------------------------------ réglages

#[tauri::command]
fn get_settings(app: AppHandle) -> Settings {
    read_settings(&app)
}

#[tauri::command]
fn save_settings(app: AppHandle, settings: Settings) -> Result<(), String> {
    let s = serde_json::to_string_pretty(&settings).map_err(|e| e.to_string())?;
    fs::write(data_dir(&app)?.join("settings.json"), s).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ Claude

#[tauri::command]
async fn claude_chat(app: AppHandle, messages: Value) -> Result<ChatReply, String> {
    let key = keyring_entry()?
        .get_password()
        .map_err(|_| "Aucune clé API enregistrée. Ajoute-la dans Réglages.".to_string())?;
    let settings = read_settings(&app);

    let body = json!({
        "model": settings.model,
        "max_tokens": settings.max_tokens,
        "system": SYSTEM_PROMPT,
        "messages": messages,
    });

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(|e| e.to_string())?;

    let resp = client
        .post(API_URL)
        .header("x-api-key", key)
        .header("anthropic-version", API_VERSION)
        .header("content-type", "application/json")
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Connexion à l'API impossible : {e}"))?;

    let status = resp.status();
    let v: Value = resp.json().await.map_err(|e| format!("Réponse illisible : {e}"))?;

    if !status.is_success() {
        let msg = v["error"]["message"].as_str().unwrap_or("erreur inconnue");
        return Err(match status.as_u16() {
            401 => "Clé API refusée (401). Vérifie-la dans Réglages.".into(),
            404 => format!("Modèle introuvable (404) : {msg}"),
            429 => "Limite de requêtes atteinte (429). Réessaie dans un moment.".into(),
            529 => "API surchargée (529). Réessaie dans un moment.".into(),
            code => format!("Erreur API {code} : {msg}"),
        });
    }

    let text = v["content"]
        .as_array()
        .map(|blocks| {
            blocks
                .iter()
                .filter(|b| b["type"] == "text")
                .filter_map(|b| b["text"].as_str())
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default();

    Ok(ChatReply {
        text,
        stop_reason: v["stop_reason"].as_str().unwrap_or("").into(),
        input_tokens: v["usage"]["input_tokens"].as_u64().unwrap_or(0),
        output_tokens: v["usage"]["output_tokens"].as_u64().unwrap_or(0),
    })
}

// ------------------------------------------------------------------ projets

#[tauri::command]
fn list_projects(app: AppHandle) -> Result<Vec<ProjectSummary>, String> {
    let mut out = Vec::new();
    for entry in fs::read_dir(projects_dir(&app)?).map_err(|e| e.to_string())?.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        if let Ok(v) = fs::read_to_string(&path).and_then(|s| {
            serde_json::from_str::<Value>(&s).map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))
        }) {
            out.push(ProjectSummary {
                id: v["id"].as_str().unwrap_or_default().into(),
                name: v["name"].as_str().unwrap_or("Sans titre").into(),
                updated_at: v["updatedAt"].as_u64().unwrap_or(0),
            });
        }
    }
    out.sort_by(|a, b| b.updated_at.cmp(&a.updated_at));
    Ok(out)
}

#[tauri::command]
fn load_project(app: AppHandle, id: String) -> Result<Value, String> {
    let p = projects_dir(&app)?.join(format!("{}.json", safe_id(&id)?));
    let s = fs::read_to_string(p).map_err(|e| e.to_string())?;
    serde_json::from_str(&s).map_err(|e| e.to_string())
}

#[tauri::command]
fn save_project(app: AppHandle, project: Value) -> Result<(), String> {
    let id = project["id"].as_str().ok_or("Projet sans identifiant")?;
    let p = projects_dir(&app)?.join(format!("{}.json", safe_id(id)?));
    fs::write(p, serde_json::to_string(&project).map_err(|e| e.to_string())?).map_err(|e| e.to_string())
}

#[tauri::command]
fn delete_project(app: AppHandle, id: String) -> Result<(), String> {
    let p = projects_dir(&app)?.join(format!("{}.json", safe_id(&id)?));
    if p.exists() {
        fs::remove_file(p).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ------------------------------------------------------------------ fichiers

#[tauri::command]
fn write_file(path: String, base64: String) -> Result<(), String> {
    let bytes = B64.decode(base64).map_err(|e| e.to_string())?;
    fs::write(path, bytes).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------ Bambu Studio

fn bambu_candidates() -> Vec<PathBuf> {
    let mut v = Vec::new();
    #[cfg(target_os = "macos")]
    {
        v.push(PathBuf::from("/Applications/BambuStudio.app"));
        v.push(PathBuf::from("/Applications/Bambu Studio.app"));
        if let Ok(home) = std::env::var("HOME") {
            v.push(Path::new(&home).join("Applications/BambuStudio.app"));
        }
    }
    #[cfg(target_os = "windows")]
    {
        for var in ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"] {
            if let Ok(base) = std::env::var(var) {
                v.push(Path::new(&base).join("Bambu Studio").join("bambu-studio.exe"));
                v.push(Path::new(&base).join("Programs").join("Bambu Studio").join("bambu-studio.exe"));
            }
        }
    }
    #[cfg(target_os = "linux")]
    {
        v.push(PathBuf::from("/usr/bin/bambu-studio"));
    }
    v
}

#[tauri::command]
fn detect_bambu_studio() -> Option<String> {
    bambu_candidates().into_iter().find(|p| p.exists()).map(|p| p.to_string_lossy().into_owned())
}

/// Écrit le modèle dans le cache puis l'ouvre dans Bambu Studio.
#[tauri::command]
fn open_in_bambu(app: AppHandle, file_name: String, base64: String) -> Result<String, String> {
    let settings = read_settings(&app);
    let exe = settings
        .bambu_path
        .filter(|p| Path::new(p).exists())
        .or_else(detect_bambu_studio)
        .ok_or("Bambu Studio introuvable. Indique son emplacement dans Réglages.")?;

    let clean: String = file_name
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("exports");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let file = dir.join(if clean.is_empty() { "piece.stl".into() } else { clean });
    fs::write(&file, B64.decode(base64).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;

    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg("-a").arg(&exe).arg(&file).spawn();
    #[cfg(not(target_os = "macos"))]
    let res = Command::new(&exe).arg(&file).spawn();

    res.map_err(|e| format!("Impossible de lancer Bambu Studio : {e}"))?;
    Ok(file.to_string_lossy().into_owned())
}

// ------------------------------------------------------------------ app

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            api_key_status,
            set_api_key,
            delete_api_key,
            get_settings,
            save_settings,
            claude_chat,
            list_projects,
            load_project,
            save_project,
            delete_project,
            write_file,
            detect_bambu_studio,
            open_in_bambu
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de l'application");
}
