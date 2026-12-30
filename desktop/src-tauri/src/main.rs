#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod menu;
mod navigation;
mod sidecar;

use std::{error::Error, fs, path::Path};

use navigation::Target;
use sidecar::Sidecar;
use tauri::{
    ipc::{InvokeBody, Request},
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

/// The origin the page is served from, which is also the only one the server's CORS allows.
const APP_ORIGIN: &str = if cfg!(dev) {
    "http://localhost:5173"
} else if cfg!(windows) {
    "http://tauri.localhost"
} else {
    "tauri://localhost"
};

fn main() {
    tauri::Builder::default()
        // Must come first: a second launch focuses the running window instead of opening the database twice.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .invoke_handler(tauri::generate_handler![save_file])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            menu::install(app.handle())?;
            let handle = app.handle().clone();
            // Off the main thread: the server may migrate a large database, and dialogs need the event loop.
            std::thread::spawn(move || {
                if let Err(e) = open(&handle) {
                    handle
                        .dialog()
                        .message(e.to_string())
                        .title("Velocity couldn't start")
                        .kind(MessageDialogKind::Error)
                        .blocking_show();
                    handle.exit(1);
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("the Tauri configuration is valid")
        .run(|app, event| {
            if let RunEvent::Exit = event {
                if let Some(sidecar) = app.try_state::<Sidecar>() {
                    sidecar.stop();
                }
            }
        });
}

/// Starts the server, then opens the window on it.
fn open(app: &AppHandle) -> Result<(), Box<dyn Error>> {
    let token = random_token()?;
    let sidecar = Sidecar::start(sidecar_config(app, &token)?)?;
    let api_base = format!("http://127.0.0.1:{}/{token}", sidecar.port);
    app.manage(sidecar);

    let config = serde_json::json!({ "apiBase": api_base });
    let (nav, popup) = (app.clone(), app.clone());
    WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("Velocity")
        .inner_size(1280.0, 820.0)
        .min_inner_size(420.0, 400.0)
        .initialization_script(format!("window.__VELOCITY_DESKTOP__ = {config}"))
        // Tauri's own file-drop handling swallows the HTML drag and drop used by tiles, folders and the Bookshelf.
        .disable_drag_drop_handler()
        .on_navigation(move |url| route(&nav, url))
        .on_new_window(move |url, _| {
            route(&popup, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

/// True when the page may load `url` itself. Web and mail links go to the user's own programs.
fn route(app: &AppHandle, url: &Url) -> bool {
    match navigation::target(url, APP_ORIGIN) {
        Target::App => true,
        Target::External => {
            if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
                eprintln!("[links] couldn't open {url}: {e}");
            }
            false
        }
        Target::Blocked => false,
    }
}

fn sidecar_config(app: &AppHandle, token: &str) -> Result<sidecar::Config, Box<dyn Error>> {
    let paths = app.path();
    let data_dir = paths.app_data_dir()?;
    let log_dir = paths.app_log_dir()?;
    fs::create_dir_all(&data_dir)?;
    fs::create_dir_all(&log_dir)?;

    // Not `tauri::process::current_binary`: inside an AppImage that is the .AppImage file itself.
    let exe = std::env::current_exe()?;
    let program = exe.with_file_name(if cfg!(windows) { "velocity-server.exe" } else { "velocity-server" });

    let text = |p: &Path| p.to_string_lossy().into_owned();
    #[allow(unused_mut)]
    let mut env = vec![
        ("NODE_ENV".into(), "production".into()),
        ("VELOCITY_TOKEN".into(), token.into()),
        ("CLIENT_URL".into(), APP_ORIGIN.into()),
        ("DB_PATH".into(), text(&data_dir.join("velocity.db"))),
        ("ASSETS_DIR".into(), text(&data_dir.join("assets"))),
        ("BOOKS_DIR".into(), text(&data_dir.join("books"))),
        // Never ~/velocity_docs: a self-hosted server on this computer exports there, and the exporter
        // deletes the files of notes it doesn't know.
        ("DOCS_DIR".into(), text(&paths.home_dir()?.join("velocity_docs_desktop"))),
    ];
    // Apps opened from Finder get a bare PATH, which hides MacTeX and Homebrew from the LaTeX plugin.
    #[cfg(target_os = "macos")]
    env.push((
        "PATH".into(),
        format!(
            "{}:/Library/TeX/texbin:/opt/homebrew/bin:/usr/local/bin",
            std::env::var("PATH").unwrap_or_else(|_| "/usr/bin:/bin".into())
        ),
    ));

    Ok(sidecar::Config { program, data_dir, log_file: log_dir.join("server.log"), env })
}

fn random_token() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| format!("No random numbers from the system: {e}"))?;
    Ok(bytes.iter().map(|b| format!("{b:02x}")).collect())
}

/// Asks where to save the request's bytes and writes them. False when the user cancels.
#[tauri::command]
async fn save_file(app: AppHandle, request: Request<'_>) -> Result<bool, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("Expected the file's bytes".into());
    };
    let name = request.headers().get("x-file-name").and_then(|v| v.to_str().ok()).unwrap_or("Untitled");
    let name = percent_encoding::percent_decode_str(name).decode_utf8_lossy();
    let Some(file) = app.dialog().file().set_file_name(name).blocking_save_file() else {
        return Ok(false);
    };
    let path = file.into_path().map_err(|e| e.to_string())?;
    fs::write(&path, bytes).map_err(|e| format!("Couldn't write {}: {e}", path.display()))?;
    Ok(true)
}
