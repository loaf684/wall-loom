# Changelog

Every entry is a published release; the matching signed artifacts and `latest.json` are on the
[releases page](https://github.com/loaf684/wall-loom/releases). Older installs update themselves
from that feed, so a version is only ever added here once it is signed and uploaded.

## 0.8.9 — 2026-12-10

- The detail preview can no longer end up stuck on the 432 px thumbnail: the full-resolution
  image is loaded in a detached element gated by a per-open token, so a failed or superseded
  load from a wallpaper you stepped away from cannot downgrade the one on screen — that is what
  made some previews render soft.
- The thumbnail appears immediately and the full image swaps in when decoded, so the pane is
  never blank while a multi-megabyte original loads.
- A genuinely unreachable full-size image is retried twice with a backoff, then reported:
  *Full-size image unavailable — showing the thumbnail*.

## 0.8.8 — 2026-12-10

- The mouse's back/forward side buttons (and `Alt`+`←` / `Alt`+`→`) navigate the app: opening
  a wallpaper, clicking a tag — a tag click is a search — and switching views are steps you can
  walk back and forward through, with the panel reopening where it was. Implemented through the
  webview's own history, because WebView2 turns the side buttons into history navigation itself
  (and the page also receives mouse events for them, so a second handler would double-step).

## 0.8.7 — 2026-12-10

- Every tile takes the wallpaper's own aspect ratio, landscape included: a 2.35:1 or 3:2
  wallpaper is no longer cropped into a 16:10 box. Only the width stays per orientation
  (landscape a column, portrait two thirds of one, square 80%).
- All tiles load Wallhaven's aspect-correct `thumbs.original` instead of the 16:9-cropped `lg`,
  so an own-shape tile shows the whole image rather than a zoomed detail.

## 0.8.6 — 2026-12-10

- Portrait tiles stop being zoomed: they use `thumbs.original` (the real aspect) instead of
  `lg`, which is a 16:9 crop of the wallpaper.

## 0.8.4 — 2026-12-10

- Portrait tiles take two thirds of a column, so a 2:3 tile no longer stands 1.6× as tall as
  its landscape neighbour and swamps the row; tiles are centred against a taller neighbour.

## 0.8.3 — 2026-12-10

- Portrait and square wallpapers get tiles in their own shape instead of every tile being a
  fixed 16:10 box.

## 0.8.2 — 2026-12-10

- **All wide / All portrait** now send Wallhaven's own `landscape` / `portrait` keywords. The
  presets previously picked the named wide ratios, and because Wallhaven ANDs its keyword with
  named ratios, a 3:2 wallpaper could never match — a tag with 327 wallpapers returned 3.
- Ratio chips gained `3x2`, `2x3`, `48x9` and `9x18`; a filter set saved by an older build
  migrates to the keyword; clicking one ratio inside an active preset turns the preset off
  instead of intersecting with it.
- The violet person-tag accent no longer covers Wallhaven's `People` category (poses and body
  attributes); it marks `Models`, `Artists`, `Characters` and `Fictional Characters` only.

## 0.8.0 — 2026-12-10

- Tag suggestions under the search box: type a tag name, ↑/↓ and Enter (or a click) to open
  that tag's `id:<n>` feed. Wallhaven's API has no tag search, so the names come from a weekly
  sweep of the site's public tag listings plus every tag the API has reported.
- Tags that name a person get one violet accent, in the panel chips and in the suggestion list.

## 0.7.0 — 2026-12-09

- The detail panel lists every Wallhaven tag of the wallpaper; clicking one runs that tag's
  exact `id:<n>` search, and the filter note shows the resolved tag name.
- The API-key reveal button moved inside its input.

## 0.6.0 — 2026-12-09

- The installer is per-machine: it installs for all users into `C:\Program Files\WallLoom` with
  a machine-wide uninstall entry. Windows prompts for administrator rights at install time and
  on each in-app update — the cost of an all-users install.

## 0.5.0 — 2026-12-09

- The detail preview renders the full-resolution image (the original URL for a search result,
  the stored file for a download) with a fallback to the thumbnail; the *Load full size* button
  is gone, because the preview never reached the full image before.

## 0.4.0 — 2026-12-09

- **Use default folder** in the Downloads bar: clears the stored folder and points downloads
  back at the app's own directory. Nothing already downloaded is moved or deleted.

## 0.3.0 — 2026-12-09

- Downloads: per-tile checkboxes, **Select all**, a live selection count, one-click delete
  (single file or `Delete N files`), and the per-tile *show in Explorer* button removed in
  favour of the folder bar's *Open folder*.
- The detail panel's previous/next controls are chevrons; `←`/`→` still step.
- Window size, position and maximized state are restored on launch.
- Fixed: the download-folder command accepted a drive-relative path (`C:Wallpapers`) and
  silently created a folder next to the app.

## 0.2.0 — 2026-12-09

- New Downloads view: the real contents of the download folder with resolution, size and
  timestamp, *Set wallpaper* without a second download, delete, *Open folder*, and
  **Change folder…** with the native picker.
- The standalone `.sig` release asset was dropped — the signature travels inside `latest.json`.
- Fixed: duplicate update toasts, a full-size decode per legacy download tile, a fabricated
  Wallhaven link for file names that are not ids.

## 0.1.0 — 2026-12-09

- First release: Wallhaven search with the full filter set (categories, purity, sorting, order,
  toplist range, seed, resolution, ratios, colour, API key), a detail panel, favourites, apply
  styles (fill/fit/stretch/center/tile/span), *Save to Pictures*, and signed auto-updates.
- Published as an NSIS installer (per-user at the time) and a portable zip.
