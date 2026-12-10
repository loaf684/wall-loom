# WallLoom

Lightweight Windows desktop app to browse [Wallhaven](https://wallhaven.cc) and set the desktop
wallpaper. Rust + Tauri 2 shell, no Node.js build step — the UI is plain HTML/CSS/JS shipped
as-is, and every network call goes through the Rust side (rate-limited, page-cached).

Repository: <https://github.com/loaf684/wall-loom>

## Install

Two builds are published for every release (Windows x64):

- **`WallLoom_<version>_x64-setup.exe`** — NSIS installer, installs **for all users** into
  `C:\Program Files\WallLoom` (`bundle.windows.nsis.installMode: "perMachine"`). Windows shows
  a UAC prompt once: that directory and the machine-wide uninstall entry need administrator
  rights. Adds a Start Menu entry and an uninstaller. Installed copies **auto-update**: the app
  checks the release feed at launch and offers *Install & restart* when a signed newer build
  exists; the update runs the same installer, so it prompts for elevation as well.
- **`WallLoom_<version>_portable_x64.zip`** — the same app as a single exe, no install
  state. A portable copy cannot be replaced while it runs, so its update prompt opens the
  release page instead of installing over itself.

Neither build needs Node.js or a Rust toolchain; both need the WebView2 runtime (present on
Windows 10/11).

## Run from source

```sh
git clone https://github.com/loaf684/wall-loom
cd wall-loom/src-tauri
cargo run              # debug window
cargo build --release  # target/release/wallloom.exe
```

First build takes a few minutes (Tauri + wry). Nothing else to install besides a Rust
toolchain with the MSVC linker and the WebView2 runtime.

Building the installer instead of the bare exe:

```sh
# from the repository root
npx @tauri-apps/cli@2 build --bundles nsis
```

## Use

- **Filters** (sidebar, collapsible groups): search text, category bits, purity, sorting/order,
  toplist range, random seed, minimum resolution, exact resolutions, aspect ratios, color match,
  API key. The ratio chips are Wallhaven's named ratios (`16x9` … `3x2`, `2x3`); the **All wide**
  / **All portrait** presets send Wallhaven's own `landscape` / `portrait` keywords, exactly like
  the checkboxes on wallhaven.cc — the named wide ratios alone drop most landscape wallpapers
  (a 3:2 image is wide, but `3x2` has to be selected for that).
- **Favorites**: the heart on a tile (or in the detail panel) stores that wallpaper locally,
  metadata included; **Favorites** in the top bar browses them without a network request.
  Wallhaven's API is read-only for favourites, so this list is device-local.
- **Downloads**: every file the app fetches lands in the download folder shown at the top of
  this view (`%LOCALAPPDATA%\com.wallloom.app\wallpapers` by default, **Change folder…** picks
  another one with the native dialog, **Use default folder** puts it back — files already
  downloaded are never moved or deleted by either). Each tile shows the file's resolution,
  size and timestamp, with *Set wallpaper* (no second download) and a one-click *Delete*;
  **Select all** and the per-tile checkboxes delete any number of files in one action
  (`Delete N files`).
  *Open folder* reveals the download folder in Explorer. Files downloaded before this version
  have no recorded metadata, so they are listed by file name and open full size in the detail
  panel; everything downloaded from now on shows a real thumbnail. The setting and the
  metadata index live in `%APPDATA%\com.wallloom.app\settings.json` and `downloads.json`.
- **Tiles**: a tile takes the shape of its wallpaper — landscape stays the 16:10 box, a portrait
  wallpaper gets a tile two thirds as wide as a column in the wallpaper's own ratio, a square one
  a square tile at 80%, each centred in its cell so a tall tile does not swamp the row. Portrait
  tiles load Wallhaven's `thumbs.original` rather than the `lg` thumbnail: `small`/`lg` are 16:9
  crops of the wallpaper and would zoom a portrait, while `original` keeps the real aspect.
- **Sorting**: date added, **hot**, relevance, random, views, favorites, toplist (with range).
- **Apply**: pick a thumbnail → `Set wallpaper`, or hover the card. The apply style
  (Fill/Fit/Stretch/Center/Tile/Span) is in the toolbar and in the detail panel. The detail
  panel renders the full-resolution image itself (the original for a Wallhaven result, the
  stored file for a download), falling back to the thumbnail if that load fails.
- **Tags**: the detail panel lists the wallpaper's Wallhaven tags — search listings carry none,
  so it is one cached `api/v1/w/{id}` request per wallpaper. Clicking a tag runs that tag's
  exact `id:<n>` search (the same query wallhaven.cc's own tag pages use), and the filter note
  shows the resolved tag name instead of the raw query.
- **Search suggestions**: typing a tag name in the search box lists matching tags (name and
  category); Enter on the highlighted one — or a click — jumps straight to that tag's `id:<n>`
  feed. Wallhaven's API has no tag search (`/api/v1/tags` is a 404), so the names come from a
  cached sweep of the site's public tag listings (13 pages, refreshed weekly into
  `%APPDATA%\com.wallloom.app\tags.json`) plus every tag the API has already returned for a
  wallpaper. If the sweep fails the box stays a plain search field. Tags that name a person
  (Wallhaven's `Models`, `Artists`, `Characters`, `Fictional Characters` categories — not
  `People`, which holds poses and body attributes) get one violet accent; the tag's own
  category decides it, never the wallpaper's purity. A listing page only knows the coarse
  category, so tags the API has returned are upgraded to the real one as they are seen.
- `Save to Pictures` copies the full-resolution file to `Pictures\Wallhaven`, from the
  network or from an existing download.
- Filters, style, panel state and API key persist locally (`localStorage`).
- **Updates** (sidebar footer): shows the running version and whether this copy is
  `installed` or `portable`, checks the release feed at launch, and offers
  *Install & restart* when a signed newer build exists. The check is silent and never blocks
  the app when the network is down.
- Keyboard: `/` or `Ctrl+K` focuses search, `↑`/`↓` (or `←`/`→`) move through wallpapers in the
  detail panel, `Esc` closes it, and focus returns to the thumbnail you opened it from.
- The window size, position and maximized state are restored on the next launch
  (`%APPDATA%\com.wallloom.app\.window-state.json`).

**API key**: 32-character key from `https://wallhaven.cc/settings/account`. Paste it into the
API key field in the sidebar — it is remembered on that device. Without a key Wallhaven
returns SFW results only and applies a stricter rate limit; the app keeps a 1.4 s gap between
calls and caches pages in memory to stay under 45 req/min.

`ui/config.js` ships with an empty `defaultApiKey` so a fresh copy never carries someone
else's key. Put your own key there if you want it prefilled on first run — it is tracked by
this repository, so keep that to your own clone and never commit a real one. A key that has
ever reached a public remote should be rotated at
<https://wallhaven.cc/settings/account>.

## Design system

Visual direction was derived with the `ui-ux-pro-max` skill (run from a checkout of that
skill, not from this repository), querying for a dense desktop utility dashboard:

```
"dense desktop utility dashboard dark interface" --design-system --variance 2 --motion 2 --density 8
```

Resolved pattern **App Shell (Sidebar + Filterable Data + Detail Panel)** and style
**Minimalism & Swiss Style**: dark neutral palette with a single green accent, Fira Code
headings/badges over Fira Sans body (latin subsets bundled in `ui/fonts`, OFL-licensed),
minimal radii/shadows, motion tokens (150/220/320 ms, exits shorter than entrances),
`prefers-reduced-motion` support, 2 px focus rings on every control, and measured contrast
(see the header of `ui/styles.css` for the ratios).

## Icon

The app icon is the WallLoom mark: a W cut out of a green-to-teal woven tile. Sources live in
`src-tauri/icons` (`icon.png` 1024 px master, `32x32.png`, `128x128.png`, `128x128@2x.png`,
multi-resolution `icon.ico` with 16–256 px). The in-app top-bar logo is the same geometry as
inline SVG in `ui/index.html`.

## Layout

```
src-tauri/src/api.rs        Wallhaven client: filter validation, query building, page/tag caches, throttle
src-tauri/src/wallpaper.rs  download + registry style (WallpaperStyle/TileWallpaper) + SystemParametersInfoW
src-tauri/src/downloads.rs  download folder (configurable + resettable), on-disk listing, delete/reveal, metadata index
src-tauri/src/tags.rs       tag suggestions: weekly sweep of the site's tag listings, cached in tags.json
src-tauri/src/main.rs       Tauri commands: search, wallpaper_tags, tag_dictionary, apply_wallpaper, apply_download,
                            save_wallpaper, downloads_*, open_url, app_version, build_kind
src-tauri/capabilities/     window permissions (core defaults + updater + dialog)
src-tauri/icons/            app icon set (PNG + ICO)
ui/                         index.html, styles.css, app.js, config.js (no bundler)
ui/fonts/                   Fira Sans / Fira Code latin subsets + SIL OFL licenses
```

`cargo test` covers the filter→query mapping, purity/API-key gating, the style registry
values and the download-folder path guards.

## Releasing

Updates are signature-verified, so a release is only installable by the app if it was signed
with the private key that matches `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
That keypair cannot be replaced later without breaking updates for installed copies — keep
`%USERPROFILE%\.tauri\wallloom.key` safe (and never commit it; it is not in this repository).

```sh
# 1. bump the version in src-tauri/tauri.conf.json and src-tauri/Cargo.toml
# 2. build the installer, signed
export TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/wallloom.key)"   # or the key file path
export TAURI_SIGNING_PRIVATE_KEY_PASSWORD=""
npx @tauri-apps/cli@2 build --bundles nsis
# 3. zip the bare exe for the portable build
cd src-tauri/target/release && zip WallLoom_<version>_portable_x64.zip wallloom.exe
```

Release assets — the update feed needs all three, and the signature is copied *into*
`latest.json` (the `.sig` file itself stays local, uploading it would be dead weight):

| Asset | Purpose |
|---|---|
| `WallLoom_<version>_x64-setup.exe` | installer; also the artifact the updater downloads |
| `WallLoom_<version>_portable_x64.zip` | portable build, manual updates |
| `latest.json` | `version` + `platforms["windows-x86_64"].{signature,url}`; the version must be higher than the running one |

## Notes

- `hot` is an undocumented sorting value that the endpoint honours distinctly from toplist;
  if a deployment ignores it, results fall back to date added.
- Only `w.wallhaven.cc` / `th.wallhaven.cc` downloads and `wallhaven.cc` links are allowed.
- Local previews in the Downloads view are served through Tauri's asset protocol, scoped at
  runtime to the chosen download folder only.
- Linux/macOS builds compile; setting the wallpaper returns "only supported on Windows".