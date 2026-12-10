//! Tag suggestions for the search box.
//!
//! Wallhaven's public API has no tag search — `/api/v1/tags` and `/api/v1/tag?q=` are both
//! 404 — and `/api/v1/w/{id}` only answers for a wallpaper you already know. Tag names live
//! on the site's tag listing pages, so this module reads those (thirteen pages: the four
//! "latest / popular / viewed / subs" listings plus the first page of every category) once a
//! week, and caches the result next to the app's settings. Anything the API hands back at
//! runtime is merged in as it is seen, so a user's own niches become suggestible after the
//! first visit without another request. Every failure is silent: no suggestions, no error.

use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::api::Tag;

/// The site's listings change slowly; a week is plenty and keeps the requests negligible.
const REFRESH: Duration = Duration::from_secs(7 * 24 * 60 * 60);
/// After a failed sweep, wait this long before trying again.
const RETRY: Duration = Duration::from_secs(10 * 60);
/// Runtime-learned tags are written at most this often, so browsing never thrashes the file.
const SAVE_EVERY: Duration = Duration::from_secs(60);
/// Bumped when the stored shape changes, so an old cache is simply swept again.
const VERSION: u32 = 1;
const PAGES: [&str; 13] = [
    "tags/popular",
    "tags/subs",
    "tags/viewed",
    "tags/tagged",
    "tags/1",
    "tags/2",
    "tags/3",
    "tags/4",
    "tags/5",
    "tags/6",
    "tags/7",
    "tags/8",
    "tags/9",
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TagEntry {
    pub id: u64,
    pub name: String,
    /// Wallhaven's own tag category: `People`, `Models`, `Characters`, `Artists`, `Nature`, …
    #[serde(default)]
    pub category: String,
}

#[derive(Debug, Default, Deserialize, Serialize)]
#[serde(default)]
struct Stored {
    version: u32,
    /// Unix seconds of the last successful sweep.
    fetched: u64,
    /// Unix seconds of the last attempt, successful or not.
    attempted: u64,
    tags: Vec<TagEntry>,
}

#[derive(Default)]
struct Inner {
    entries: Vec<TagEntry>,
    fetched: u64,
    attempted: u64,
    loaded: bool,
    last_save: Option<Instant>,
}

impl Inner {
    /// Add unseen tags; with `refine`, also take a better category from the API. A tag
    /// listing only knows the coarse top-level category ("People"), while `/api/v1/w/{id}`
    /// knows the real one ("Models", "Characters", …).
    fn merge(&mut self, tags: impl IntoIterator<Item = TagEntry>, refine: bool) -> bool {
        let mut changed = false;
        for tag in tags {
            if tag.name.is_empty() {
                continue;
            }
            if let Some(existing) = self.entries.iter_mut().find(|entry| entry.id == tag.id) {
                if refine && !tag.category.is_empty() && existing.category != tag.category {
                    existing.category = tag.category;
                    changed = true;
                }
                continue;
            }
            self.entries.push(tag);
            changed = true;
        }
        changed
    }
}

#[derive(Default)]
pub struct TagStore {
    inner: Mutex<Inner>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn cache_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join("tags.json"))
}

impl TagStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// Read the cache once per process; a missing or unreadable file simply means no tags.
    fn load(&self, app: &AppHandle) {
        let mut inner = self.inner.lock().unwrap();
        if inner.loaded {
            return;
        }
        inner.loaded = true;
        let Some(path) = cache_path(app) else { return };
        let Ok(text) = std::fs::read_to_string(&path) else {
            return;
        };
        let Ok(stored) = serde_json::from_str::<Stored>(&text) else {
            return;
        };
        if stored.version != VERSION {
            return;
        }
        inner.merge(stored.tags, false);
        inner.fetched = stored.fetched;
        inner.attempted = stored.attempted;
    }

    fn save(&self, app: &AppHandle, force: bool) {
        let (text, path) = {
            let mut inner = self.inner.lock().unwrap();
            if !force {
                if let Some(last) = inner.last_save {
                    if last.elapsed() < SAVE_EVERY {
                        return;
                    }
                }
            }
            let Some(path) = cache_path(app) else { return };
            let stored = Stored {
                version: VERSION,
                fetched: inner.fetched,
                attempted: inner.attempted,
                tags: inner.entries.clone(),
            };
            let Ok(text) = serde_json::to_string(&stored) else {
                return;
            };
            inner.last_save = Some(Instant::now());
            (text, path)
        };
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        let _ = std::fs::write(&path, text);
    }

    /// Remember what the API just told us about a wallpaper, so it can be suggested later.
    pub fn observe(&self, app: &AppHandle, tags: &[Tag]) {
        self.load(app);
        let added = {
            let mut inner = self.inner.lock().unwrap();
            inner.merge(
                tags.iter().map(|tag| TagEntry {
                    id: tag.id,
                    name: tag.name.clone(),
                    category: tag.category.clone(),
                }),
                true,
            )
        };
        if added {
            self.save(app, false);
        }
    }

    /// Write the learned tags straight away — called when the app exits, so a session's
    /// discoveries are not lost to the write throttle.
    pub fn flush(&self, app: &AppHandle) {
        self.save(app, true);
    }

    /// Every tag we know, most-listed first. Refreshes from the site when the cache is stale.
    pub async fn dictionary(&self, app: &AppHandle, http: &reqwest::Client) -> Vec<TagEntry> {
        self.load(app);
        let (fresh, due) = {
            let inner = self.inner.lock().unwrap();
            let age = now().saturating_sub(inner.fetched);
            let stale_for = now().saturating_sub(inner.attempted);
            (
                inner.fetched > 0 && age < REFRESH.as_secs(),
                inner.attempted == 0 || stale_for >= RETRY.as_secs(),
            )
        };
        if !fresh && due {
            let fetched = sweep(http).await;
            let mut inner = self.inner.lock().unwrap();
            inner.attempted = now();
            if !fetched.is_empty() {
                inner.fetched = now();
                inner.merge(fetched, false);
            }
            drop(inner);
            self.save(app, false);
        }
        self.inner.lock().unwrap().entries.clone()
    }
}

/// Fetch every listing page at once; pages that fail are simply skipped.
async fn sweep(http: &reqwest::Client) -> Vec<TagEntry> {
    let handles: Vec<_> = PAGES
        .iter()
        .map(|page| {
            let http = http.clone();
            let url = format!("https://wallhaven.cc/{page}");
            tauri::async_runtime::spawn(async move {
                let text = http
                    .get(url)
                    .send()
                    .await
                    .ok()?
                    .error_for_status()
                    .ok()?
                    .text()
                    .await
                    .ok()?;
                Some(parse(&text))
            })
        })
        .collect();

    let mut out = Vec::new();
    for handle in handles {
        if let Ok(Some(tags)) = handle.await {
            out.extend(tags);
        }
    }
    out
}

/// Read one tag listing page: every row links the tag name to `/tag/<id>` and its
/// category to `/tags/<id>`. Scanned by hand: the shape is stable, and this avoids pulling
/// in an HTML parser.
fn parse(html: &str) -> Vec<TagEntry> {
    let mut out = Vec::new();
    for row in html.split("taglist-tagmain").skip(1) {
        let Some(rest) = row.split_once("href=\"https://wallhaven.cc/tag/") else {
            continue;
        };
        let Some((id, rest)) = rest.1.split_once('"') else {
            continue;
        };
        let Ok(id) = id.trim().parse::<u64>() else {
            continue;
        };
        let Some(name) = anchor_text(rest) else {
            continue;
        };
        let category = rest
            .split_once("href=\"https://wallhaven.cc/tags/")
            .and_then(|(_, tail)| anchor_text(tail))
            .unwrap_or_default();
        out.push(TagEntry { id, name, category });
    }
    out
}

/// The text of the next `>…</a>` pair, HTML-unescaped.
fn anchor_text(html: &str) -> Option<String> {
    let text = html.split_once('>')?.1.split_once("</a>")?.0;
    let name = unescape(text).trim().to_string();
    if name.is_empty() {
        None
    } else {
        Some(name)
    }
}

/// `&amp;` and friends, which tag names use (`Art &amp; Design`, `A &lt;B&gt;`).
fn unescape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let (entity, tail) = match rest.find(';') {
            Some(end) if end <= 8 => (&rest[..=end], &rest[end + 1..]),
            _ => {
                out.push('&');
                rest = &rest[1..];
                continue;
            }
        };
        out.push_str(match entity {
            "&amp;" => "&",
            "&lt;" => "<",
            "&gt;" => ">",
            "&quot;" => "\"",
            "&#39;" | "&#x27;" => "'",
            other => other,
        });
        rest = tail;
    }
    out.push_str(rest);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PAGE: &str = r#"
      <div class="taglist-tagmain"><span class="taglist-name"><a class="sfw"
        href="https://wallhaven.cc/tag/2575" title="black background" >black background</a></span>
        <span class="taglist-category"><a href="https://wallhaven.cc/tags/2">Art &amp; Design</a></span></div>
      <div class="taglist-tagmain"><span class="taglist-name"><a class="sketchy"
        href="https://wallhaven.cc/tag/107848" title="Vinnegal" >Vinnegal</a></span>
        <span class="taglist-category"><a href="https://wallhaven.cc/tags/7">People</a></span></div>
    "#;

    #[test]
    fn listing_rows_become_id_name_category() {
        assert_eq!(
            parse(PAGE),
            vec![
                TagEntry {
                    id: 2575,
                    name: "black background".into(),
                    category: "Art & Design".into(),
                },
                TagEntry {
                    id: 107848,
                    name: "Vinnegal".into(),
                    category: "People".into(),
                },
            ]
        );
    }

    #[test]
    fn broken_markup_yields_nothing_instead_of_garbage() {
        assert!(parse("<html><body>no rows here</body></html>").is_empty());
        assert!(
            parse(r#"<div class="taglist-tagmain">href="https://wallhaven.cc/tag/x"</div>"#)
                .is_empty()
        );
    }

    #[test]
    fn entities_are_decoded() {
        assert_eq!(unescape("Art &amp; Design"), "Art & Design");
        assert_eq!(unescape("A &lt;B&gt; &#39;c&#39;"), "A <B> 'c'");
        assert_eq!(unescape("100% &"), "100% &");
    }
}
