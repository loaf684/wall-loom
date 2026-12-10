use std::fs;
use std::path::{Path, PathBuf};

use crate::api::ApiClient;

/// Download a full-size wallpaper into `dir` (once) and return the local file.
pub async fn fetch(client: &ApiClient, dir: &Path, url: &str, id: &str) -> Result<PathBuf, String> {
    if !(url.starts_with("https://w.wallhaven.cc/") || url.starts_with("https://th.wallhaven.cc/"))
    {
        return Err("Refusing to download from an unknown host".into());
    }
    let dest = dir.join(file_name(url, id));
    if fs::metadata(&dest)
        .map(|meta| meta.is_file() && meta.len() > 0)
        .unwrap_or(false)
    {
        return Ok(dest);
    }

    let response = client
        .http()
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Download failed: {e}"))?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Download failed: HTTP {status}"));
    }
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default()
        .to_string();
    if !content_type.starts_with("image/") {
        return Err(format!("Wallhaven returned {content_type}, not an image"));
    }
    let bytes = response
        .bytes()
        .await
        .map_err(|e| format!("Download interrupted: {e}"))?;
    if bytes.is_empty() {
        return Err("Downloaded file is empty".into());
    }

    fs::create_dir_all(dir).map_err(|e| format!("Could not create {}: {e}", dir.display()))?;
    let staging = dest.with_extension("part");
    fs::write(&staging, &bytes)
        .map_err(|e| format!("Could not write {}: {e}", staging.display()))?;
    fs::rename(&staging, &dest).map_err(|e| format!("Could not save {}: {e}", dest.display()))?;
    Ok(dest)
}

/// Registry values for a wallpaper style, as Windows expects them in
/// `HKCU\Control Panel\Desktop` (WallpaperStyle, TileWallpaper).
pub fn style_values(style: &str) -> (&'static str, &'static str) {
    match style {
        "fit" => ("6", "0"),
        "stretch" => ("2", "0"),
        "center" => ("0", "0"),
        "tile" => ("0", "1"),
        "span" => ("22", "0"),
        _ => ("10", "0"),
    }
}

/// Persist the style, then hand the file to Windows as the desktop wallpaper.
pub fn apply(path: &Path, style: &str) -> Result<(), String> {
    if !path.is_file() {
        return Err(format!("{} does not exist", path.display()));
    }
    let (wallpaper_style, tile) = style_values(style);
    platform::set_style(wallpaper_style, tile)?;
    platform::set_wallpaper(path)
}

fn file_name(url: &str, id: &str) -> String {
    let extension: String = url
        .rsplit('.')
        .next()
        .unwrap_or("jpg")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(4)
        .collect::<String>()
        .to_ascii_lowercase();
    let extension = if extension.is_empty() {
        "jpg".to_string()
    } else {
        extension
    };
    let id: String = id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(12)
        .collect();
    let id = if id.is_empty() {
        path_fallback(url)
    } else {
        id
    };
    format!("{id}.{extension}")
}

fn path_fallback(url: &str) -> String {
    let name = url.rsplit('/').next().unwrap_or("wallpaper");
    let stem = name.split_once('.').map(|(stem, _)| stem).unwrap_or(name);
    let cleaned: String = stem
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(40)
        .collect();
    if cleaned.is_empty() {
        "wallpaper".to_string()
    } else {
        cleaned
    }
}

#[cfg(windows)]
mod platform {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;

    use winreg::enums::{HKEY_CURRENT_USER, KEY_SET_VALUE};
    use winreg::RegKey;

    const SPI_SETDESKWALLPAPER: u32 = 0x0014;
    const SPIF_UPDATEINIFILE: u32 = 0x01;
    const SPIF_SENDCHANGE: u32 = 0x02;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn SystemParametersInfoW(
            action: u32,
            param: u32,
            data: *mut core::ffi::c_void,
            winini: u32,
        ) -> i32;
    }

    pub fn set_style(style: &str, tile: &str) -> Result<(), String> {
        let desktop = RegKey::predef(HKEY_CURRENT_USER)
            .open_subkey_with_flags(r"Control Panel\Desktop", KEY_SET_VALUE)
            .map_err(|e| format!("Could not open the desktop settings: {e}"))?;
        desktop
            .set_value("WallpaperStyle", &style.to_string())
            .map_err(|e| format!("Could not store the wallpaper style: {e}"))?;
        desktop
            .set_value("TileWallpaper", &tile.to_string())
            .map_err(|e| format!("Could not store the wallpaper style: {e}"))?;
        Ok(())
    }

    pub fn set_wallpaper(path: &Path) -> Result<(), String> {
        let wide: Vec<u16> = path
            .as_os_str()
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let ok = unsafe {
            SystemParametersInfoW(
                SPI_SETDESKWALLPAPER,
                0,
                wide.as_ptr() as *mut core::ffi::c_void,
                SPIF_UPDATEINIFILE | SPIF_SENDCHANGE,
            )
        };
        if ok == 0 {
            return Err(format!(
                "Windows rejected the wallpaper: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    use std::path::Path;

    pub fn set_style(_style: &str, _tile: &str) -> Result<(), String> {
        Err("Setting the desktop wallpaper is only supported on Windows".into())
    }

    pub fn set_wallpaper(_path: &Path) -> Result<(), String> {
        Err("Setting the desktop wallpaper is only supported on Windows".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_style_maps_to_its_registry_pair() {
        assert_eq!(style_values("fill"), ("10", "0"));
        assert_eq!(style_values("fit"), ("6", "0"));
        assert_eq!(style_values("stretch"), ("2", "0"));
        assert_eq!(style_values("center"), ("0", "0"));
        assert_eq!(style_values("tile"), ("0", "1"));
        assert_eq!(style_values("span"), ("22", "0"));
        assert_eq!(style_values("nonsense"), ("10", "0"));
    }

    #[test]
    fn file_names_come_from_the_wallpaper_id_and_never_traverse() {
        assert_eq!(
            file_name(
                "https://w.wallhaven.cc/full/21/wallhaven-21jqlg.png",
                "21jqlg"
            ),
            "21jqlg.png"
        );
        assert_eq!(
            file_name(
                "https://w.wallhaven.cc/full/ab/wallhaven-abc.jpeg",
                "../../evil"
            ),
            "evil.jpeg"
        );
        assert_eq!(
            file_name("https://th.wallhaven.cc/lg/21/21jqlg.jpg", ""),
            "21jqlg.jpg"
        );
    }
}
