#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod downloads;
mod tags;
mod wallpaper;

use std::sync::Arc;

use api::{ApiClient, Filters, SearchPage};
use tauri::{AppHandle, Manager, State};

struct AppState {
    api: ApiClient,
    tags: tags::TagStore,
}

#[tauri::command]
async fn search(
    state: State<'_, AppState>,
    filters: Filters,
    page: Option<u32>,
) -> Result<Arc<SearchPage>, String> {
    state.api.search(&filters, page.unwrap_or(1)).await
}

/// Tags for one wallpaper: the search listing has none, so the detail panel asks here.
#[tauri::command]
async fn wallpaper_tags(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    apikey: Option<String>,
) -> Result<Vec<api::Tag>, String> {
    let tags = state
        .api
        .tags(&id, apikey.as_deref().unwrap_or_default())
        .await?;
    // Keep what we learned: the next search box suggestion can offer this tag.
    state.tags.observe(&app, &tags);
    Ok(tags)
}

/// Tag names for the search box. Wallhaven's API has no tag search, so this is a cached
/// sweep of its tag listings plus everything the API has told us so far.
#[tauri::command]
async fn tag_dictionary(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<tags::TagEntry>, String> {
    Ok(state.tags.dictionary(&app, state.api.http()).await)
}

/// Download (once) into the download folder, remember what it is, then set it as the
/// desktop wallpaper.
#[tauri::command]
async fn apply_wallpaper(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    id: String,
    style: String,
    meta: Option<downloads::Meta>,
) -> Result<String, String> {
    let dir = downloads::download_dir(&app);
    let path = wallpaper::fetch(&state.api, &dir, &url, &id).await?;
    downloads::remember(&app, &path, &meta.unwrap_or_default());
    wallpaper::apply(&path, &style)?;
    Ok(path.display().to_string())
}

/// Apply a file that is already in the download folder (no network round trip).
#[tauri::command]
fn apply_download(app: AppHandle, file: String, style: String) -> Result<String, String> {
    let path = downloads::resolve(&app, &file)?;
    wallpaper::apply(&path, &style)?;
    Ok(path.display().to_string())
}

#[tauri::command]
fn downloads_list(app: AppHandle) -> Vec<downloads::Download> {
    downloads::list(&app)
}

#[tauri::command]
fn downloads_dir(app: AppHandle) -> String {
    downloads::plain_dir(&app)
}

#[tauri::command]
fn downloads_set_dir(app: AppHandle, path: String) -> Result<String, String> {
    downloads::set_download_dir(&app, &path)
}

#[tauri::command]
fn downloads_default_dir(app: AppHandle) -> String {
    downloads::plain_default_dir(&app)
}

#[tauri::command]
fn downloads_reset_dir(app: AppHandle) -> Result<String, String> {
    downloads::reset_download_dir(&app)
}

#[tauri::command]
fn downloads_delete_many(app: AppHandle, files: Vec<String>) -> downloads::Deleted {
    downloads::delete_many(&app, &files)
}

#[tauri::command]
fn downloads_reveal(app: AppHandle) -> Result<(), String> {
    downloads::reveal(&app)
}

/// Keep a copy in the user's Pictures folder, from the network or from a local download.
#[tauri::command]
async fn save_wallpaper(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    id: String,
    file: Option<String>,
) -> Result<String, String> {
    let dir = app
        .path()
        .picture_dir()
        .map_err(|e| format!("No Pictures folder: {e}"))?
        .join("Wallhaven");
    let path = match file {
        Some(file) if !file.is_empty() => downloads::copy_local(&app, &file, &dir)?,
        _ => wallpaper::fetch(&state.api, &dir, &url, &id).await?,
    };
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

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .setup(|app| {
            // The download folder is served to the webview for local previews.
            downloads::prepare(app.handle());
            // The window starts hidden (tauri.conf.json): the window-state plugin applies the
            // previous session's geometry while the window is being set up, so showing it here
            // is the first time anything is painted. A session that was maximized opens
            // maximized instead of displaying the default window for half a second first.
            if let Some(window) = app.get_webview_window("main") {
                window.show()?;
            }
            Ok(())
        })
        .manage(AppState {
            api: ApiClient::new(),
            tags: tags::TagStore::new(),
        })
        .invoke_handler(tauri::generate_handler![
            search,
            wallpaper_tags,
            tag_dictionary,
            apply_wallpaper,
            apply_download,
            save_wallpaper,
            open_url,
            app_version,
            build_kind,
            downloads_list,
            downloads_dir,
            downloads_set_dir,
            downloads_default_dir,
            downloads_reset_dir,
            downloads_delete_many,
            downloads_reveal
        ])
        .build(tauri::generate_context!())
        .expect("failed to build WallLoom");

    app.run(|handle, event| {
        // Tags learned while browsing live in memory between sweeps; keep them for next time.
        if let tauri::RunEvent::Exit = event {
            handle.state::<AppState>().tags.flush(handle);
        }
    });
}
