//! Downloaded wallpapers: the folder they live in, the metadata the UI needs to list them,
//! and deletion. Every fetch the app makes lands here, so "Downloads" is the real disk
//! contents, not a separate bookkeeping list.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const IMAGE_EXTENSIONS: [&str; 5] = ["jpg", "jpeg", "png", "webp", "gif"];

/// What the UI knows about a wallpaper when the file is written.
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Meta {
    pub id: String,
    /// Wallhaven page, so a download can still be opened on the site.
    pub page: String,
    /// Full-size URL, used to re-download the same file from anywhere.
    pub file: String,
    pub thumb: String,
    pub resolution: String,
    pub category: String,
    pub purity: String,
}

/// One file on disk plus whatever metadata is known about it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Download {
    pub file: String,
    pub path: String,
    pub bytes: u64,
    pub modified: u64,
    pub id: String,
    pub page: String,
    pub thumb: String,
    pub resolution: String,
    pub category: String,
    pub purity: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
struct Settings {
    download_dir: String,
}

/// Windows returns verbatim paths from `canonicalize` (`\\?\C:\…`); store the plain form.
fn plain(path: &Path) -> String {
    let text = path.to_string_lossy().to_string();
    match text.strip_prefix(r"\\?\") {
        Some(stripped) => stripped.to_string(),
        None => text,
    }
}

fn stem(file: &str) -> String {
    file.rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(file)
        .to_string()
}

fn is_image(file: &str) -> bool {
    let extension = file
        .rsplit_once('.')
        .map(|(_, ext)| ext)
        .unwrap_or_default();
    IMAGE_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str())
}

fn config_path(app: &AppHandle, name: &str) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join(name))
}

/// Where downloads go when the user has not chosen a folder: the app's own cache folder,
/// which is also where every earlier version kept them, so nothing is orphaned.
pub fn default_dir(app: &AppHandle) -> PathBuf {
    app.path()
        .app_cache_dir()
        .map(|dir| dir.join("wallpapers"))
        .unwrap_or_else(|_| std::env::temp_dir().join("WallLoom").join("wallpapers"))
}

fn settings(app: &AppHandle) -> Settings {
    config_path(app, "settings.json")
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_settings(app: &AppHandle, settings: &Settings) -> Result<(), String> {
    let path = config_path(app, "settings.json").ok_or("No settings folder")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

pub fn download_dir(app: &AppHandle) -> PathBuf {
    let configured = settings(app).download_dir;
    if configured.trim().is_empty() {
        default_dir(app)
    } else {
        PathBuf::from(configured)
    }
}

/// Let the webview load images out of the download folder (asset protocol), which is what
/// makes local previews work without copying files around.
fn allow_in_webview(app: &AppHandle, dir: &Path) {
    let _ = app.asset_protocol_scope().allow_directory(dir, true);
}

pub fn set_download_dir(app: &AppHandle, path: &str) -> Result<String, String> {
    let path = PathBuf::from(path.trim());
    if path.as_os_str().is_empty() {
        return Err("Choose a folder first".into());
    }
    // A drive-relative path (`C:Wallpapers`) would resolve against the process working
    // directory and quietly create a folder somewhere the user never asked for.
    if !path.is_absolute() {
        return Err("The folder needs a full path, for example C:\\Wallpapers".into());
    }
    fs::create_dir_all(&path).map_err(|e| format!("Could not create {}: {e}", path.display()))?;
    let resolved = path.canonicalize().unwrap_or(path);
    if !resolved.is_dir() {
        return Err(format!("{} is not a folder", plain(&resolved)));
    }
    let mut current = settings(app);
    current.download_dir = plain(&resolved);
    write_settings(app, &current)?;
    allow_in_webview(app, &resolved);
    Ok(current.download_dir)
}

/// Allow the stored folder at startup, so previews work before anything is downloaded.
pub fn prepare(app: &AppHandle) {
    let dir = download_dir(app);
    if dir.is_dir() {
        allow_in_webview(app, &dir);
    }
}

fn safe_join(dir: &Path, file: &str) -> Result<PathBuf, String> {
    if file.is_empty() || file.contains(['/', '\\']) || file.contains("..") {
        return Err("Invalid file name".into());
    }
    Ok(dir.join(file))
}

fn read_index(app: &AppHandle) -> HashMap<String, Meta> {
    config_path(app, "downloads.json")
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_index(app: &AppHandle, index: &HashMap<String, Meta>) -> Result<(), String> {
    let path = config_path(app, "downloads.json").ok_or("No settings folder")?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Could not create {}: {e}", parent.display()))?;
    }
    let text = serde_json::to_string_pretty(index).map_err(|e| e.to_string())?;
    fs::write(&path, text).map_err(|e| format!("Could not write {}: {e}", path.display()))
}

/// Record what a stored file is, so the Downloads view can show more than a file name.
pub fn remember(app: &AppHandle, path: &Path, meta: &Meta) {
    let Some(file) = path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_string)
    else {
        return;
    };
    let mut entry = meta.clone();
    if entry.id.is_empty() {
        entry.id = stem(&file);
    }
    let mut index = read_index(app);
    index.insert(file, entry);
    let _ = write_index(app, &index);
}

/// Everything currently in the download folder, newest first. Missing folder means no
/// downloads yet, not an error.
pub fn list(app: &AppHandle) -> Vec<Download> {
    let dir = download_dir(app);
    let index = read_index(app);
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(&dir) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(file) = path
            .file_name()
            .and_then(|name| name.to_str())
            .map(str::to_string)
        else {
            continue;
        };
        if !is_image(&file) {
            continue;
        }
        let Ok(metadata) = fs::metadata(&path) else {
            continue;
        };
        let bytes = metadata.len();
        if bytes == 0 {
            continue;
        }
        let modified = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
            .map(|since| since.as_millis() as u64)
            .unwrap_or(0);
        let known = index.get(&file);
        out.push(Download {
            file: file.clone(),
            path: plain(&path),
            bytes,
            modified,
            id: known
                .map(|meta| meta.id.clone())
                .unwrap_or_else(|| stem(&file)),
            page: known.map(|meta| meta.page.clone()).unwrap_or_default(),
            thumb: known.map(|meta| meta.thumb.clone()).unwrap_or_default(),
            resolution: known
                .map(|meta| meta.resolution.clone())
                .unwrap_or_default(),
            category: known.map(|meta| meta.category.clone()).unwrap_or_default(),
            purity: known.map(|meta| meta.purity.clone()).unwrap_or_default(),
        });
    }
    out.sort_by_key(|entry| std::cmp::Reverse(entry.modified));
    out
}

/// Outcome of a bulk delete: how many files went, and which ones could not.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deleted {
    pub deleted: usize,
    pub failed: Vec<String>,
}

/// Resolve a listed file name to its absolute path (applying a download costs no network).
pub fn resolve(app: &AppHandle, file: &str) -> Result<PathBuf, String> {
    let path = safe_join(&download_dir(app), file)?;
    if !path.is_file() {
        return Err(format!("{file} is no longer in the download folder"));
    }
    Ok(path)
}

/// The download folder as the UI shows it.
pub fn plain_dir(app: &AppHandle) -> String {
    plain(&download_dir(app))
}

/// The folder downloads fall back to when the user has not chosen one.
pub fn plain_default_dir(app: &AppHandle) -> String {
    plain(&default_dir(app))
}

/// Forget the chosen folder so downloads return to the default one. Files already
/// downloaded stay where they are; only the destination changes.
pub fn reset_download_dir(app: &AppHandle) -> Result<String, String> {
    let dir = default_dir(app);
    fs::create_dir_all(&dir).map_err(|e| format!("Could not create {}: {e}", plain(&dir)))?;
    let mut current = settings(app);
    current.download_dir = String::new();
    write_settings(app, &current)?;
    allow_in_webview(app, &dir);
    Ok(plain(&dir))
}

/// Delete several files in one pass; the index is written once at the end.
pub fn delete_many(app: &AppHandle, files: &[String]) -> Deleted {
    let dir = download_dir(app);
    let mut index = read_index(app);
    let mut deleted = 0usize;
    let mut failed = Vec::new();
    let mut index_changed = false;
    for file in files {
        let path = match safe_join(&dir, file) {
            Ok(path) => path,
            Err(_) => {
                failed.push(file.clone());
                continue;
            }
        };
        match fs::remove_file(&path) {
            Ok(()) => {
                deleted += 1;
                index_changed |= index.remove(file).is_some();
            }
            Err(_) => failed.push(file.clone()),
        }
    }
    if index_changed {
        let _ = write_index(app, &index);
    }
    Deleted { deleted, failed }
}

/// Copy an already downloaded file out of the download folder (Save to Pictures).
pub fn copy_local(app: &AppHandle, file: &str, dir: &Path) -> Result<PathBuf, String> {
    let source = safe_join(&download_dir(app), file)?;
    if !source.is_file() {
        return Err(format!("{file} is no longer in the download folder"));
    }
    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", plain(dir)))?;
    let dest = dir.join(file);
    if dest != source {
        fs::copy(&source, &dest).map_err(|e| format!("Could not copy to {}: {e}", plain(&dest)))?;
    }
    Ok(dest)
}

/// Show the download folder in Explorer.
pub fn reveal(app: &AppHandle) -> Result<(), String> {
    let dir = download_dir(app);
    if !dir.is_dir() {
        return Err("The download folder does not exist yet".into());
    }
    #[cfg(windows)]
    {
        std::process::Command::new("explorer")
            .arg(plain(&dir))
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Could not open Explorer: {e}"))
    }
    #[cfg(not(windows))]
    {
        std::process::Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Could not open the folder: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_never_escape_the_download_folder() {
        let dir = Path::new("/tmp/wallloom");
        assert!(safe_join(dir, "../secret").is_err());
        assert!(safe_join(dir, "sub/dir.jpg").is_err());
        assert!(safe_join(dir, r"sub\dir.jpg").is_err());
        assert!(safe_join(dir, "").is_err());
        assert_eq!(
            safe_join(dir, "21jqlg.png").unwrap(),
            dir.join("21jqlg.png")
        );
    }

    #[test]
    fn only_images_are_listed() {
        assert!(is_image("21jqlg.JPG"));
        assert!(is_image("x.webp"));
        assert!(!is_image("notes.txt"));
        assert!(!is_image("wallpaper"));
        assert_eq!(stem("21jqlg.png"), "21jqlg");
    }

    #[test]
    fn verbatim_paths_are_printed_plainly() {
        assert_eq!(
            plain(Path::new(r"\\?\C:\Users\me\Pictures")),
            r"C:\Users\me\Pictures"
        );
        assert_eq!(plain(Path::new(r"C:\Users\me")), r"C:\Users\me");
    }
}
