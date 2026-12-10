//! Envoi de photos et fichiers depuis un téléphone sur le même Wi-Fi.
//! L'appli démarre un petit serveur web local protégé par un jeton aléatoire ;
//! le téléphone scanne un QR code, ouvre une page d'envoi, et chaque fichier
//! reçu est transmis à l'interface par l'événement « phone-file ».

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::Serialize;
use std::io::Read;
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, State};

const MAX_UPLOAD: usize = 30 * 1024 * 1024;
const PAGE: &str = include_str!("phone_page.html");

#[derive(Default)]
pub struct PhoneState(Mutex<Option<Running>>);

struct Running {
    server: Arc<tiny_http::Server>,
    url: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PhoneInfo {
    url: String,
    qr_svg: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct PhoneFile {
    name: String,
    media_type: String,
    data: String,
}

fn random_token() -> Result<String, String> {
    let mut buf = [0u8; 18];
    getrandom::fill(&mut buf).map_err(|e| e.to_string())?;
    const ALPHA: &[u8] = b"abcdefghijkmnopqrstuvwxyz23456789";
    Ok(buf.iter().map(|b| ALPHA[*b as usize % ALPHA.len()] as char).collect())
}

fn qr_svg(url: &str) -> Result<String, String> {
    let code = qrcode::QrCode::new(url.as_bytes()).map_err(|e| e.to_string())?;
    Ok(code
        .render::<qrcode::render::svg::Color>()
        .min_dimensions(240, 240)
        .quiet_zone(true)
        .dark_color(qrcode::render::svg::Color("#111111"))
        .light_color(qrcode::render::svg::Color("#ffffff"))
        .build())
}

fn header(req: &tiny_http::Request, name: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn respond(req: tiny_http::Request, code: u16, ctype: &str, body: String) {
    let h = tiny_http::Header::from_bytes(&b"Content-Type"[..], ctype.as_bytes()).unwrap();
    let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(code).with_header(h));
}

fn handle(app: &AppHandle, mut req: tiny_http::Request, token: &str) {
    let base = format!("/p/{token}");
    let path = req.url().split('?').next().unwrap_or("").to_string();

    if *req.method() == tiny_http::Method::Get && (path == base || path == format!("{base}/")) {
        respond(req, 200, "text/html; charset=utf-8", PAGE.replace("__UPLOAD_URL__", &format!("{base}/upload")));
        return;
    }

    if *req.method() == tiny_http::Method::Post && path == format!("{base}/upload") {
        let name = header(&req, "X-File-Name").map(|n| percent_decode(&n)).unwrap_or_else(|| "fichier".into());
        let media_type = header(&req, "Content-Type").unwrap_or_else(|| "application/octet-stream".into());
        if req.body_length().unwrap_or(0) > MAX_UPLOAD {
            respond(req, 413, "application/json", r#"{"error":"Fichier trop gros (30 Mo max)"}"#.into());
            return;
        }
        let mut body = Vec::new();
        if req.as_reader().take(MAX_UPLOAD as u64 + 1).read_to_end(&mut body).is_err() || body.len() > MAX_UPLOAD {
            respond(req, 413, "application/json", r#"{"error":"Fichier trop gros (30 Mo max)"}"#.into());
            return;
        }
        let _ = app.emit("phone-file", PhoneFile { name, media_type, data: B64.encode(&body) });
        respond(req, 200, "application/json", r#"{"ok":true}"#.into());
        return;
    }

    respond(req, 404, "text/plain; charset=utf-8", "Lien expiré : rescanne le QR code dans l'appli.".into());
}

#[tauri::command]
pub fn phone_start(app: AppHandle, state: State<'_, PhoneState>) -> Result<PhoneInfo, String> {
    let mut guard = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(r) = guard.as_ref() {
        return Ok(PhoneInfo { url: r.url.clone(), qr_svg: qr_svg(&r.url)? });
    }

    let ip = local_ip_address::local_ip()
        .map_err(|_| "Ordinateur non connecté au réseau. Vérifie le Wi-Fi.".to_string())?;
    let server = Arc::new(tiny_http::Server::http("0.0.0.0:0").map_err(|e| e.to_string())?);
    let port = server.server_addr().to_ip().map(|a| a.port()).ok_or("Port indisponible")?;
    let token = random_token()?;
    let url = format!("http://{ip}:{port}/p/{token}");

    let srv = server.clone();
    let app2 = app.clone();
    std::thread::spawn(move || {
        for req in srv.incoming_requests() {
            handle(&app2, req, &token);
        }
    });

    *guard = Some(Running { server, url: url.clone() });
    Ok(PhoneInfo { qr_svg: qr_svg(&url)?, url })
}

#[tauri::command]
pub fn phone_stop(state: State<'_, PhoneState>) -> Result<(), String> {
    if let Some(r) = state.0.lock().map_err(|e| e.to_string())?.take() {
        r.server.unblock();
    }
    Ok(())
}
