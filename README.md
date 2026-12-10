# WallLoom

[![release](https://img.shields.io/github/v/release/loaf684/wall-loom?label=release)](https://github.com/loaf684/wall-loom/releases)
[![CI](https://github.com/loaf684/wall-loom/actions/workflows/ci.yml/badge.svg)](https://github.com/loaf684/wall-loom/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/loaf684/wall-loom)](LICENSE)
![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-0078D6)
![tauri](https://img.shields.io/badge/Tauri-2-24C8DB)
![rust](https://img.shields.io/badge/Rust-1.77%2B-000000)

A lightweight Windows desktop app to browse [Wallhaven](https://wallhaven.cc) and set the
desktop wallpaper. Rust + Tauri 2 shell around a plain HTML/CSS/JS UI — no bundler, no Node
build step, no runtime to install beyond the WebView2 that ships with Windows.

API calls go through Rust — rate-limited to one request per 1.4 s against Wallhaven's 45/min
limit and page-cached in memory. The webview cannot call the API itself: the CSP allows
`connect-src 'self' ipc:` only. Images are the exception, loaded straight from Wallhaven's
`th.*` / `w.*` hosts by `img-src https:`.

```text
┌ top bar ─────────────────────────────────────────────────────────────┐
│ WallLoom   [ search…            ▾ tag suggestions ]  Favorites  Downloads │
├ sidebar ─────────────┬ grid ───────────────────────────────────────────┤
│ Search              │  ┌──────┐ ┌──┐ ┌────────┐ ┌──┐                  │
│ Category / Purity   │  │16:10 │ │2:3│ │ 21:9   │ │2:3│   ← tiles keep   │
│ Sorting / Order     │  └──────┘ └──┘ └────────┘ └──┘     their own shape │
│ Resolution / Ratios │                                                    │
│ Color / API key     │  hover a tile → Set wallpaper · Save · Details     │
└─────────────────────┴────────────────────────────────────────────────────┘
```

**Contents** — [Features](#features) · [Install](#install) · [API key](#api-key) · [Keyboard](#keyboard)
· [Data on disk](#data-on-disk) · [Architecture](#architecture) · [Development](#development)
· [Releasing](#releasing) · [Notes & limits](#notes--limits) · [Licence](#licence)

## Features

**Search and filter** — every Wallhaven search parameter the app needs is in the sidebar,
grouped and collapsible:

| Group | What it sends |
|---|---|
| Search | `q` free text — `+tag`, `-tag`, `@user`, `id:<n>`, `type:png`, `like:<id>` all work |
| Category / Purity | `categories` (general/anime/people), `purity` (sfw/sketchy/nsfw) bits |
| Sorting / Order | `sorting` — date added, **hot**, relevance, random, views, favorites, toplist — plus `order` and a toplist range |
| Seed | `seed`, written back automatically for random sorting so pages do not repeat |
| Resolution | `atleast` minimum resolution, or exact `resolutions` |
| Ratios | `ratios` — the chips are `16x9`, `16x10`, `21x9`, `32x9`, `48x9`, `4x3`, `5x4`, `3x2`, `1x1`, `9x16`, `10x16`, `9x18`, `9x21`, `9x32`, `2x3`, `3x4`, `4x5`, and the **All wide** / **All portrait** presets send Wallhaven's own `landscape` / `portrait` keywords |
| Color | `colors` |
| API key | `apikey` — unlocks sketchy/nsfw and the higher rate limit |

Invalid combinations are rejected in Rust before a request is spent (`api::build_query`).

**Tiles** — a tile takes the wallpaper's own aspect ratio, so nothing is cropped into a frame
that is not its shape: a landscape fills a column at 2.35:1 / 16:9 / 3:2 / 16:10, a portrait
gets two thirds of a column at 2:3 / 3:4 / 9:16, a square 80%. Purity rides the tile border
(SFW plain, sketchy amber, NSFW red) and never colour alone — the tile's `alt` and the detail
panel spell it out.

**Apply and save** — hover a tile → *Set wallpaper*, or open the detail panel. The style
(Fill / Fit / Stretch / Center / Tile / Span) is in the toolbar and the panel. `Save to
Pictures` copies the full-resolution file to `Pictures\Wallhaven`.

**Preview** — the panel shows the tile's thumbnail at once (never a blank pane), then swaps in
the full-resolution image — the original URL for a search result, the stored file for a
download — as soon as it has decoded. A failed full-size load is retried twice with a backoff
and then reported in the panel (*Full-size image unavailable — showing the thumbnail*) instead
of silently leaving a blurry preview behind, and a load for a wallpaper you have stepped away
from can no longer overwrite the one on screen.

**Downloads** — a real view of the download folder: resolution, size, timestamp, *Set
wallpaper* (no second download), one-click *Delete*, checkboxes with **Select all** and
`Delete N files`, *Open folder*, **Change folder…** and **Use default folder**. Files
downloaded before 0.2.0 have no recorded metadata, so they are listed by file name and open
full size in the panel instead of being decoded per tile.

**Favorites** — the heart on a tile or in the panel stores the wallpaper locally, metadata
included. Wallhaven's API is read-only for favourites, so this list is device-local.

**Tags** — the detail panel lists the wallpaper's Wallhaven tags (categories included) and
each tag opens that tag's exact `id:<n>` feed; tags that name a person — `Models`, `Artists`,
`Characters`, `Fictional Characters` — wear one violet accent. Typing in the search box
suggests tag names from a cached dictionary and jumps straight to the tag on Enter.

**Back and forward** — the app mirrors its own navigation into the webview's history, so the
mouse's side buttons and `Alt`+`←` / `Alt`+`→` behave like a browser's: opening a wallpaper, a
tag click (which is a search), and switching between search, favorites and downloads are all
steps you can walk back and forward through, panel included.

**Window and updates** — size, position and maximized state are restored on launch. The
sidebar footer shows the version and whether this copy is `installed` or `portable`, checks
the signed release feed at launch, and offers *Install & restart* when a newer build exists.

## Install

Windows x64, two builds per release:

| Asset | What it is |
|---|---|
| `WallLoom_<version>_x64-setup.exe` | NSIS installer, installs **for all users** into `C:\Program Files\WallLoom` with a machine-wide uninstall entry, Start Menu entry and uninstaller. Windows shows one UAC prompt — that directory needs administrator rights. Installed copies auto-update: the updater runs the same signed installer, so an update prompts for elevation too. |
| `WallLoom_<version>_portable_x64.zip` | the same app as a single `wallloom.exe`, no install state. A portable copy cannot be replaced while it runs, so its update prompt opens the release page instead. |

Neither build needs Node.js or a Rust toolchain; both need the WebView2 runtime (present on
Windows 10/11).

### Run from source

```sh
git clone https://github.com/loaf684/wall-loom
cd wall-loom/src-tauri
cargo run               # dev window
cargo build --release   # target/release/wallloom.exe
```

The first build takes a few minutes (Tauri + wry). Requirements: Rust 1.77+ with the MSVC
toolchain, and Node.js only if you want the Tauri CLI for bundling.

## API key

A 32-character key from <https://wallhaven.cc/settings/account>, pasted into the sidebar's
*API key* field (the eye button inside the field reveals it). Without a key Wallhaven returns
SFW results only and applies a stricter rate limit; with one, sketchy/nsfw wallpapers and the
full 45 req/min apply. The key is stored per user on that device and sent only to Wallhaven.

`ui/config.js` ships with an empty `defaultApiKey` so a fresh clone never carries someone
else's key. Putting your own key there prefills it on first run — that file is tracked, so
keep that to your own clone, and rotate any key that has been pushed to a public remote.

## Keyboard

| Key | Action |
|---|---|
| `/` or `Ctrl`+`K` | focus the search box |
| `↑` / `↓` (search box) | move through tag suggestions, `Enter` opens that tag, `Esc` closes the list |
| `Enter` / `Space` on a focused tile | open the detail panel |
| `←` / `→` or `↑` / `↓` (panel) | previous / next wallpaper |
| `Esc` | close the panel; focus returns to the tile you opened |
| mouse back / forward, `Alt`+`←` / `Alt`+`→` | walk the app's history: the search a tag click came from, the panel that was open, the view you switched from |

The suggestion list follows the ARIA combobox pattern (`role="listbox"`, `aria-expanded`,
`aria-activedescendant`); the panel is a modal dialog with the background marked `inert`.

## Data on disk

| What | Where |
|---|---|
| Download folder (default) | `%LOCALAPPDATA%\com.wallloom.app\wallpapers` — *Change folder…* points it anywhere, *Use default folder* puts it back |
| Download folder setting | `%APPDATA%\com.wallloom.app\settings.json` |
| Metadata for downloaded files | `%APPDATA%\com.wallloom.app\downloads.json` |
| Tag dictionary for suggestions | `%APPDATA%\com.wallloom.app\tags.json` |
| Window size / position | `%APPDATA%\com.wallloom.app\.window-state.json` |
| Filters, style, favourites, API key | the webview's `localStorage` (`%LOCALAPPDATA%\com.wallloom.app\EBWebView`) |
| Installation | `C:\Program Files\WallLoom` (per-machine) — a portable copy keeps everything next to the exe |

The uninstaller removes the program and, only if you tick *delete app data*, the app's own
folders; your download folder is never touched. Changing the download folder never moves or
deletes files that are already there.

## Architecture

```mermaid
flowchart LR
  UI["ui/ — index.html · styles.css · app.js<br/>no bundler, restored from disk by Tauri"]
  CMD{{"Tauri commands (main.rs)"}}
  API["api.rs<br/>filter validation · 1.4 s throttle · page + tag caches"]
  TAG["tags.rs<br/>weekly sweep of the site's tag listings"]
  DL["downloads.rs<br/>folder, listing, metadata index, delete"]
  WP["wallpaper.rs<br/>SystemParametersInfoW + registry style"]
  WH[("wallhaven.cc/api/v1")]
  SITE[("wallhaven.cc/tags/*")]
  FILES[("download folder")]
  REG[("current user wallpaper settings")]

  UI -- invoke --> CMD
  CMD --> API --> WH
  CMD --> TAG --> SITE
  CMD --> DL --> FILES
  CMD --> WP --> REG
```

| Path | Responsibility |
|---|---|
| `src-tauri/src/api.rs` | Wallhaven client: filter validation and query building, 1.4 s request throttle, LRU page cache, per-wallpaper tag fetch |
| `src-tauri/src/wallpaper.rs` | download, registry style (`WallpaperStyle` / `TileWallpaper`), `SystemParametersInfoW(SPI_SETDESKWALLPAPER)` |
| `src-tauri/src/downloads.rs` | download folder (configurable, resettable, path guards), on-disk listing, metadata index, delete/reveal, copy out |
| `src-tauri/src/tags.rs` | tag dictionary: 13 listing pages swept once a week, merged with everything the API reports, cached in `tags.json` |
| `src-tauri/src/main.rs` | the command surface: `search`, `wallpaper_tags`, `tag_dictionary`, `apply_wallpaper`, `apply_download`, `save_wallpaper`, `downloads_*`, `open_url`, `app_version`, `build_kind` |
| `src-tauri/capabilities/` | window permissions — core defaults, `updater:default`, `dialog:allow-open` (nothing else) |
| `ui/` | `index.html`, `styles.css`, `app.js`, `config.js`; no build step, edited directly |
| `ui/fonts/` | Fira Sans / Fira Code latin subsets (SIL OFL, licence files included) |
| `src-tauri/icons/` | app icon set — 1024 px master, 32/128/256 px PNGs, multi-resolution ICO |

## Development

```sh
cd src-tauri
cargo test                              # 15 unit tests
cargo fmt --check
cargo clippy --all-targets -- -D warnings
```

These are the three checks CI runs (`.github/workflows/ci.yml`) on every push, plus
`node --check ui/app.js` for the UI. `cargo test` covers query building, purity/API-key gating,
the style registry values, the download-folder path guards and tag-listing parsing.

```sh
node --check ui/app.js   # the UI has no build step; this is the syntax check
```

The UI is one plain JavaScript file (`ui/app.js`) that `ui/index.html` loads directly — no
bundler, no transpiler, no module graph. Tauri embeds `ui/` into the binary at build time, so a
UI change needs a rebuild; there is no hot reload unless you point `build.devUrl` at a dev
server.

## Releasing

Updates are signature-verified: a release is only installable if it was signed with the
private key matching `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. That keypair
cannot be replaced later without breaking updates for installed copies — keep
`%USERPROFILE%\.tauri\wallloom.key` safe and never commit it.

```sh
# 1. bump the version in src-tauri/tauri.conf.json and src-tauri/Cargo.toml
# 2. build the installer, signed
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/wallloom.key)"   # or the key file path
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
npx @tauri-apps/cli@2 build --bundles nsis
# 3. zip the bare exe for the portable build
cd src-tauri/target/release && zip WallLoom_<version>_portable_x64.zip wallloom.exe
```

The update feed needs all three assets. The signature is copied *into* `latest.json`, so the
`.sig` file stays local — uploading it would be dead weight:

| Asset | Purpose |
|---|---|
| `WallLoom_<version>_x64-setup.exe` | installer; also the artifact the updater downloads |
| `WallLoom_<version>_portable_x64.zip` | portable build, manual updates |
| `latest.json` | `version`, `notes`, `pub_date` and `platforms["windows-x86_64"].{signature,url}`; the version must be the highest published one |

Feed URL: `https://github.com/loaf684/wall-loom/releases/latest/download/latest.json` (baked in
at build time — a fork needs its own build). GitHub's CDN caches that path for a few minutes
after a publish, so a check immediately after uploading may still see the previous version.

## Notes & limits

- `hot` is an undocumented Wallhaven sorting value the endpoint honours distinctly from
  toplist; if a deployment ignores it, results fall back to date added.
- Only `w.wallhaven.cc` / `th.wallhaven.cc` downloads and `wallhaven.cc` links are allowed.
- Wallhaven's `small` / `lg` thumbnails are 16:9 crops of the wallpaper, so tiles load
  `thumbs.original` (aspect-correct, ~300 px on its long side) instead — correct framing rather
  than maximum sharpness; the detail panel fetches the full-resolution image.
- The tag dictionary is scraped from Wallhaven's public tag listings because the API has no tag
  search (`/api/v1/tags` is a 404). 13 pages, once a week, and a failed sweep simply leaves the
  search box as it was.
- Local previews use Tauri's asset protocol, scoped at runtime to the download folder only.
- The installer is per-machine, so the in-app updater asks for administrator rights each time.
- Linux and macOS builds compile; setting the wallpaper returns "only supported on Windows".

## Licence

[MIT](LICENSE) for this repository's code. Third-party: Tauri and its plugins are
MIT/Apache-2.0, Fira Sans and Fira Code are SIL OFL (licence files in `ui/fonts/`), and no
Wallhaven content is bundled — every wallpaper stays on Wallhaven's servers or in your own
download folder.
