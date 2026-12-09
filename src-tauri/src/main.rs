#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod wallpaper;

use std::path::PathBuf;
use std::sync::Arc;

use api::{ApiClient, Filters, SearchPage};
use tauri::{AppHandle, Manager, State};

struct AppState {
    api: ApiClient,
}

#[tauri::command]
async fn search(
    state: State<'_, AppState>,
    filters: Filters,
    page: Option<u32>,
) -> Result<Arc<SearchPage>, String> {
    state.api.search(&filters, page.unwrap_or(1)).await
}

/// Download (once) and set the wallpaper, returning the local file used.
#[tauri::command]
async fn apply_wallpaper(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    id: String,
    style: String,
) -> Result<String, String> {
    let path = wallpaper::fetch(&state.api, &cache_dir(&app)?, &url, &id).await?;
    wallpaper::apply(&path, &style)?;
    Ok(path.display().to_string())
}

/// Keep a copy in the user's Pictures folder.
#[tauri::command]
async fn save_wallpaper(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    id: String,
) -> Result<String, String> {
    let dir = app
        .path()
        .picture_dir()
        .map_err(|e| format!("No Pictures folder: {e}"))?
        .join("Wallhaven");
    let path = wallpaper::fetch(&state.api, &dir, &url, &id).await?;
    Ok(path.display().to_string())
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    let host = url
        .split("://")
        .nth(1)
        .and_then(|rest| rest.split('/').next())
        .and_then(|host| host.split(':').next())
        .unwrap_or_default();
    if !matches!(
        host,
        "wallhaven.cc"
            | "www.wallhaven.cc"
            | "whvn.cc"
            | "w.wallhaven.cc"
            | "th.wallhaven.cc"
            | "github.com"
    ) {
        return Err("Only Wallhaven and release links can be opened".into());
    }
    opener(&url)
}

#[tauri::command]
fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// The updater replaces an installation, not a loose exe: the NSIS bundle writes an
/// uninstaller next to the app, so its presence is what tells the two builds apart.
#[tauri::command]
fn build_kind() -> &'static str {
    let installed = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.join("uninstall.exe").is_file()))
        .unwrap_or(false);
    if installed {
        "installed"
    } else {
        "portable"
    }
}

#[cfg(windows)]
fn opener(url: &str) -> Result<(), String> {
    std::process::Command::new("cmd")
        .args(["/C", "start", "", url])
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the browser: {e}"))
}

#[cfg(not(windows))]
fn opener(url: &str) -> Result<(), String> {
    std::process::Command::new("xdg-open")
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not open the browser: {e}"))
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("wallpapers"))
        .map_err(|e| format!("No cache folder: {e}"))
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(AppState {
            api: ApiClient::new(),
        })
        .invoke_handler(tauri::generate_handler![
            search,
            apply_wallpaper,
            save_wallpaper,
            open_url,
            app_version,
            build_kind
        ])
        .run(tauri::generate_context!())
        .expect("failed to run WallLoom");
}
