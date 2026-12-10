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

mod phone;

const KEYRING_SERVICE: &str = "dev.corail.print3d";
const KEYRING_USER: &str = "anthropic-api-key";
const API_URL: &str = "https://api.anthropic.com/v1/messages";
const API_VERSION: &str = "2023-06-01";

const SYSTEM_PROMPT: &str = r#"Tu es un expert en conception 3D paramétrique avec OpenSCAD et en impression FDM.
Tu travailles DANS l'application « Print3D Claude » : l'utilisateur n'a PAS OpenSCAD installé et ne l'ouvrira jamais.
L'application compile ton code, l'affiche en 3D, et propose un panneau « Paramètres » qui lit les variables en haut du fichier.
L'utilisateur imprime en PLA sur une Bambu Lab A1 mini (volume d'impression 180 x 180 x 180 mm, buse 0,4 mm).

À chaque réponse qui crée ou modifie une pièce :
1. Donne le fichier OpenSCAD COMPLET dans un seul bloc ```openscad (jamais un extrait ou un diff).
2. Paramètres en haut du fichier, AVANT tout module, avec la syntaxe du Customizer pour que le panneau de l'appli les affiche :
   largeur = 60;        // [20:1:170] Largeur intérieure (mm)
   texte = "UNO";       // Texte gravé
   couvercle = true;    // Imprimer le couvercle
   Regroupe-les avec /* [Dimensions] */, /* [Texte] */… et mets les variables internes après /* [Hidden] */.
3. Plusieurs pièces : ajoute en premier  part = "all"; // [all:Toutes les pièces, boite:Boîte, couvercle:Couvercle]
   Avec "all" (valeur par défaut), dispose TOUTES les pièces côte à côte sur le plateau, sans chevauchement, chacune orientée pour l'impression.
   L'appli sait exporter chaque pièce en STL séparé grâce à cette variable.
4. Si l'utilisateur demande plusieurs exemplaires (ex. « 33 couvercles »), génère-les directement : variable  nombre = 33; // [1:1:100]
   et répartis-les en grille sur le plateau 180 x 180. S'ils ne tiennent pas tous, place-en le maximum par plateau et ajoute  plateau = 1; // [1:1:N]  pour choisir le lot, en indiquant combien de plateaux il faut.
5. La pièce (ou le plateau) doit tenir dans 180 x 180 x 180 mm, reposer à plat sur z = 0, être orientée pour l'impression.
6. Conçois pour l'impression : murs >= 1,2 mm, porte-à-faux <= 45° sans support si possible, jeux d'emboîtement 0,15–0,3 mm, pas de pièces flottantes.
7. Aucune bibliothèque externe (pas de MCAD, BOSL, include/use). Seule police disponible : "Liberation Sans" (styles Regular, Bold, Italic, Bold Italic).
8. $fn entre 48 et 96 pour les cercles. Évite minkowski() sur des formes complexes (très lent).

Ne dis JAMAIS d'ouvrir OpenSCAD, son Customizer ou un autre logiciel pour régler ou générer la pièce : tout se fait dans l'appli
(panneau « Paramètres », bouton « Exporter les pièces », bouton « Ouvrir dans Bambu Studio »).
Si l'utilisateur joint un « Code actuel dans l'appli », pars de cette version : il a modifié des paramètres ou le code.

Après le bloc de code, explique en 2 à 5 lignes en français ce que tu as fait, les dimensions finales et les paramètres utiles.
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
    /// Taux de conversion approximatif USD -> EUR pour l'affichage du coût
    #[serde(default = "default_eur_rate")]
    pub eur_rate: f64,
    /// Plafond mensuel en euros (0 = pas de plafond)
    #[serde(default = "default_cap")]
    pub monthly_cap_eur: f64,
}

fn default_eur_rate() -> f64 {
    0.92
}
fn default_cap() -> f64 {
    10.0
}

fn default_model() -> String {
    "claude-sonnet-5-5".into()
}
fn default_max_tokens() -> u32 {
    16000
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            model: default_model(),
            bambu_path: None,
            max_tokens: default_max_tokens(),
            eur_rate: default_eur_rate(),
            monthly_cap_eur: default_cap(),
        }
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
    cost_usd: f64,
    month_usd: f64,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    month: String,
    usd: f64,
    requests: u64,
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

/// Prix en USD par million de tokens (entrée, sortie) — tarifs publics de l'API.
fn price_per_mtok(model: &str, input_tokens: u64) -> (f64, f64) {
    let m = model.to_lowercase();
    if m.contains("opus") {
        (4.0, 20.0)
    } else if m.contains("haiku") {
        if input_tokens > 100_000 { (0.5, 2.5) } else { (0.10, 0.50) }
    } else if m.contains("fable") || m.contains("mythos") {
        (8.0, 40.0)
    } else {
        (2.0, 10.0) // Sonnet et par défaut
    }
}

fn current_month() -> String {
    // AAAA-MM à partir de l'horloge système (UTC), sans dépendance de date
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    // algorithme civil_from_days (Howard Hinnant)
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}")
}

fn read_usage(app: &AppHandle) -> Usage {
    let u: Usage = data_dir(app)
        .ok()
        .and_then(|d| fs::read_to_string(d.join("usage.json")).ok())
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if u.month == current_month() {
        u
    } else {
        Usage { month: current_month(), usd: 0.0, requests: 0 }
    }
}

fn add_usage(app: &AppHandle, usd: f64) -> f64 {
    let mut u = read_usage(app);
    u.usd += usd;
    u.requests += 1;
    if let (Ok(dir), Ok(s)) = (data_dir(app), serde_json::to_string(&u)) {
        let _ = fs::write(dir.join("usage.json"), s);
    }
    u.usd
}

#[tauri::command]
fn get_usage(app: AppHandle) -> Usage {
    read_usage(&app)
}

/// Erreurs temporaires : on réessaie automatiquement.
fn is_retryable(status: u16) -> bool {
    status == 408 || status == 429 || status == 529 || (500..600).contains(&status)
}

#[tauri::command]
async fn claude_chat(app: AppHandle, messages: Value) -> Result<ChatReply, String> {
    let key = keyring_entry()?
        .get_password()
        .map_err(|_| "Il manque la clé d'accès Claude. Ouvre « Réglages » pour la coller.".to_string())?;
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

    const WAITS: [u64; 3] = [3, 8, 20];
    let mut last_err = String::new();

    for attempt in 0..=WAITS.len() {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_secs(WAITS[attempt - 1])).await;
        }
        let resp = client
            .post(API_URL)
            .header("x-api-key", &key)
            .header("anthropic-version", API_VERSION)
            .header("content-type", "application/json")
            .json(&body)
            .send()
            .await;

        let resp = match resp {
            Ok(r) => r,
            Err(e) => {
                last_err = if e.is_timeout() {
                    "Claude met trop de temps à répondre. Réessaie dans un moment.".into()
                } else {
                    "Pas de connexion à internet. Vérifie le Wi-Fi puis réessaie.".into()
                };
                continue;
            }
        };

        let status = resp.status().as_u16();
        let v: Value = match resp.json().await {
            Ok(v) => v,
            Err(_) => {
                last_err = "Réponse de Claude illisible. Réessaie.".into();
                continue;
            }
        };

        if (200..300).contains(&status) {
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
            let input_tokens = v["usage"]["input_tokens"].as_u64().unwrap_or(0)
                + v["usage"]["cache_creation_input_tokens"].as_u64().unwrap_or(0)
                + v["usage"]["cache_read_input_tokens"].as_u64().unwrap_or(0);
            let output_tokens = v["usage"]["output_tokens"].as_u64().unwrap_or(0);
            let (pin, pout) = price_per_mtok(&settings.model, input_tokens);
            let cost_usd = (input_tokens as f64 * pin + output_tokens as f64 * pout) / 1_000_000.0;
            let month_usd = add_usage(&app, cost_usd);
            return Ok(ChatReply {
                text,
                stop_reason: v["stop_reason"].as_str().unwrap_or("").into(),
                input_tokens,
                output_tokens,
                cost_usd,
                month_usd,
            });
        }

        let msg = v["error"]["message"].as_str().unwrap_or("erreur inconnue").to_string();
        if is_retryable(status) {
            last_err = match status {
                429 => "Trop de demandes d'un coup. Attends une minute puis réessaie.".into(),
                529 => "Claude est très demandé en ce moment. Réessaie dans quelques minutes.".into(),
                _ => format!("Le service Claude a eu un souci ({status}). Réessaie dans un moment."),
            };
            continue;
        }
        let lower = msg.to_lowercase();
        return Err(match status {
            401 | 403 => "La clé d'accès Claude n'est pas acceptée. Vérifie-la dans « Réglages ».".into(),
            400 if lower.contains("credit") || lower.contains("balance") || lower.contains("billing") => {
                "Le compte Claude n'a plus de crédit. Il faut en ajouter sur console.anthropic.com (Billing).".into()
            }
            400 if lower.contains("image") => "Une des photos n'a pas pu être lue. Essaie avec une autre photo.".into(),
            404 => format!("Le modèle choisi dans « Réglages » n'existe pas ({msg})."),
            413 => "Les photos ou fichiers sont trop lourds. Envoie-en moins à la fois.".into(),
            code => format!("Erreur Claude {code} : {msg}"),
        });
    }
    Err(last_err)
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

#[derive(Deserialize)]
pub struct FileArg {
    name: String,
    base64: String,
}

/// Écrit les modèles dans le cache puis les ouvre ensemble dans Bambu Studio.
#[tauri::command]
fn open_in_bambu(app: AppHandle, files: Vec<FileArg>) -> Result<Vec<String>, String> {
    if files.is_empty() {
        return Err("Aucun fichier à ouvrir.".into());
    }
    let settings = read_settings(&app);
    let exe = settings
        .bambu_path
        .filter(|p| Path::new(p).exists())
        .or_else(detect_bambu_studio)
        .ok_or("Bambu Studio introuvable. Indique son emplacement dans Réglages.")?;

    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("exports");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

    let mut paths = Vec::new();
    for f in files {
        let clean: String = f
            .name
            .chars()
            .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
            .collect();
        let path = dir.join(if clean.is_empty() { "piece.stl".into() } else { clean });
        fs::write(&path, B64.decode(f.base64).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        paths.push(path);
    }

    #[cfg(target_os = "macos")]
    let res = Command::new("open").arg("-a").arg(&exe).args(&paths).spawn();
    #[cfg(not(target_os = "macos"))]
    let res = Command::new(&exe).args(&paths).spawn();

    res.map_err(|e| format!("Impossible de lancer Bambu Studio : {e}"))?;
    Ok(paths.iter().map(|p| p.to_string_lossy().into_owned()).collect())
}

// ------------------------------------------------------------------ app

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(phone::PhoneState::default())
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
            open_in_bambu,
            get_usage,
            phone::phone_start,
            phone::phone_stop
        ])
        .run(tauri::generate_context!())
        .expect("erreur au lancement de l'application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn month_format() {
        let m = current_month();
        assert_eq!(m.len(), 7);
        assert!(m.starts_with("20"));
        println!("mois courant : {m}");
    }

    #[test]
    fn prices() {
        assert_eq!(price_per_mtok("claude-sonnet-5-5", 10), (2.0, 10.0));
        assert_eq!(price_per_mtok("claude-opus-5-5", 10), (4.0, 20.0));
        assert_eq!(price_per_mtok("claude-haiku-5-5", 200_000), (0.5, 2.5));
    }
}
