"use strict";

const { invoke } = window.__TAURI__.core;

const RESOLUTIONS = [
  "1280x720",
  "1366x768",
  "1600x900",
  "1920x1080",
  "1920x1200",
  "2560x1440",
  "3440x1440",
  "3840x2160",
];

// Ratio presets: every landscape and every portrait ratio Wallhaven accepts.
const RATIO_GROUPS = {
  wide: ["16x9", "16x10", "21x9", "32x9", "48x9", "4x3", "5x4", "3x2"],
  portrait: ["9x16", "10x16", "9x18", "9x21", "9x32", "2x3", "3x4", "4x5"],
};

/** Wallhaven's own presets are keyword filters, not a list of ratios: `landscape` also
 *  covers wide ratios its picker does not name, and it is what wallhaven.cc's "All Wide"
 *  checkbox sends. Sending only the named ratios drops most landscape wallpapers. */
const RATIO_PRESETS = { wide: "landscape", portrait: "portrait" };

/** What the presets selected before 0.8.2, so a saved filter set keeps its meaning. */
const LEGACY_RATIO_GROUPS = {
  wide: ["16x9", "16x10", "21x9", "32x9", "4x3", "5x4"],
  portrait: ["9x16", "10x16", "9x21", "9x32", "3x4", "4x5"],
};

const SQUARE_RATIOS = ["1x1"];

const RATIOS = [...RATIO_GROUPS.wide, ...SQUARE_RATIOS, ...RATIO_GROUPS.portrait];

const SWATCHES = [
  "#000000",
  "#ffffff",
  "#94a3b8",
  "#ef4444",
  "#f59e0b",
  "#22c55e",
  "#06b6d4",
  "#3b82f6",
  "#a855f7",
  "#ec4899",
];

const KEYS = {
  filters: "wall.filters.v1",
  style: "wall.style.v1",
  key: "wall.apikey.v1",
  groups: "wall.groups.v1",
  favorites: "wall.favorites.v1",
};

const CATEGORY_IDS = ["cat-general", "cat-anime", "cat-people"];
const PURITY_IDS = ["pur-sfw", "pur-sketchy", "pur-nsfw"];
const GROUPS = [
  "grp-category",
  "grp-purity",
  "grp-sort",
  "grp-min",
  "grp-exact",
  "grp-ratio",
  "grp-color",
  "grp-key",
];

const SVG_NS = "http://www.w3.org/2000/svg";
const $ = (id) => document.getElementById(id);

const state = {
  items: [],
  page: 0,
  lastPage: 1,
  total: 0,
  generation: 0,
  running: 0,
  selected: { resolutions: new Set(), ratios: new Set(), colors: new Set() },
  view: "search",
  favorites: new Map(),
  downloads: [],
  downloadDir: "",
  defaultDownloadDir: "",
  selection: new Set(),
  modalIndex: -1,
  modalOpener: null,
  closeTimer: 0,
  // The tag an `id:<n>` search resolved to, and the query it came from.
  tag: "",
  tagQuery: "",
  // Tags are immutable per wallpaper, so one fetch per id is enough.
  tags: new Map(),
  tagToken: 0,
  // Which panel preview is allowed to paint: stale loads are dropped by token.
  previewToken: 0,
  // Search-box tag suggestions: the dictionary, and the open listbox state.
  tagBook: null,
  tagBookPending: false,
  suggest: { items: [], active: -1 },
};

/* ---------------- helpers ---------------- */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(label, className) {
  const node = el("button", className, label);
  node.type = "button";
  return node;
}

function icon(name, extra = "") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", `icon ${extra}`.trim());
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#${name}`);
  svg.append(use);
  return svg;
}

function reducedMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Short form for tile stats: 942 -> "942", 1234 -> "1.2k", 1234567 -> "1.2M". */
function compactCount(n) {
  if (n < 1000) return String(n);
  const [v, suffix] = n < 1e6 ? [n / 1e3, "k"] : [n / 1e6, "M"];
  return `${v < 10 ? v.toFixed(1).replace(/\.0$/, "") : Math.round(v)}${suffix}`;
}

/** Announce to screen readers without moving focus (WCAG 4.1.3). */
function announce(message) {
  $("live").textContent = message;
}

/**
 * Success/info toasts auto-dismiss inside the 3-5s band; errors stay until dismissed,
 * because a picker that loses its API-key error keeps failing silently. `sticky` keeps an
 * interactive toast (update prompts) on screen until the user acts on it.
 */
function toast(message, kind = "ok", options = {}) {
  const node = el("div", `toast toast-${kind}`);
  const text = el("span", "toast-text", message);
  const close = button("", "btn btn-icon btn-ghost toast-close");
  close.setAttribute("aria-label", "Dismiss message");
  close.append(icon("i-x", "icon-sm"));
  close.addEventListener("click", () => node.remove());
  const handle = { node, text, close, action: null };
  node.append(icon(kind === "err" ? "i-alert" : "i-check"), text);
  if (options.action) {
    const action = button(options.action.label, "btn btn-sm toast-action");
    action.addEventListener("click", () => options.action.run(handle));
    handle.action = action;
    node.append(action);
  }
  node.append(close);
  $("toasts").append(node);
  if (kind !== "err" && !options.sticky) setTimeout(() => node.remove(), 4200);
  return handle;
}

/* ---------------- updates ---------------- */

const RELEASES_URL = "https://github.com/loaf684/wall-loom/releases/latest";

const updater = { checking: false, installed: false, pending: null, loud: false, toast: null };

async function initUpdater() {
  try {
    $("app-version").textContent = await invoke("app_version");
  } catch {
    $("app-version").textContent = "unknown";
  }
  try {
    updater.installed = (await invoke("build_kind")) === "installed";
  } catch {
    updater.installed = false;
  }
  $("build-kind").textContent = updater.installed ? "installed" : "portable";
  $("btn-update").title = updater.installed
    ? "Updates install over this copy and restart the app"
    : "Portable build — updates open the release page";
  // Quiet launch check: the app must stay usable when the network or the release feed is down.
  setTimeout(() => checkForUpdate({ quiet: true }), 2500);
}

async function checkForUpdate({ quiet = false } = {}) {
  const label = $("update-label");
  const idle = updater.pending ? `Update to ${updater.pending.version}` : "Check for updates";
  // A click while the launch check is in flight must still get an answer out of it.
  updater.loud = updater.loud || !quiet;
  if (!quiet) label.textContent = "Checking…";
  if (updater.checking) return;
  updater.checking = true;
  try {
    const meta = await invoke("plugin:updater|check", { timeout: 20000 });
    if (!meta) {
      updater.pending = null;
      label.textContent = "Check for updates";
      if (updater.loud) toast(`WallLoom ${$("app-version").textContent} is up to date`);
      return;
    }
    updater.pending = meta;
    label.textContent = `Update to ${meta.version}`;
    announce(`WallLoom ${meta.version} is available`);
    const note = String(meta.body || "").trim().split("\n")[0];
    const message = note
      ? `WallLoom ${meta.version} is available — ${note}`
      : `WallLoom ${meta.version} is available`;
    // The launch check and a manual check can both find the same update: one invitation.
    if (updater.toast && updater.toast.node.isConnected) {
      updater.toast.text.textContent = message;
    } else {
      updater.toast = toast(message, "ok", {
        sticky: true,
        action: { label: updater.installed ? "Install & restart" : "Download", run: installUpdate },
      });
    }
  } catch (error) {
    label.textContent = idle;
    if (updater.loud) toast(String(error), "err");
  } finally {
    updater.checking = false;
    updater.loud = false;
  }
}

/**
 * Installed copies hand the downloaded bundle to the NSIS installer, which replaces the
 * files and restarts the app; portable copies cannot be replaced in place, so they open
 * the release page instead of installing a second copy on the machine.
 */
function installUpdate(handle) {
  const meta = updater.pending;
  if (!meta) return;
  if (!updater.installed) {
    handle.node.remove();
    invoke("open_url", { url: RELEASES_URL }).catch((error) => toast(String(error), "err"));
    return;
  }
  const { action } = handle;
  action.disabled = true;
  action.hidden = true;
  handle.text.textContent = `Downloading WallLoom ${meta.version}…`;
  let received = 0;
  let total = 0;
  const channel = new window.__TAURI__.core.Channel();
  channel.onmessage = ({ event, data }) => {
    if (event === "Started") {
      total = data.contentLength || 0;
    } else if (event === "Progress") {
      received += data.chunkLength;
      if (total) {
        const percent = Math.round((received / total) * 100);
        handle.text.textContent = `Downloading WallLoom ${meta.version} — ${percent}%`;
      }
    } else if (event === "Finished") {
      handle.text.textContent = `Installing WallLoom ${meta.version} — the app restarts by itself`;
    }
  };
  invoke("plugin:updater|download_and_install", {
    rid: meta.rid,
    onEvent: channel,
    restartAfterInstall: true,
  }).catch((error) => {
    handle.node.classList.add("toast-err");
    handle.text.textContent = `Could not update to ${meta.version}`;
    toast(String(error), "err");
  });
}

function formatBytes(bytes) {
  if (!bytes) return "—";
  const mb = bytes / 1048576;
  return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${mb.toFixed(1)} MB`;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = el("textarea");
    box.value = text;
    document.body.append(box);
    box.select();
    const ok = document.execCommand("copy");
    box.remove();
    return ok;
  }
}

/** Disable a button for the duration of a request and expose busy state (2.5.x / 4.1.3). */
function setButtonBusy(node, busy, label) {
  if (!node) return;
  node.disabled = busy;
  node.setAttribute("aria-busy", String(busy));
  const text = node.querySelector("span");
  if (text && label) text.textContent = busy ? label.busy : label.idle;
}

/* ---------------- filter state ---------------- */

/** Which preset group a named ratio belongs to, if any. */
function ratioGroupOf(value) {
  return Object.keys(RATIO_GROUPS).find((name) => RATIO_GROUPS[name].includes(value));
}

/** The ratios to send. Wallhaven ANDs its keywords with named ratios, so an active preset
 *  is sent on its own — its chips are lit to show what the keyword covers. */
function selectedRatios() {
  const out = new Set(state.selected.ratios);
  for (const [name, keyword] of Object.entries(RATIO_PRESETS)) {
    if (!out.has(keyword)) continue;
    for (const value of RATIO_GROUPS[name]) out.delete(value);
  }
  return [...out];
}

function bits(ids) {
  return ids.map((id) => ($(id).checked ? "1" : "0")).join("");
}

function readFilters() {
  const choice = $("atleast").value;
  const atleast = choice === "custom" ? $("atleast-custom").value.trim() : choice;
  const colors = [...state.selected.colors].map((hex) => hex.replace("#", ""));
  if ($("color-on").checked) {
    const picked = $("color").value.replace("#", "");
    if (!colors.includes(picked)) colors.unshift(picked);
  }
  return {
    query: $("q").value.trim(),
    categories: bits(CATEGORY_IDS),
    purity: bits(PURITY_IDS),
    sorting: $("sorting").value,
    order: $("order").value,
    topRange: $("toprange").value,
    atleast,
    resolutions: [...state.selected.resolutions],
    ratios: selectedRatios(),
    colors,
    seed: $("seed").value.trim(),
    apikey: $("apikey").value.trim(),
  };
}

function describe(filters, tag = "") {
  const parts = [];
  if (tag) parts.push(`tag “${tag}”`);
  else if (filters.query) parts.push(`“${filters.query}”`);
  if (filters.categories !== "111") {
    const names = ["general", "anime", "people"].filter((_, i) => filters.categories[i] === "1");
    parts.push(names.join("/"));
  }
  if (filters.purity !== "100") parts.push(`purity ${filters.purity}`);
  if (filters.sorting !== "date_added" || filters.order !== "desc") {
    parts.push(`${filters.sorting} ${filters.order}`);
  }
  if (filters.sorting === "toplist") parts.push(filters.topRange);
  if (filters.atleast) parts.push(`≥ ${filters.atleast}`);
  if (filters.resolutions.length) parts.push(filters.resolutions.join(" / "));
  if (filters.ratios.length) {
    const presets = Object.keys(RATIO_PRESETS).filter((name) => filters.ratios.includes(RATIO_PRESETS[name]));
    const wide = RATIO_GROUPS.wide;
    const portrait = RATIO_GROUPS.portrait;
    const wideAll = wide.every((value) => filters.ratios.includes(value));
    const portraitAll = portrait.every((value) => filters.ratios.includes(value));
    if (presets.length === 2) {
      parts.push("wide + portrait");
    } else if (presets.length === 1) {
      parts.push(presets[0]);
    } else if (wideAll && portraitAll && filters.ratios.length === wide.length + portrait.length) {
      parts.push("wide + portrait");
    } else if (wideAll && filters.ratios.length === wide.length) {
      parts.push("wide");
    } else if (portraitAll && filters.ratios.length === portrait.length) {
      parts.push("portrait");
    } else {
      parts.push(filters.ratios.join(" / "));
    }
  }
  if (filters.colors.length) parts.push(filters.colors.map((c) => `#${c}`).join(" "));
  if (filters.seed) parts.push(`seed ${filters.seed}`);
  return parts.join(" · ");
}

/** The resolved tag name, but only while the query it came from is still the one on screen. */
function tagLabel(filters) {
  return state.tag && filters.query === state.tagQuery ? state.tag : "";
}

/* ---------------- rendering ---------------- */

function resetGrid() {
  const grid = $("grid");
  grid.replaceChildren();
  $("empty").hidden = true;
  $("loadmore").hidden = true;
  for (let i = 0; i < 12; i += 1) {
    const skeleton = el("article", "card skeleton");
    skeleton.setAttribute("aria-hidden", "true");
    grid.append(skeleton);
  }
}

/** The shape of a tile. Wallpapers are not all landscape, and a fixed 16:10 box crops
 *  portrait art to a sliver, so each tile follows its own wallpaper. */
function orientationOf(wallpaper) {
  const [rw, rh] = String(wallpaper.resolution || "").split("x").map(Number);
  const w = Number(wallpaper.dimension_x) || rw;
  const h = Number(wallpaper.dimension_y) || rh;
  const ratio = w && h ? w / h : Number(wallpaper.ratio);
  if (!Number.isFinite(ratio) || !ratio) return "landscape";
  if (Math.abs(ratio - 1) < 0.05) return "square";
  return ratio < 1 ? "portrait" : "landscape";
}

/** Wallhaven's `small` and `lg` thumbnails are 16:9 crops of the wallpaper; `original`
 *  keeps the real aspect (a 3500x4950 portrait comes back as 212x300, a 3840x2160 landscape
 *  as 300x169), so it is the only source that shows a tile uncropped — which matters now
 *  that every tile takes its wallpaper's own shape. */
function tileSource(wallpaper) {
  // A local download's `original` is the full-size file on disk; its recorded thumbnail is
  // the tile source, and decoding a 7 MB image per tile is what this view avoids.
  if (wallpaper.local) return wallpaper.thumbs.large;
  return wallpaper.thumbs.original || wallpaper.thumbs.large;
}

/** The wallpaper's own aspect ratio as a CSS value: a portrait tile follows it exactly, so
 *  a 3:4 wallpaper is not cropped into a 2:3 frame. */
function tileRatio(wallpaper) {
  const [rw, rh] = String(wallpaper.resolution || "").split("x").map(Number);
  const w = Number(wallpaper.dimension_x) || rw;
  const h = Number(wallpaper.dimension_y) || rh;
  return w && h ? `${w} / ${h}` : "";
}

function cardFor(wallpaper, index, position) {
  const card = el("article", "card");
  card.dataset.purity = wallpaper.purity;
  card.dataset.orientation = orientationOf(wallpaper);
  const ratio = tileRatio(wallpaper);
  if (ratio) card.style.setProperty("--tile-ratio", ratio);
  card.tabIndex = 0;
  card.style.setProperty("--stagger", String(position));

  const img = el("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = `${wallpaper.category} wallpaper ${wallpaper.id}, ${wallpaper.resolution}, ${wallpaper.purity}`;
  img.src = tileSource(wallpaper);
  img.addEventListener(
    "error",
    () => {
      img.src = wallpaper.thumbs.small;
    },
    { once: true }
  );

  // Wallhaven's own favorite count for this wallpaper (not the local Favorites list).
  const favStat = el("span", "badge badge-fav");
  favStat.append(icon("i-heart", "badge-heart"), el("span", null, compactCount(wallpaper.favorites)));
  const favStatLabel = `${wallpaper.favorites.toLocaleString()} favorites on Wallhaven`;
  favStat.setAttribute("role", "img");
  favStat.setAttribute("aria-label", favStatLabel);
  favStat.title = favStatLabel;

  // Purity rides the card border (see .card[data-purity]); the tile shows favorites + resolution.
  const badges = el("div", "badges");
  badges.append(favStat, el("span", "badge", wallpaper.resolution));

  const overlay = el("div", "overlay");
  const applyBtn = button("", "btn btn-primary btn-sm");
  applyBtn.append(icon("i-check", "icon-sm"), el("span", null, "Set wallpaper"));
  const saveBtn = button("", "btn btn-icon btn-sm");
  saveBtn.setAttribute("aria-label", "Save wallpaper to Pictures");
  saveBtn.title = "Save to Pictures";
  saveBtn.append(icon("i-download", "icon-sm"));
  const infoBtn = button("", "btn btn-icon btn-sm btn-ghost");
  infoBtn.setAttribute("aria-label", "Wallpaper details");
  infoBtn.title = "Details";
  infoBtn.append(icon("i-info", "icon-sm"));
  overlay.append(applyBtn, saveBtn, infoBtn);

  const favBtn = button("", "btn btn-icon fav-btn");
  favBtn.dataset.favId = wallpaper.id;
  favBtn.append(icon("i-heart", "icon-sm"));
  favBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleFavorite(wallpaper);
  });

  card.append(img, badges, favBtn, overlay);
  card.addEventListener("click", () => openModal(index));
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openModal(index);
    }
  });
  applyBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    applyWallpaper(wallpaper, applyBtn);
  });
  saveBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    saveWallpaper(wallpaper, saveBtn);
  });
  infoBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    openModal(index);
  });
  return card;
}

function appendItems(wallpapers) {
  const grid = $("grid");
  if (state.items.length === 0) grid.replaceChildren();
  const known = new Set(state.items.map((item) => item.id));
  let position = 0;
  for (const wallpaper of wallpapers) {
    if (known.has(wallpaper.id)) continue;
    known.add(wallpaper.id);
    grid.append(cardFor(wallpaper, state.items.length, position));
    position += 1;
    state.items.push(wallpaper);
  }
  $("empty").hidden = state.items.length > 0;
  syncFavoritesUi();
}

function renderStatus(filters) {
  $("summary").textContent =
    state.total > 0
      ? `${state.total.toLocaleString()} wallpapers · page ${state.page} of ${state.lastPage}`
      : "No results";
  $("filter-note").textContent = describe(filters, tagLabel(filters));
  $("loadmore").hidden = state.page >= state.lastPage || state.items.length === 0;
}

function setBusy(busy) {
  setButtonBusy($("btn-more"), busy, { idle: "Load more", busy: "Loading…" });
  $("grid").setAttribute("aria-busy", String(busy));
}

/** Empty state with a recovery action, not a dead end (empty-states / error-clarity). */
function showEmpty(kind, message) {
  const favorites = kind === "favorites";
  const downloads = kind === "downloads";
  const isError = kind === "error";
  const browseOnly = favorites || downloads;
  $("empty").hidden = false;
  $("empty-text").textContent = message;
  $("empty-hint").textContent = favorites
    ? "Use the heart on any wallpaper to keep it here."
    : downloads
      ? "Setting a wallpaper downloads it once into the folder above; it is reused from there."
      : isError
        ? "Check your connection (and the API key if you are using Sketchy/NSFW), then retry."
        : "Try removing a filter — or reset them and browse everything.";
  $("btn-empty-reset").hidden = browseOnly;
  $("btn-empty-retry").hidden = browseOnly;
  $("btn-empty-browse").hidden = !browseOnly;
  $("btn-empty-reset").className = isError ? "btn" : "btn btn-primary";
  $("btn-empty-retry").className = isError ? "btn btn-primary" : "btn";
}

/* ---------------- favorites (local: the API cannot store favourites) ---------------- */

function loadFavorites() {
  let saved = [];
  try {
    saved = JSON.parse(localStorage.getItem(KEYS.favorites) || "[]");
  } catch {
    saved = [];
  }
  if (Array.isArray(saved)) {
    for (const item of saved) if (item && item.id) state.favorites.set(item.id, item);
  }
  syncFavoritesUi();
}

function saveFavorites() {
  try {
    localStorage.setItem(KEYS.favorites, JSON.stringify([...state.favorites.values()]));
  } catch {
    toast("Could not store favorites — local storage is full", "err");
  }
  syncFavoritesUi();
}

/** Mirror the favorite state into every heart button and the top-bar count. */
function syncFavoritesUi() {
  const count = state.favorites.size;
  $("fav-count").textContent = String(count);
  $("btn-favorites").setAttribute("aria-label", `Favorites (${count})`);
  for (const node of document.querySelectorAll("[data-fav-id]")) {
    const on = state.favorites.has(node.dataset.favId);
    node.setAttribute("aria-pressed", String(on));
    node.setAttribute("aria-label", on ? "Remove from favorites" : "Add to favorites");
    node.title = on ? "Remove from favorites" : "Add to favorites";
  }
}

function toggleFavorite(wallpaper) {
  const had = state.favorites.has(wallpaper.id);
  if (had) state.favorites.delete(wallpaper.id);
  else state.favorites.set(wallpaper.id, { ...wallpaper, savedAt: Date.now() });
  saveFavorites();
  toast(had ? "Removed from favorites" : "Added to favorites");
  if (state.view === "favorites") {
    closeModal({ restoreFocus: false });
    renderFavorites();
  }
}

function renderFavorites() {
  state.view = "favorites";
  navCommit();
  $("btn-favorites").setAttribute("aria-pressed", "true");
  $("btn-downloads").setAttribute("aria-pressed", "false");
  $("downloads-bar").hidden = true;
  state.items = [...state.favorites.values()].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
  state.page = 1;
  state.lastPage = 1;
  state.total = state.items.length;
  $("grid").replaceChildren();
  $("loadmore").hidden = true;
  $("empty").hidden = true;
  state.items.forEach((wallpaper, index) => {
    $("grid").append(cardFor(wallpaper, index, index % 9));
  });
  $("filter-note").textContent = "";
  const label = !state.items.length
    ? "No favorites yet"
    : state.items.length === 1
      ? "1 favorite · saved on this device"
      : `${state.items.length} favorites · saved on this device`;
  $("summary").textContent = label;
  syncFavoritesUi();
  if (!state.items.length) showEmpty("favorites", "No favorites yet.");
  announce(label);
}

function exitFavorites() {
  if (state.view !== "favorites") return;
  run({ reset: true });
}

/* ---------------- downloads (the files the app has already fetched) ---------------- */

/** Asset-protocol URL for a file on disk, so the grid can preview local files (CSP img-src). */
function localSrc(path) {
  try {
    return window.__TAURI__.core.convertFileSrc(path);
  } catch {
    return "";
  }
}

/** Full-resolution source for the detail preview: the stored file for a download, the
 *  original image for a Wallhaven result. The thumbs are a fraction of that size. */
function previewSrc(wallpaper) {
  if (wallpaper.local) return wallpaper.thumbs.original || wallpaper.thumbs.large;
  return wallpaper.path || wallpaper.thumbs.original;
}

/** The panel preview. The thumbnail appears at once so the pane is never blank, and the
 *  full-resolution image swaps in when it has actually decoded.
 *
 *  The full image is loaded in a detached element on purpose: a load that fails or is
 *  superseded while stepping used to fire on the visible image and silently downgrade
 *  whatever wallpaper was open by then to the 432 px thumbnail. A real failure is retried
 *  (twice, backing off) and only then reported, with the thumbnail left on screen. */
function loadPreview(wallpaper, token) {
  const preview = $("m-img");
  const thumb = wallpaper.thumbs.large;
  const full = previewSrc(wallpaper);
  preview.onerror = null;
  preview.src = thumb || full;
  preview.alt = `${wallpaper.category} wallpaper ${wallpaper.id}, ${wallpaper.resolution}`;
  if (!full || full === thumb) return;

  let attempt = 0;
  const loadFull = () => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => {
      if (token !== state.previewToken) return;
      preview.onerror = null;
      preview.src = full;
      $("m-status").textContent = "";
    };
    image.onerror = () => {
      if (token !== state.previewToken) return;
      attempt += 1;
      if (attempt <= 2) {
        setTimeout(loadFull, 700 * attempt);
        return;
      }
      $("m-status").textContent = "Full-size image unavailable — showing the thumbnail";
    };
    image.src = full;
  };
  loadFull();
}

function formatDate(ms) {
  if (!ms) return "—";
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** Shape a disk file like a wallpaper, so the grid, detail panel and actions all work. */
function downloadAsWallpaper(entry) {
  const local = localSrc(entry.path);
  const [width, height] = (entry.resolution || "").split("x").map(Number);
  return {
    local: true,
    file: entry.file,
    id: entry.id || entry.file,
    // Only the recorded page is a link; a legacy file name is not proof of a Wallhaven id.
    url: entry.page || "",
    path: entry.path,
    resolution: entry.resolution || "",
    ratio: width && height ? (width / height).toFixed(2) : "—",
    category: entry.category || "download",
    purity: entry.purity || "",
    favorites: 0,
    views: 0,
    file_type: entry.file.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg",
    file_size: entry.bytes,
    created_at: formatDate(entry.modified),
    colors: [],
    // A legacy file has no thumbnail: the full-size local image would be decoded per tile.
    thumbs: { large: entry.thumb || "", small: entry.thumb || "", original: local },
  };
}

/** What the Rust side stores next to a downloaded file so the Downloads view can label it. */
function downloadMeta(wallpaper) {
  return {
    id: wallpaper.id,
    page: wallpaper.url && wallpaper.url.startsWith("https://wallhaven.cc") ? wallpaper.url : "",
    file: wallpaper.path,
    thumb: wallpaper.thumbs.large.startsWith("http") ? wallpaper.thumbs.large : "",
    resolution: wallpaper.resolution,
    category: wallpaper.category,
    purity: wallpaper.purity,
  };
}

function downloadCard(entry, index) {
  const wallpaper = state.items[index];
  const card = el("article", "card card-file");
  card.dataset.purity = entry.purity || "";
  card.dataset.orientation = orientationOf(wallpaper);
  const ratio = tileRatio(wallpaper);
  if (ratio) card.style.setProperty("--tile-ratio", ratio);
  card.dataset.selected = String(state.selection.has(entry.file));
  card.tabIndex = 0;
  card.style.setProperty("--stagger", String(index % 9));
  card.title = `${entry.file} · ${formatDate(entry.modified)}`;

  const img = el("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = `${entry.id} wallpaper file, ${entry.resolution || "resolution unknown"}, ${formatBytes(entry.bytes)}`;
  // A local file's `original` is the full-size image; the recorded thumbnail is the tile source.
  img.src = wallpaper.thumbs.large;
  img.addEventListener(
    "error",
    () => {
      if (wallpaper.thumbs.small) img.src = wallpaper.thumbs.small;
    },
    { once: true }
  );

  // A file from before this view existed has no recorded thumbnail; the full-size image
  // would be decoded per tile, so name it instead and preview it in the detail panel.
  let media = img;
  if (!wallpaper.thumbs.large) {
    media = el("div", "card-placeholder");
    media.append(icon("i-image", "icon-lg"), el("span", "placeholder-name", entry.file));
  }

  const badges = el("div", "badges");
  badges.append(
    el("span", "badge", entry.resolution || entry.file.split(".").pop().toUpperCase()),
    el("span", "badge", formatBytes(entry.bytes))
  );

  const actions = el("div", "file-actions");
  const pick = el("label", "pick");
  const box = el("input");
  box.type = "checkbox";
  box.dataset.file = entry.file;
  box.checked = state.selection.has(entry.file);
  box.setAttribute("aria-label", `Select ${entry.file}`);
  box.addEventListener("click", (event) => event.stopPropagation());
  box.addEventListener("change", () => {
    if (box.checked) state.selection.add(entry.file);
    else state.selection.delete(entry.file);
    card.dataset.selected = String(box.checked);
    syncSelectionUi();
  });
  pick.append(box);

  const applyBtn = button("", "btn btn-primary btn-sm");
  applyBtn.append(icon("i-check", "icon-sm"), el("span", null, "Set wallpaper"));
  applyBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    applyWallpaper(wallpaper, applyBtn);
  });

  const deleteBtn = button("", "btn btn-icon btn-sm btn-danger");
  deleteBtn.title = "Delete this file";
  deleteBtn.setAttribute("aria-label", `Delete ${entry.file}`);
  deleteBtn.append(icon("i-trash", "icon-sm"));
  deleteBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    removeDownloads([entry.file]);
  });

  actions.append(pick, applyBtn, deleteBtn);
  card.append(media, badges, actions);
  card.addEventListener("click", () => openModal(index));
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      openModal(index);
    }
  });
  return card;
}

/** Selection bar state: how many tiles are picked and whether that is all of them. */
function syncSelectionUi() {
  const total = state.downloads.length;
  const count = state.selection.size;
  const all = $("dl-all");
  all.checked = total > 0 && count === total;
  all.indeterminate = count > 0 && count < total;
  $("dl-selected").textContent = `${count} of ${total} selected`;
  const remove = $("btn-dl-delete");
  remove.disabled = count === 0;
  remove.textContent = count > 1 ? `Delete ${count} files` : "Delete selected";
}

/** Paint the current selection onto the tiles (Select all, and after a delete). */
function applySelection() {
  for (const card of document.querySelectorAll(".card-file")) {
    const box = card.querySelector(".pick input");
    if (!box) continue;
    const on = state.selection.has(box.dataset.file);
    box.checked = on;
    card.dataset.selected = String(on);
  }
  syncSelectionUi();
}

/** Delete one or many files in a single pass, then re-read the folder. */
async function removeDownloads(files) {
  if (!files.length) return;
  try {
    const outcome = await invoke("downloads_delete_many", { files });
    const failed = outcome.failed || [];
    if (files.length === 1 && outcome.deleted === 1) toast(`${files[0]} deleted`);
    else if (outcome.deleted > 0) toast(`${outcome.deleted} ${outcome.deleted === 1 ? "file" : "files"} deleted`);
    if (failed.length) toast(`Could not delete ${failed.join(", ")}`, "err");
    for (const file of files) state.selection.delete(file);
    await renderDownloads();
  } catch (error) {
    toast(String(error), "err");
  }
}

async function renderDownloads() {
  state.view = "downloads";
  navCommit();
  state.selection.clear();
  $("btn-downloads").setAttribute("aria-pressed", "true");
  $("btn-favorites").setAttribute("aria-pressed", "false");
  $("downloads-bar").hidden = false;
  $("loadmore").hidden = true;
  $("empty").hidden = true;
  $("grid").replaceChildren();
  $("filter-note").textContent = "";
  $("summary").textContent = "Reading the download folder…";
  closeModal({ restoreFocus: false });

  let entries = [];
  try {
    entries = await invoke("downloads_list");
    state.downloadDir = await invoke("downloads_dir");
    state.defaultDownloadDir = await invoke("downloads_default_dir");
  } catch (error) {
    toast(String(error), "err");
  }
  // A search started while the folder was being read owns the grid now.
  if (state.view !== "downloads") return;

  state.downloads = entries;
  state.items = entries.map(downloadAsWallpaper);
  state.page = 1;
  state.lastPage = 1;
  state.total = entries.length;
  $("dl-dir").textContent = state.downloadDir;
  $("dl-dir").title = state.downloadDir;
  // "Use default folder" only makes sense while a different folder is chosen.
  $("btn-dl-default").hidden = sameFolder(state.downloadDir, state.defaultDownloadDir);
  $("dl-count").textContent = String(entries.length);
  const bytes = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const label = !entries.length
    ? "No downloads yet"
    : `${entries.length} ${entries.length === 1 ? "download" : "downloads"} · ${formatBytes(bytes)} on disk`;
  $("summary").textContent = label;
  entries.forEach((entry, index) => $("grid").append(downloadCard(entry, index)));
  syncSelectionUi();
  if (!entries.length) showEmpty("downloads", "Nothing downloaded yet.");
  announce(label);
}

function exitDownloads() {
  if (state.view !== "downloads") return;
  run({ reset: true });
}

/** Keep the top-bar count honest without touching the open Downloads view. */
async function refreshDownloadCount() {
  try {
    const entries = await invoke("downloads_list");
    $("dl-count").textContent = String(entries.length);
  } catch {
    // A missing folder simply means no downloads.
  }
}

/** After a download lands: re-read the list when it is on screen, else just the count. */
function syncDownloads() {
  if (state.view === "downloads") return renderDownloads();
  return refreshDownloadCount();
}

async function changeDownloadFolder() {
  let picked = null;
  try {
    picked = await invoke("plugin:dialog|open", {
      options: {
        directory: true,
        multiple: false,
        title: "Choose where WallLoom downloads wallpapers",
      },
    });
  } catch (error) {
    toast(String(error), "err");
    return;
  }
  if (!picked) return;
  try {
    const dir = await invoke("downloads_set_dir", { path: picked });
    toast(`Download folder: ${dir}`);
    renderDownloads();
  } catch (error) {
    toast(String(error), "err");
  }
}

/** Windows paths: two strings name the same folder if they differ only in separators,
 *  trailing slash, case or a verbatim (`\\?\`) prefix. */
function sameFolder(a, b) {
  const norm = (value) =>
    String(value)
      .replace(/^\\\\\?\\/, "")
      .replace(/\//g, "\\")
      .replace(/\\+$/, "")
      .toLowerCase();
  return norm(a) === norm(b);
}

/** Point downloads back at the default folder. Already downloaded files stay put. */
async function resetDownloadFolder() {
  try {
    const dir = await invoke("downloads_reset_dir");
    toast(`Download folder: ${dir} · default`);
    renderDownloads();
  } catch (error) {
    toast(String(error), "err");
  }
}

/* ---------------- search ---------------- */

async function run({ reset = false } = {}) {
  if (state.view !== "search") {
    if (!reset) return;
    // Any search leaves the favorites or downloads list.
    state.view = "search";
    navCommit();
    $("btn-favorites").setAttribute("aria-pressed", "false");
    $("btn-downloads").setAttribute("aria-pressed", "false");
    $("downloads-bar").hidden = true;
  }
  if (!reset && (state.running > 0 || state.page >= state.lastPage)) return;
  const generation = reset ? (state.generation += 1) : state.generation;
  const filters = readFilters();
  // Describe and store the requested filters before the round trip; a slow or failing
  // request must not leave the previous query's description or state on screen.
  syncFilterFeedback();

  if (reset) {
    state.page = 0;
    state.lastPage = 1;
    state.total = 0;
    state.items = [];
    closeModal({ restoreFocus: false });
    resetGrid();
  }

  state.running += 1;
  setBusy(true);
  try {
    const result = await invoke("search", { filters, page: state.page + 1 });
    if (generation !== state.generation) return;
    state.page = result.page;
    state.lastPage = result.last_page;
    state.total = result.total;
    // An `id:<n>` query is an exact tag search; Wallhaven resolves the tag name for us.
    state.tag = result.tag || "";
    state.tagQuery = filters.query;
    if (filters.sorting === "random" && result.seed) $("seed").value = result.seed;
    appendItems(result.items);
    renderStatus({ ...filters, seed: $("seed").value.trim() });
    persist();
    if (reset) {
      // A new search is a navigation step: back returns to the search before it.
      navCommit();
      const tag = tagLabel(filters);
      announce(
        state.total > 0
          ? `${state.total} wallpapers ${tag ? `tagged “${tag}”` : "match"}. Page ${state.page} of ${state.lastPage}.`
          : "No wallpapers match the current filters."
      );
    }
  } catch (error) {
    if (generation !== state.generation) return;
    const message = String(error);
    toast(message, "err");
    announce(message);
    if (reset) {
      $("grid").replaceChildren();
      $("summary").textContent = "Search failed";
      $("filter-note").textContent = "";
      $("loadmore").hidden = true;
      showEmpty("error", message);
    }
  } finally {
    state.running -= 1;
    if (generation === state.generation) setBusy(false);
  }
}

let debounceTimer = 0;
function scheduleSearch(delay = 360) {
  clearTimeout(debounceTimer);
  syncFilterFeedback();
  debounceTimer = setTimeout(() => run({ reset: true }), delay);
}

/** Show and store the requested filters immediately, before any request is spent. */
function syncFilterFeedback() {
  const filters = readFilters();
  $("filter-note").textContent = describe(filters, tagLabel(filters));
  persist();
}

/* ---------------- wallpaper actions ---------------- */

async function applyWallpaper(wallpaper, trigger) {
  const style = $("style").value;
  setButtonBusy(trigger, true, { idle: "Set wallpaper", busy: "Setting…" });
  $("m-status").textContent = wallpaper.local ? "Applying…" : "Downloading…";
  try {
    const path = wallpaper.local
      ? await invoke("apply_download", { file: wallpaper.file, style })
      : await invoke("apply_wallpaper", {
          url: wallpaper.path,
          id: wallpaper.id,
          style,
          meta: downloadMeta(wallpaper),
        });
    const label = [wallpaper.resolution, style].filter(Boolean).join(" · ");
    toast(`Wallpaper applied · ${label}`);
    announce(`Wallpaper applied, ${label}`);
    $("m-status").textContent = `Applied ${label}`;
    // A new file just landed in the download folder.
    if (!wallpaper.local) syncDownloads();
    return path;
  } catch (error) {
    toast(String(error), "err");
    announce(String(error));
    $("m-status").textContent = String(error);
    return null;
  } finally {
    setButtonBusy(trigger, false, { idle: "Set wallpaper", busy: "Setting…" });
  }
}

async function saveWallpaper(wallpaper, trigger) {
  setButtonBusy(trigger, true, { idle: "Save to Pictures", busy: "Saving…" });
  $("m-status").textContent = "Saving…";
  try {
    const path = await invoke("save_wallpaper", {
      url: wallpaper.path,
      id: wallpaper.id,
      file: wallpaper.local ? wallpaper.file : null,
    });
    toast(`Saved to ${path}`);
    $("m-status").textContent = path;
  } catch (error) {
    toast(String(error), "err");
    $("m-status").textContent = String(error);
  } finally {
    setButtonBusy(trigger, false, { idle: "Save to Pictures", busy: "Saving…" });
  }
}

/* ---------------- history (back / forward) ---------------- */

// WebView2 turns the mouse's side buttons (and Alt+Left/Right) into real history
// navigation and fires `popstate` for it, so the app mirrors its own navigation into
// history and restores from there. Listening for the side buttons as mouse events would
// double-step: the page receives both `mouseup` button 3/4 *and* the navigation.
const nav = { restoring: false };

/** What a history entry has to remember to put the app back where it was: the view, the
 *  wallpaper whose panel is open, and the search text — so a tag search is one press away
 *  from the search it came from. Filters (purity, sorting, …) are not part of it. */
function navState() {
  const current = state.modalIndex >= 0 ? state.items[state.modalIndex] : null;
  return {
    view: state.view,
    modal: current ? current.id : "",
    query: $("q").value.trim(),
  };
}

/** Record the state just moved to, so back/forward can return to it. */
function navCommit() {
  if (nav.restoring) return;
  const next = navState();
  const current = history.state;
  if (
    current &&
    current.view === next.view &&
    current.modal === next.modal &&
    current.query === next.query
  ) {
    return;
  }
  history.pushState(next, "", location.href);
}

async function navRestore(entry) {
  const target = entry && typeof entry === "object" ? entry : { view: "search", modal: "", query: "" };
  nav.restoring = true;
  try {
    // A different search text means that search has to run again (the API pages are cached).
    const query = typeof target.query === "string" ? target.query : "";
    if ($("q").value.trim() !== query) {
      $("q").value = query;
      await run({ reset: true });
    }
    if (target.view === "downloads") {
      if (state.view !== "downloads") await renderDownloads();
    } else if (target.view === "favorites") {
      if (state.view !== "favorites") await renderFavorites();
    } else if (state.view !== "search") {
      await run({ reset: true });
    }
    // A history entry knows which wallpaper was open; reopening needs it in the grid.
    const index = target.modal ? state.items.findIndex((item) => item.id === target.modal) : -1;
    if (index >= 0) {
      if (state.modalIndex !== index) openModal(index);
    } else {
      closeModal({ restoreFocus: false });
    }
  } finally {
    nav.restoring = false;
  }
}

/* ---------------- modal ---------------- */

function openModal(index) {
  const wallpaper = state.items[index];
  if (!wallpaper) return;
  const wasClosed = state.modalIndex < 0;
  const modal = $("modal");
  if (state.closeTimer) {
    clearTimeout(state.closeTimer);
    state.closeTimer = 0;
  }
  if (modal.hidden) state.modalOpener = document.activeElement;
  state.modalIndex = index;
  modal.hidden = false;
  modal.classList.remove("is-closing");
  for (const node of document.querySelectorAll(".topbar, .shell, .skip-link")) node.inert = true;

  loadPreview(wallpaper, (state.previewToken += 1));
  $("m-title").textContent = wallpaper.local ? `Download · ${wallpaper.id}` : `Wallhaven · ${wallpaper.id}`;
  $("m-resolution").textContent = wallpaper.resolution || "—";
  $("m-ratio").textContent = wallpaper.ratio;
  $("m-file").textContent = wallpaper.file_type.replace("image/", "").toUpperCase();
  $("m-size").textContent = formatBytes(wallpaper.file_size);
  $("m-category").textContent = wallpaper.category;
  $("m-purity").textContent = wallpaper.purity;
  $("m-views").textContent = wallpaper.views.toLocaleString();
  $("m-favorites").textContent = wallpaper.favorites.toLocaleString();
  $("m-created").textContent = wallpaper.created_at;
  $("m-status").textContent = "";
  // An old file may carry no page URL; nothing to open or copy then.
  for (const id of ["m-open", "m-copy"]) $(id).disabled = !wallpaper.url;

  // Point the detail heart at this wallpaper; syncFavoritesUi paints its state.
  $("m-fav").dataset.favId = wallpaper.id;
  syncFavoritesUi();

  const palette = $("m-colors");
  palette.replaceChildren();
  for (const color of wallpaper.colors || []) {
    const swatch = el("button", "swatch");
    swatch.type = "button";
    swatch.style.background = color;
    swatch.title = `Filter by ${color}`;
    swatch.setAttribute("aria-label", `Filter by color ${color}`);
    swatch.addEventListener("click", () => {
      $("color").value = color;
      $("color-on").checked = true;
      closeModal();
      run({ reset: true });
    });
    palette.append(swatch);
  }

  $("m-prev").disabled = index === 0;
  $("m-next").disabled = index >= state.items.length - 1;
  loadTags(wallpaper, (state.tagToken += 1));
  // Focus moves into the dialog on open (WAI-ARIA APG dialog pattern); the background is
  // inert, so Tab stays inside until it closes.
  $("m-apply").focus();
  if (wasClosed) navCommit();
}

function closeModal({ restoreFocus = true } = {}) {
  const modal = $("modal");
  if (modal.hidden || state.closeTimer) return;
  const finish = () => {
    state.closeTimer = 0;
    modal.hidden = true;
    modal.classList.remove("is-closing");
    for (const node of document.querySelectorAll(".topbar, .shell, .skip-link")) node.inert = false;
    $("m-img").removeAttribute("src");
    state.modalIndex = -1;
    if (restoreFocus && state.modalOpener && state.modalOpener.isConnected) {
      state.modalOpener.focus();
    }
    state.modalOpener = null;
    if (restoreFocus) navCommit();
  };
  if (reducedMotion()) {
    finish();
    return;
  }
  // Timer, not animationend: the state machine must not depend on an animation event.
  modal.classList.add("is-closing");
  state.closeTimer = setTimeout(finish, 200);
}

function stepModal(delta) {
  if (state.modalIndex < 0) return;
  const next = state.modalIndex + delta;
  if (next < 0) return;
  if (next >= state.items.length) {
    if (state.page < state.lastPage) run();
    return;
  }
  openModal(next);
}

/* ---------------- tags ---------------- */

/** Wallhaven's tag categories that name a person. `People` is deliberately not here: it
 *  holds poses and body attributes ("sitting", "pink hair"), not names. */
const PERSON_CATEGORIES = new Set(["models", "artists", "characters", "fictional characters"]);

function isPersonTag(tag) {
  return PERSON_CATEGORIES.has(String(tag.category || "").trim().toLowerCase());
}

/** Wallhaven short ids are six alphanumerics; a legacy download's file name is not one. */
function looksLikeId(id) {
  return /^[a-z0-9]{6}$/i.test(id);
}

function tagChip(tag) {
  const chip = el("button", "chip", tag.name);
  chip.type = "button";
  if (isPersonTag(tag)) chip.dataset.person = "true";
  const detail = [tag.category, tag.purity].filter(Boolean).join(" · ");
  chip.title = `Search wallpapers tagged “${tag.name}”${detail ? ` — ${detail}` : ""}`;
  chip.setAttribute("aria-label", `Search wallpapers tagged ${tag.name}`);
  chip.addEventListener("click", () => applyTag(tag));
  return chip;
}

/** Exact tag search — the same query wallhaven.cc's own tag pages use. */
function applyTag(tag) {
  $("q").value = `id:${tag.id}`;
  run({ reset: true });
}

/** The open wallpaper's tags. Search listings carry none, so this is one request per id. */
async function loadTags(wallpaper, token) {
  const block = $("m-tag-block");
  const list = $("m-tags");
  block.hidden = true;
  list.replaceChildren();
  if (wallpaper.local && !looksLikeId(wallpaper.id)) return;

  const cached = state.tags.get(wallpaper.id);
  if (cached) {
    if (cached.length) paintTags(cached, token);
    return;
  }

  block.hidden = false;
  list.append(el("span", "hint", "Loading tags…"));
  let tags = [];
  try {
    tags = await invoke("wallpaper_tags", {
      id: wallpaper.id,
      apikey: $("apikey").value.trim(),
    });
  } catch {
    // Offline, rate limited, or a file name that is not a Wallhaven id: no tag row.
    if (token === state.tagToken) block.hidden = true;
    return;
  }
  if (token !== state.tagToken) return;
  state.tags.set(wallpaper.id, tags);
  if (tags.length) paintTags(tags, token);
  else block.hidden = true;
}

function paintTags(tags, token) {
  if (token !== state.tagToken) return;
  $("m-tag-block").hidden = false;
  $("m-tags").replaceChildren(...tags.map(tagChip));
}

/* ---------------- tag suggestions ---------------- */

/** The typed text counts as a tag name only while it has no search operators in it. */
function suggestionQuery() {
  const text = $("q").value.trim().toLowerCase();
  if (text.length < 2 || /[:\-+@]/.test(text)) return "";
  return text;
}

/** Tag names for the search box. One request per week, then instant from the page's copy. */
async function ensureTagBook() {
  if (state.tagBook) return state.tagBook;
  if (state.tagBookPending) return null;
  state.tagBookPending = true;
  try {
    state.tagBook = await invoke("tag_dictionary");
  } catch {
    // No dictionary is not an error: the box stays a plain search field.
    state.tagBook = [];
  } finally {
    state.tagBookPending = false;
  }
  // Text typed while the dictionary was in flight deserves its suggestions too.
  if (suggestionQuery()) updateSuggestions();
  return state.tagBook;
}

async function updateSuggestions() {
  const needle = suggestionQuery();
  if (!needle) return closeSuggestions();
  const book = state.tagBook || (await ensureTagBook());
  // The first dictionary load waits on the network; the text may have moved on.
  if (!book || !book.length || suggestionQuery() !== needle) return closeSuggestions();

  // Prefix matches first, then the rest, each in the dictionary's own (most-listed) order.
  const starts = [];
  const inside = [];
  for (const tag of book) {
    const name = tag.name.toLowerCase();
    if (name.startsWith(needle)) starts.push(tag);
    else if (name.includes(needle)) inside.push(tag);
  }
  renderSuggestions(starts.concat(inside).slice(0, 8));
}

function renderSuggestions(items) {
  const list = $("tag-suggest");
  state.suggest.items = items;
  state.suggest.active = -1;
  if (!items.length) {
    list.hidden = true;
    list.replaceChildren();
    $("q").setAttribute("aria-expanded", "false");
    $("q").removeAttribute("aria-activedescendant");
    return;
  }
  list.replaceChildren(
    ...items.map((tag, index) => {
      const item = el("li", "suggest-item");
      item.id = `tag-suggest-${index}`;
      item.setAttribute("role", "option");
      item.setAttribute("aria-selected", "false");
      if (isPersonTag(tag)) item.dataset.person = "true";
      item.append(el("span", "suggest-name", tag.name), el("span", "suggest-cat", tag.category || ""));
      // mousedown, so the click lands before the input's blur closes the list.
      item.addEventListener("mousedown", (event) => {
        event.preventDefault();
        pickSuggestion(index);
      });
      return item;
    })
  );
  list.hidden = false;
  $("q").setAttribute("aria-expanded", "true");
}

function moveSuggestion(delta) {
  const { items } = state.suggest;
  if (!items.length) return;
  const next = (state.suggest.active + delta + items.length + 1) % (items.length + 1);
  state.suggest.active = next > items.length - 1 ? -1 : next;
  const list = $("tag-suggest");
  [...list.children].forEach((item, index) => {
    item.setAttribute("aria-selected", String(index === state.suggest.active));
  });
  if (state.suggest.active < 0) {
    $("q").removeAttribute("aria-activedescendant");
    return;
  }
  const active = list.children[state.suggest.active];
  $("q").setAttribute("aria-activedescendant", active.id);
  active.scrollIntoView({ block: "nearest" });
}

/** A suggestion is an exact tag search, the same query the tag chips run. */
function pickSuggestion(index) {
  const tag = state.suggest.items[index];
  closeSuggestions();
  if (!tag) return;
  $("q").value = `id:${tag.id}`;
  run({ reset: true });
}

function closeSuggestions() {
  const list = $("tag-suggest");
  state.suggest.items = [];
  state.suggest.active = -1;
  $("q").setAttribute("aria-expanded", "false");
  $("q").removeAttribute("aria-activedescendant");
  if (!list.hidden) {
    list.hidden = true;
    list.replaceChildren();
  }
}

/* ---------------- persistence ---------------- */

function persist() {
  const data = readFilters();
  data.atleastCustom = $("atleast-custom").value.trim();
  data.useColor = $("color-on").checked;
  data.color = $("color").value;
  localStorage.setItem(KEYS.filters, JSON.stringify(data));
  localStorage.setItem(KEYS.style, $("style").value);
  localStorage.setItem(KEYS.key, $("apikey").value.trim());
  const open = {};
  for (const id of GROUPS) open[id] = $(id).open;
  localStorage.setItem(KEYS.groups, JSON.stringify(open));
}

function restore() {
  const storedKey = localStorage.getItem(KEYS.key);
  $("apikey").value =
    storedKey === null ? window.WALL_CONFIG?.defaultApiKey || "" : storedKey;

  const style = localStorage.getItem(KEYS.style) || "fill";
  $("style").value = style;
  $("m-style").value = style;

  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEYS.filters) || "{}");
  } catch {
    saved = {};
  }
  $("q").value = saved.query || "";
  CATEGORY_IDS.forEach((id, i) => {
    $(id).checked = (saved.categories || "111")[i] !== "0";
  });
  PURITY_IDS.forEach((id, i) => {
    $(id).checked = (saved.purity || "100")[i] === "1";
  });
  $("sorting").value = saved.sorting || "date_added";
  $("order").value = saved.order || "desc";
  $("toprange").value = saved.topRange || "1w";
  $("atleast").value = saved.atleast || "";
  $("atleast-custom").value = saved.atleastCustom || "";
  $("color").value = saved.color || "#3b82f6";
  $("color-on").checked = Boolean(saved.useColor);
  $("seed").value = saved.seed || "";
  for (const value of saved.resolutions || []) state.selected.resolutions.add(value);
  for (const value of saved.ratios || []) state.selected.ratios.add(value);
  migrateRatios();
  for (const value of saved.colors || []) state.selected.colors.add(`#${value.replace("#", "")}`);

  try {
    const open = JSON.parse(localStorage.getItem(KEYS.groups) || "null");
    if (open) for (const id of GROUPS) $(id).open = Boolean(open[id]);
  } catch {
    /* keep the defaults from the markup */
  }
}

/* ---------------- filter widgets ---------------- */

function chipGroup(container, values, set) {
  container.replaceChildren();
  for (const value of values) {
    const chip = el("button", "chip", value);
    chip.type = "button";
    chip.dataset.value = value;
    chip.setAttribute("aria-pressed", String(set.has(value)));
    chip.addEventListener("click", () => {
      const on = set.has(value) ? (set.delete(value), false) : (set.add(value), true);
      chip.setAttribute("aria-pressed", String(on));
      scheduleSearch();
    });
    container.append(chip);
  }
}

function ratioGroup(container) {
  container.replaceChildren();
  for (const value of RATIOS) {
    const chip = el("button", "chip", value);
    chip.type = "button";
    chip.dataset.value = value;
    chip.setAttribute("aria-pressed", String(state.selected.ratios.has(value)));
    chip.addEventListener("click", () => {
      const group = ratioGroupOf(value);
      if (group && state.selected.ratios.has(RATIO_PRESETS[group])) {
        // Picking one ratio inside a preset means "not all of them": the preset goes away
        // and the group narrows to the chip that was clicked.
        state.selected.ratios.delete(RATIO_PRESETS[group]);
        for (const other of RATIO_GROUPS[group]) state.selected.ratios.delete(other);
        state.selected.ratios.add(value);
      } else if (state.selected.ratios.has(value)) {
        state.selected.ratios.delete(value);
      } else {
        state.selected.ratios.add(value);
      }
      syncRatioState();
      scheduleSearch();
    });
    container.append(chip);
  }
}

/** A preset adds Wallhaven's keyword for that group (plus its chips, so the group stays
 *  visible) and clears both when it is already on. */
function toggleRatioGroup(name) {
  const keyword = RATIO_PRESETS[name];
  const on = state.selected.ratios.has(keyword);
  for (const value of RATIO_GROUPS[name]) {
    if (on) state.selected.ratios.delete(value);
    else state.selected.ratios.add(value);
  }
  if (on) state.selected.ratios.delete(keyword);
  else state.selected.ratios.add(keyword);
  syncRatioState();
  scheduleSearch();
}

/** A saved set that already had every chip of a group means that group's preset — lit the
 *  way pressing the preset lights it. */
function migrateRatios() {
  for (const [name, values] of Object.entries(RATIO_GROUPS)) {
    const full = (list) => list.every((value) => state.selected.ratios.has(value));
    if (!full(values) && !full(LEGACY_RATIO_GROUPS[name])) continue;
    for (const value of values) state.selected.ratios.add(value);
    state.selected.ratios.add(RATIO_PRESETS[name]);
  }
}

function syncRatioState() {
  for (const chip of $("ratio-chips").querySelectorAll(".chip")) {
    chip.setAttribute("aria-pressed", String(state.selected.ratios.has(chip.dataset.value)));
  }
  for (const [name, values] of Object.entries(RATIO_GROUPS)) {
    const preset = $(`btn-ratio-${name}`);
    const on = state.selected.ratios.has(RATIO_PRESETS[name]);
    const selected = values.filter((value) => state.selected.ratios.has(value)).length;
    preset.setAttribute("aria-pressed", String(on));
    preset.dataset.partial = String(!on && selected > 0);
  }
}

function swatchGroup(container) {
  container.replaceChildren();
  for (const color of SWATCHES) {
    const swatch = el("button", "swatch");
    swatch.type = "button";
    swatch.style.background = color;
    swatch.title = color;
    swatch.setAttribute("aria-label", `Filter by color ${color}`);
    swatch.setAttribute("aria-pressed", String(state.selected.colors.has(color)));
    swatch.addEventListener("click", () => {
      const on = state.selected.colors.has(color)
        ? (state.selected.colors.delete(color), false)
        : (state.selected.colors.add(color), true);
      swatch.setAttribute("aria-pressed", String(on));
      scheduleSearch();
    });
    container.append(swatch);
  }
}

function syncSortingFields() {
  const sorting = $("sorting").value;
  $("toprange-field").hidden = sorting !== "toplist";
  $("seed-field").hidden = sorting !== "random";
}

function syncPurity() {
  const valid = $("apikey").value.trim().length === 32;
  for (const id of ["pur-sketchy", "pur-nsfw"]) {
    $(id).disabled = !valid;
    if (!valid && $(id).checked) $(id).checked = false;
  }
  $("purity-hint").textContent = valid
    ? "Sketchy and NSFW are unlocked with your API key."
    : "Add a 32-character API key to unlock Sketchy and NSFW.";
}

function syncCustomResolution() {
  $("atleast-custom").hidden = $("atleast").value !== "custom";
}

function resetFilters() {
  CATEGORY_IDS.forEach((id) => ($(id).checked = true));
  PURITY_IDS.forEach((id, i) => ($(id).checked = i === 0));
  $("sorting").value = "date_added";
  $("order").value = "desc";
  $("toprange").value = "1w";
  $("atleast").value = "";
  $("atleast-custom").value = "";
  $("q").value = "";
  $("seed").value = "";
  $("color-on").checked = false;
  state.selected.resolutions.clear();
  state.selected.ratios.clear();
  state.selected.colors.clear();
  chipGroup($("resolution-chips"), RESOLUTIONS, state.selected.resolutions);
  ratioGroup($("ratio-chips"));
  syncRatioState();
  swatchGroup($("color-chips"));
  syncSortingFields();
  syncCustomResolution();
  run({ reset: true });
}

/* ---------------- wiring ---------------- */

function wire() {
  $("search-form").addEventListener("submit", (event) => {
    event.preventDefault();
    closeSuggestions();
    run({ reset: true });
  });

  $("btn-more").addEventListener("click", () => run());

  $("btn-random").addEventListener("click", () => {
    $("sorting").value = "random";
    $("seed").value = "";
    syncSortingFields();
    run({ reset: true });
  });

  $("btn-favorites").addEventListener("click", () => {
    if (state.view === "favorites") exitFavorites();
    else renderFavorites();
  });

  $("btn-downloads").addEventListener("click", () => {
    if (state.view === "downloads") exitDownloads();
    else renderDownloads();
  });

  $("btn-dl-default").addEventListener("click", resetDownloadFolder);
  $("btn-dl-change").addEventListener("click", changeDownloadFolder);
  $("btn-dl-open").addEventListener("click", () => {
    invoke("downloads_reveal").catch((error) => toast(String(error), "err"));
  });
  $("dl-all").addEventListener("change", () => {
    if ($("dl-all").checked) {
      for (const entry of state.downloads) state.selection.add(entry.file);
    } else {
      state.selection.clear();
    }
    applySelection();
  });
  $("btn-dl-delete").addEventListener("click", () => removeDownloads([...state.selection]));

  $("btn-empty-browse").addEventListener("click", () => run({ reset: true }));

  $("m-fav").addEventListener("click", () => {
    const wallpaper = state.items[state.modalIndex];
    if (wallpaper) toggleFavorite(wallpaper);
  });

  $("btn-seed").addEventListener("click", () => {
    $("seed").value = "";
    run({ reset: true });
  });

  $("btn-reset").addEventListener("click", resetFilters);

  $("btn-update").addEventListener("click", () => checkForUpdate());
  $("btn-empty-reset").addEventListener("click", resetFilters);
  $("btn-empty-retry").addEventListener("click", () => run({ reset: true }));

  $("btn-key-toggle").addEventListener("click", () => {
    const input = $("apikey");
    const toggle = $("btn-key-toggle");
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    toggle.setAttribute("aria-pressed", String(show));
    toggle.setAttribute("aria-label", show ? "Hide API key" : "Show API key");
    toggle.querySelector("use").setAttribute("href", show ? "#i-eye-off" : "#i-eye");
  });

  for (const name of Object.keys(RATIO_GROUPS)) {
    $(`btn-ratio-${name}`).addEventListener("click", () => toggleRatioGroup(name));
  }

  for (const id of CATEGORY_IDS) {
    $(id).addEventListener("change", () => {
      if (!CATEGORY_IDS.some((other) => $(other).checked)) {
        $(id).checked = true;
        toast("Keep at least one category selected", "err");
        return;
      }
      scheduleSearch();
    });
  }

  for (const id of PURITY_IDS) {
    $(id).addEventListener("change", () => {
      if (!PURITY_IDS.some((other) => $(other).checked)) {
        $(id).checked = true;
        toast("Keep at least one purity selected", "err");
        return;
      }
      scheduleSearch();
    });
  }

  $("sorting").addEventListener("change", () => {
    syncSortingFields();
    scheduleSearch(0);
  });
  $("order").addEventListener("change", () => scheduleSearch(0));
  $("toprange").addEventListener("change", () => scheduleSearch(0));

  $("atleast").addEventListener("change", () => {
    syncCustomResolution();
    if ($("atleast").value !== "custom") scheduleSearch(0);
  });
  $("atleast-custom").addEventListener("input", () => scheduleSearch(600));

  $("apikey").addEventListener("input", () => {
    syncPurity();
    scheduleSearch(600);
  });

  $("q").addEventListener("input", () => {
    scheduleSearch(600);
    updateSuggestions();
  });

  // Combobox keys: the list owns Up/Down/Enter only while it is open.
  $("q").addEventListener("keydown", (event) => {
    if ($("tag-suggest").hidden) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveSuggestion(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter") {
      if (state.suggest.active >= 0) {
        event.preventDefault();
        pickSuggestion(state.suggest.active);
      } else {
        closeSuggestions();
      }
    } else if (event.key === "Escape") {
      closeSuggestions();
    }
  });
  $("q").addEventListener("blur", () => closeSuggestions());

  // The first entry describes where the app starts, so a back from the first
  // navigation lands on the grid rather than on an unknown state.
  history.replaceState(navState(), "", location.href);
  window.addEventListener("popstate", (event) => {
    navRestore(event.state);
  });

  $("color-on").addEventListener("change", () => scheduleSearch(0));
  $("color").addEventListener("change", () => {
    if (!$("color-on").checked) $("color-on").checked = true;
    scheduleSearch(0);
  });

  for (const id of ["style", "m-style"]) {
    $(id).addEventListener("change", () => {
      $("style").value = $(id).value;
      $("m-style").value = $(id).value;
      persist();
    });
  }

  $("modal").addEventListener("click", (event) => {
    if (event.target.dataset.close !== undefined) closeModal();
  });
  $("m-prev").addEventListener("click", () => stepModal(-1));
  $("m-next").addEventListener("click", () => stepModal(1));
  $("m-apply").addEventListener("click", () => {
    const wallpaper = state.items[state.modalIndex];
    if (wallpaper) applyWallpaper(wallpaper);
  });
  $("m-save").addEventListener("click", () => {
    const wallpaper = state.items[state.modalIndex];
    if (wallpaper) saveWallpaper(wallpaper);
  });
  $("m-open").addEventListener("click", async () => {
    const wallpaper = state.items[state.modalIndex];
    if (!wallpaper) return;
    try {
      await invoke("open_url", { url: wallpaper.url });
    } catch (error) {
      toast(String(error), "err");
    }
  });
  $("m-copy").addEventListener("click", async () => {
    const wallpaper = state.items[state.modalIndex];
    if (!wallpaper) return;
    const ok = await copyText(wallpaper.url);
    if (ok) toast("Link copied");
    else toast("Could not copy the link", "err");
  });

  document.addEventListener("keydown", (event) => {
    const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
    if (event.key === "Escape" && !$("modal").hidden) closeModal();
    if (event.key === "/" && !typing) {
      event.preventDefault();
      $("q").focus();
      $("q").select();
    }
    if ((event.key === "k" || event.key === "K") && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      $("q").focus();
      $("q").select();
    }
    // Alt+Left/Right is WebView2's own back/forward; leave it alone here.
    if (!$("modal").hidden && !typing && !event.altKey) {
      if (event.key === "ArrowUp" || event.key === "ArrowLeft") stepModal(-1);
      if (event.key === "ArrowDown" || event.key === "ArrowRight") stepModal(1);
    }
  });

  const observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((entry) => entry.isIntersecting) && $("modal").hidden) run();
    },
    { rootMargin: "700px" }
  );
  // The tag dictionary is one sweep per week; warming it up makes typing instant.
  ensureTagBook();
  observer.observe($("loadmore"));
}

function init() {
  // State first, so restored chips/swatches render pressed instead of empty.
  restore();
  loadFavorites();
  chipGroup($("resolution-chips"), RESOLUTIONS, state.selected.resolutions);
  ratioGroup($("ratio-chips"));
  syncRatioState();
  swatchGroup($("color-chips"));
  wire();
  syncSortingFields();
  syncCustomResolution();
  syncPurity();
  run({ reset: true });
  initUpdater();
  refreshDownloadCount();
}

init();
