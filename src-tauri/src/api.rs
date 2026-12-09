use std::collections::{HashMap, VecDeque};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

const API: &str = "https://wallhaven.cc/api/v1/search";
const USER_AGENT: &str = "wall/0.1 (desktop wallpaper browser)";
/// Wallhaven allows 45 requests per minute; keep one slot free of bursts.
const MIN_INTERVAL: Duration = Duration::from_millis(1400);
const CACHE_PAGES: usize = 64;
const SORTINGS: [&str; 7] = [
    "date_added",
    "relevance",
    "random",
    "views",
    "favorites",
    "toplist",
    // Undocumented by the help page but honoured by the API; distinct from toplist.
    "hot",
];
const TOP_RANGES: [&str; 7] = ["1d", "3d", "1w", "1M", "3M", "6M", "1y"];

/// Every filter the Wallhaven search endpoint accepts. Field names are
/// camelCase on the wire so the UI can pass its state through untouched.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Filters {
    pub query: String,
    /// Three bits: general, anime, people.
    pub categories: String,
    /// Three bits: sfw, sketchy, nsfw.
    pub purity: String,
    pub sorting: String,
    pub order: String,
    pub top_range: String,
    /// Minimum resolution, `WxH`.
    pub atleast: String,
    pub resolutions: Vec<String>,
    pub ratios: Vec<String>,
    pub colors: Vec<String>,
    pub seed: String,
    pub apikey: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Thumbs {
    pub large: String,
    pub original: String,
    pub small: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Wallpaper {
    pub id: String,
    pub url: String,
    pub short_url: String,
    pub path: String,
    pub category: String,
    pub purity: String,
    pub dimension_x: u32,
    pub dimension_y: u32,
    pub resolution: String,
    pub ratio: String,
    pub file_size: u64,
    pub file_type: String,
    pub created_at: String,
    pub views: u64,
    pub favorites: u64,
    pub source: String,
    pub colors: Vec<String>,
    pub thumbs: Thumbs,
}

#[derive(Debug, Clone, Serialize)]
pub struct SearchPage {
    pub items: Vec<Wallpaper>,
    pub page: u32,
    pub last_page: u32,
    pub total: u64,
    pub seed: Option<String>,
}

#[derive(Deserialize)]
struct ApiResponse {
    data: Vec<Wallpaper>,
    meta: Meta,
}

#[derive(Deserialize)]
struct Meta {
    current_page: u32,
    last_page: u32,
    total: u64,
    seed: Option<String>,
}

#[derive(Deserialize)]
struct ApiError {
    error: String,
}

fn bitmask(value: &str, len: usize, label: &str) -> Result<String, String> {
    let bits: String = value
        .chars()
        .filter(|c| *c == '0' || *c == '1')
        .take(len)
        .collect();
    if bits.len() != len {
        return Err(format!("Invalid {label} selection"));
    }
    if !bits.contains('1') {
        return Err(format!("Select at least one {label}"));
    }
    Ok(bits)
}

fn dimension(value: &str) -> Option<String> {
    let (w, h) = value.split_once('x')?;
    let digits = |s: &str| (3..=5).contains(&s.len()) && s.chars().all(|c| c.is_ascii_digit());
    if digits(w) && digits(h) {
        Some(format!("{w}x{h}"))
    } else {
        None
    }
}

fn ratio(value: &str) -> Option<String> {
    let (w, h) = value.split_once('x')?;
    let digits = |s: &str| (1..=2).contains(&s.len()) && s.chars().all(|c| c.is_ascii_digit());
    if digits(w) && digits(h) {
        Some(format!("{w}x{h}"))
    } else {
        None
    }
}

fn color(value: &str) -> Option<String> {
    let hex: String = value
        .trim_start_matches('#')
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .collect();
    if hex.len() == 6 {
        Some(hex.to_ascii_lowercase())
    } else {
        None
    }
}

fn parsed<T: PartialEq>(values: &[String], parse: impl Fn(&str) -> Option<T>) -> Vec<T> {
    let mut out: Vec<T> = Vec::new();
    for value in values {
        if let Some(item) = parse(value) {
            if !out.contains(&item) {
                out.push(item);
            }
        }
    }
    out
}

/// Turn UI state into Wallhaven query parameters: invalid values are dropped,
/// impossible combinations are rejected before a request is spent.
pub fn build_query(filters: &Filters) -> Result<Vec<(String, String)>, String> {
    let categories = bitmask(&filters.categories, 3, "category")?;
    let purity = bitmask(&filters.purity, 3, "purity")?;
    let apikey: String = filters
        .apikey
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    if !filters.apikey.trim().is_empty() && apikey.len() != 32 {
        return Err("Wallhaven API keys are 32 characters long".into());
    }
    if purity != "100" && apikey.is_empty() {
        return Err("Sketchy and NSFW results need a Wallhaven API key".into());
    }

    let sorting = SORTINGS
        .iter()
        .find(|s| **s == filters.sorting)
        .copied()
        .unwrap_or("date_added");
    let order = if filters.order == "asc" { "asc" } else { "desc" };

    let mut pairs: Vec<(String, String)> = vec![
        ("categories".into(), categories),
        ("purity".into(), purity),
        ("sorting".into(), sorting.into()),
        ("order".into(), order.into()),
    ];

    let query = filters.query.trim();
    if !query.is_empty() {
        pairs.push(("q".into(), query.chars().take(200).collect()));
    }
    if sorting == "toplist" {
        if let Some(range) = TOP_RANGES.iter().find(|r| **r == filters.top_range) {
            pairs.push(("topRange".into(), (*range).into()));
        }
    }
    if let Some(min) = dimension(&filters.atleast) {
        pairs.push(("atleast".into(), min));
    }
    let resolutions = parsed(&filters.resolutions, dimension);
    if !resolutions.is_empty() {
        pairs.push(("resolutions".into(), resolutions.join(",")));
    }
    let ratios = parsed(&filters.ratios, ratio);
    if !ratios.is_empty() {
        pairs.push(("ratios".into(), ratios.join(",")));
    }
    let colors = parsed(&filters.colors, color);
    if !colors.is_empty() {
        pairs.push(("colors".into(), colors.join(",")));
    }
    if sorting == "random" {
        let seed: String = filters
            .seed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect();
        if !seed.is_empty() {
            pairs.push(("seed".into(), seed));
        }
    }
    if !apikey.is_empty() {
        pairs.push(("apikey".into(), apikey));
    }
    Ok(pairs)
}

#[derive(Default)]
struct Cache {
    pages: HashMap<String, Arc<SearchPage>>,
    order: VecDeque<String>,
}

pub struct ApiClient {
    http: reqwest::Client,
    cache: Mutex<Cache>,
    slot: Mutex<Option<Instant>>,
}

impl ApiClient {
    pub fn new() -> Self {
        let http = reqwest::Client::builder()
            .user_agent(USER_AGENT)
            .timeout(Duration::from_secs(30))
            .build()
            .expect("http client");
        Self {
            http,
            cache: Mutex::new(Cache::default()),
            slot: Mutex::new(None),
        }
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    /// Cached, rate-limited Wallhaven search. Repeat pages cost nothing.
    pub async fn search(&self, filters: &Filters, page: u32) -> Result<Arc<SearchPage>, String> {
        let pairs = build_query(filters)?;
        let page = page.max(1);
        let key = format!(
            "{}&page={page}",
            pairs
                .iter()
                .map(|(k, v)| format!("{k}={v}"))
                .collect::<Vec<_>>()
                .join("&")
        );
        if let Some(hit) = self.cache.lock().unwrap().pages.get(&key) {
            return Ok(hit.clone());
        }

        self.throttle().await;
        let response = self
            .http
            .get(API)
            .query(&pairs)
            .query(&[("page", page.to_string())])
            .send()
            .await
            .map_err(|e| format!("Could not reach Wallhaven: {e}"))?;
        let status = response.status();
        let body = response
            .text()
            .await
            .map_err(|e| format!("Could not read the response: {e}"))?;

        if !status.is_success() {
            let detail = serde_json::from_str::<ApiError>(&body)
                .map(|e| e.error)
                .unwrap_or_else(|_| format!("HTTP {status}"));
            return Err(match status.as_u16() {
                401 => "Wallhaven rejected the request — check your API key".to_string(),
                429 => "Wallhaven rate limit reached — retry in a minute".to_string(),
                _ => format!("Wallhaven error: {detail}"),
            });
        }

        let parsed: ApiResponse = serde_json::from_str(&body)
            .map_err(|e| format!("Unexpected Wallhaven response: {e}"))?;
        let result = Arc::new(SearchPage {
            items: parsed.data,
            page: parsed.meta.current_page,
            last_page: parsed.meta.last_page,
            total: parsed.meta.total,
            seed: parsed.meta.seed,
        });

        let mut cache = self.cache.lock().unwrap();
        if cache.pages.len() >= CACHE_PAGES {
            if let Some(oldest) = cache.order.pop_front() {
                cache.pages.remove(&oldest);
            }
        }
        cache.pages.insert(key.clone(), result.clone());
        cache.order.push_back(key);
        Ok(result)
    }

    /// Serialize requests so bursts never trip the API rate limit.
    async fn throttle(&self) {
        let wait = {
            let mut slot = self.slot.lock().unwrap();
            let now = Instant::now();
            let current = *slot;
            let wait = current
                .filter(|at| *at > now)
                .map(|at| at - now)
                .unwrap_or(Duration::ZERO);
            *slot = Some(current.unwrap_or(now).max(now) + MIN_INTERVAL);
            wait
        };
        if !wait.is_zero() {
            tokio::time::sleep(wait).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filters() -> Filters {
        Filters {
            categories: "111".into(),
            purity: "100".into(),
            ..Filters::default()
        }
    }

    fn value<'a>(pairs: &'a [(String, String)], key: &str) -> Option<&'a str> {
        pairs
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.as_str())
    }

    #[test]
    fn defaults_are_always_sent() {
        let pairs = build_query(&filters()).unwrap();
        assert_eq!(value(&pairs, "categories"), Some("111"));
        assert_eq!(value(&pairs, "purity"), Some("100"));
        assert_eq!(value(&pairs, "sorting"), Some("date_added"));
        assert_eq!(value(&pairs, "order"), Some("desc"));
        assert_eq!(value(&pairs, "q"), None);
        assert_eq!(value(&pairs, "atleast"), None);
    }

    #[test]
    fn full_filter_set_round_trips_including_multicolors() {
        let pairs = build_query(&Filters {
            query: "  city night  ".into(),
            sorting: "toplist".into(),
            order: "asc".into(),
            top_range: "1w".into(),
            atleast: "2560x1440".into(),
            resolutions: vec!["1920x1080".into(), "1920x1080".into(), "bad".into()],
            ratios: vec!["16x9".into(), "21x9".into()],
            colors: vec!["#66CCFF".into(), "000000".into()],
            ..filters()
        })
        .unwrap();
        assert_eq!(value(&pairs, "q"), Some("city night"));
        assert_eq!(value(&pairs, "sorting"), Some("toplist"));
        assert_eq!(value(&pairs, "order"), Some("asc"));
        assert_eq!(value(&pairs, "topRange"), Some("1w"));
        assert_eq!(value(&pairs, "atleast"), Some("2560x1440"));
        assert_eq!(value(&pairs, "resolutions"), Some("1920x1080"));
        assert_eq!(value(&pairs, "ratios"), Some("16x9,21x9"));
        assert_eq!(value(&pairs, "colors"), Some("66ccff,000000"));
    }

    #[test]
    fn toplist_range_and_seed_only_apply_to_their_sorting() {
        let dated = build_query(&Filters {
            top_range: "1w".into(),
            seed: "1ZZBdV".into(),
            ..filters()
        })
        .unwrap();
        assert_eq!(value(&dated, "topRange"), None);
        assert_eq!(value(&dated, "seed"), None);

        let random = build_query(&Filters {
            sorting: "random".into(),
            seed: "1ZZBdV".into(),
            ..filters()
        })
        .unwrap();
        assert_eq!(value(&random, "seed"), Some("1ZZBdV"));
        assert_eq!(value(&random, "topRange"), None);
    }

    #[test]
    fn hot_is_its_own_sorting_without_a_top_range() {
        let pairs = build_query(&Filters {
            sorting: "hot".into(),
            top_range: "1y".into(),
            ..filters()
        })
        .unwrap();
        assert_eq!(value(&pairs, "sorting"), Some("hot"));
        assert_eq!(value(&pairs, "topRange"), None);
    }

    #[test]
    fn empty_selections_are_rejected() {
        assert!(build_query(&Filters {
            categories: "000".into(),
            ..filters()
        })
        .is_err());
        assert!(build_query(&Filters {
            purity: "000".into(),
            ..filters()
        })
        .is_err());
        assert!(build_query(&Filters {
            categories: "1".into(),
            ..filters()
        })
        .is_err());
    }

    #[test]
    fn restricted_purity_needs_a_valid_key() {
        assert!(build_query(&Filters {
            purity: "110".into(),
            ..filters()
        })
        .is_err());
        assert!(build_query(&Filters {
            purity: "110".into(),
            apikey: "short".into(),
            ..filters()
        })
        .is_err());
        let pairs = build_query(&Filters {
            purity: "111".into(),
            apikey: "0123456789abcdef0123456789abcdef".into(),
            ..filters()
        })
        .unwrap();
        assert_eq!(value(&pairs, "apikey"), Some("0123456789abcdef0123456789abcdef"));
    }
}
