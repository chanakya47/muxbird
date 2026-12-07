// Browser surfaces (frontend side): toolbar + a placeholder that the native WebView2 (Rust, browser.rs)
// is laid over. The native webview always draws above HTML, so it is hidden whenever an HTML overlay
// could sit on top of it.
import { invoke } from "@tauri-apps/api/core";
import { fire, logError } from "./log";
import { listen } from "@tauri-apps/api/event";
import { activeSurface, allSurfaces, type BrowserSurface } from "./panes";
import { workspaces, activeId, locateSurface, refreshSurface, focusFromWebview, newTab, closeSurface } from "./workspaces";
import { cfg } from "./configmodel";

// --- overlays (notification panel, rename overlay, tab drag, divider drag) ----------------------------
const overlays = new Set<string>();
export function setOverlay(reason: string, on: boolean) {
  if (on) overlays.add(reason);
  else overlays.delete(reason);
  syncAllBrowsers();
}

// --- DOM ------------------------------------------------------------------------------------------------

/** Fills a browser surface's element: toolbar + the placeholder the webview covers. */
export function buildBrowserDom(s: BrowserSurface) {
  s.el.classList.add("browser");
  s.el.innerHTML = `
    <div class="browser-toolbar">
      <button class="bt" data-act="back" title="Back (Alt+←)">←</button>
      <button class="bt" data-act="forward" title="Forward (Alt+→)">→</button>
      <button class="bt" data-act="reload" title="Reload (F5)">⟳</button>
      <input class="browser-url" spellcheck="false" placeholder="Search or enter address" />
      <span class="browser-zoom"></span>
      <button class="bt" data-act="close" title="Close tab (Ctrl+Shift+W)">×</button>
    </div>
    <div class="browser-view"></div>`;
  s.view = s.el.querySelector<HTMLElement>(".browser-view")!;
  s.el.querySelector(".browser-toolbar")!.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "back") back(s);
    else if (act === "forward") forward(s);
    else if (act === "reload") s.loading ? stop(s) : reload(s, false);
    else if (act === "close") closeSurface(s.id); // same as Ctrl+Shift+W on this tab
  });
  const input = s.el.querySelector<HTMLInputElement>(".browser-url")!;
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur(); // so page updates (final URL after redirects) show in the bar
      navigate(s, input.value).catch((err) => { // an address the browser can't take ("http://") is not a crash
        logError("browser address", err, "warn");
        input.value = s.url === "about:blank" ? "" : s.url;
      });
    } else if (e.key === "Escape") {
      input.value = s.url;
      input.blur();
      focusWebview(s);
    }
  });
  input.addEventListener("focus", () => input.select());
  new ResizeObserver(scheduleSync).observe(s.view);
  updateToolbar(s);
}

export function updateToolbar(s: BrowserSurface) {
  const q = <T extends HTMLElement>(sel: string) => s.el.querySelector<T>(sel)!;
  q<HTMLButtonElement>('[data-act="back"]').disabled = !s.canGoBack;
  q<HTMLButtonElement>('[data-act="forward"]').disabled = !s.canGoForward;
  const reloadBtn = q<HTMLButtonElement>('[data-act="reload"]');
  reloadBtn.textContent = s.loading ? "×" : "⟳";
  reloadBtn.title = s.loading ? "Stop" : "Reload (F5)";
  const input = q<HTMLInputElement>(".browser-url");
  if (document.activeElement !== input) input.value = s.url === "about:blank" ? "" : s.url;
  const zoom = q<HTMLElement>(".browser-zoom");
  zoom.textContent = s.zoom !== 1 ? `${Math.round(s.zoom * 100)}%` : "";
  zoom.hidden = s.zoom === 1;
}

// --- native webview lifecycle + placement --------------------------------------------------------------

const created = new Set<string>(); // webviews that exist on the Rust side
const placed = new Map<string, { x: number; y: number; w: number; h: number; shown: boolean }>();

function isShown(s: BrowserSurface): boolean {
  if (s.exited || overlays.size > 0) return false;
  const loc = locateSurface(s.id);
  return !!loc && loc.ws.id === activeId && activeSurface(loc.pane) === s
    && (!loc.ws.zoomedPaneId || loc.ws.zoomedPaneId === loc.pane.id); // pane zoom hides the other panes
}

const rectOf = (s: BrowserSurface) => {
  const r = s.view.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

export async function startBrowser(s: BrowserSurface, url: string) {
  const r = rectOf(s);
  await invoke("browser_create", { surfaceId: s.id, url, ...r, visible: isShown(s), searchUrl: cfg().browser.searchUrl });
  if (s.exited) return invoke("browser_close", { surfaceId: s.id }); // closed while starting
  created.add(s.id);
  if (s.zoom !== 1) fire("browser_zoom", { surfaceId: s.id, factor: s.zoom }); // a restored zoom
  placed.set(s.id, { ...r, shown: isShown(s) });
  syncAllBrowsers();
}

export function closeBrowser(s: BrowserSurface) {
  placed.delete(s.id);
  if (created.delete(s.id)) fire("browser_close", { surfaceId: s.id });
}

function syncBrowser(s: BrowserSurface) {
  if (!created.has(s.id)) {
    // a restored browser is created the first time it's actually shown
    if (s.lazy && isShown(s)) {
      s.lazy = false;
      s.loading = (s.url || "about:blank") !== "about:blank";
      startBrowser(s, s.url || "about:blank").catch((e) => logError("browser start", e, "warn"));
    }
    return;
  }
  const shown = isShown(s);
  const r = rectOf(s);
  const last = placed.get(s.id);
  if (shown && (!last || last.x !== r.x || last.y !== r.y || last.w !== r.w || last.h !== r.h)) {
    fire("browser_set_bounds", { surfaceId: s.id, ...r });
  }
  if (!last || last.shown !== shown) fire("browser_show", { surfaceId: s.id, visible: shown });
  placed.set(s.id, { ...(shown ? r : last ?? r), shown });
}

export function syncAllBrowsers() {
  for (const ws of workspaces) {
    for (const s of allSurfaces(ws.root)) if (s.kind === "browser") syncBrowser(s);
  }
}

let frame = 0;
/** rAF-throttled sync; call after any layout change. */
export function scheduleSync() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    syncAllBrowsers();
  });
}
window.addEventListener("resize", scheduleSync);

// --- actions ---------------------------------------------------------------------------------------------

export async function navigate(s: BrowserSurface, raw: string) {
  const url = await invoke<string>("browser_navigate", { surfaceId: s.id, url: raw, searchUrl: cfg().browser.searchUrl });
  s.url = url;
  updateToolbar(s);
  focusWebview(s);
}
export const back = (s: BrowserSurface) => invoke("browser_back", { surfaceId: s.id });
export const forward = (s: BrowserSurface) => invoke("browser_forward", { surfaceId: s.id });
export const reload = (s: BrowserSurface, hard: boolean) => invoke("browser_reload", { surfaceId: s.id, hard });
export const stop = (s: BrowserSurface) => invoke("browser_stop", { surfaceId: s.id });
export const devtools = (s: BrowserSurface) => invoke("browser_devtools", { surfaceId: s.id });
let pageHasFocus = false; // native keyboard focus is inside a browser webview
export const focusWebview = (s: BrowserSurface) => {
  if (!created.has(s.id) || !isShown(s)) return;
  pageHasFocus = true;
  fire("browser_focus", { surfaceId: s.id });
};
/** Before focusing HTML in the main UI (a terminal, the address bar): take native focus back from a page. */
export function ensureMainFocus() {
  if (!pageHasFocus) return;
  pageHasFocus = false;
  fire("browser_focus_main");
}

export function focusAddressBar(s: BrowserSurface) {
  ensureMainFocus();
  const input = s.el.querySelector<HTMLInputElement>(".browser-url");
  input?.focus();
  input?.select();
}

const ZOOMS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
/** +1 / -1 one step, 0 = reset (25–300%). */
export function zoom(s: BrowserSurface, dir: number) {
  if (dir === 0) s.zoom = 1;
  else {
    const i = ZOOMS.findIndex((z) => z >= s.zoom - 0.001);
    s.zoom = ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, (i < 0 ? ZOOMS.length - 1 : i) + dir))];
  }
  fire("browser_zoom", { surfaceId: s.id, factor: s.zoom });
  updateToolbar(s);
}

// --- events from Rust --------------------------------------------------------------------------------------

type StatePayload = { surfaceId: string; url: string; title: string; canGoBack: boolean; canGoForward: boolean; loading?: boolean };

export function startBrowserEvents(onShortcut: (k: { code: string; ctrl: boolean; shift: boolean; alt: boolean }) => void) {
  listen<StatePayload>("browser-state", ({ payload: p }) => {
    const s = locateSurface(p.surfaceId)?.surface;
    if (!s || s.kind !== "browser") return;
    Object.assign(s, { url: p.url, title: p.title, canGoBack: p.canGoBack, canGoForward: p.canGoForward });
    if (p.loading !== undefined) s.loading = p.loading;
    updateToolbar(s);
    refreshSurface(s);
  });
  listen<{ surfaceId: string }>("browser-focus", ({ payload }) => {
    const s = locateSurface(payload.surfaceId)?.surface;
    // a hidden webview can still get native focus events (e.g. while it's being hidden): ignore those
    if (!s || s.kind !== "browser" || !isShown(s)) return;
    pageHasFocus = true;
    focusFromWebview(payload.surfaceId);
  });
  listen<{ surfaceId: string; url: string }>("browser-new-window", ({ payload }) => {
    const loc = locateSurface(payload.surfaceId);
    if (!loc) return;
    const index = loc.pane.surfaces.indexOf(loc.surface) + 1; // right after the opener
    newTab(loc.ws, loc.pane, { kind: "browser", url: payload.url, index });
  });
  listen<{ surfaceId: string; code: string; ctrl: boolean; shift: boolean; alt: boolean }>("browser-shortcut", ({ payload }) => {
    focusFromWebview(payload.surfaceId); // the key came from that page
    onShortcut(payload);
  });
}
