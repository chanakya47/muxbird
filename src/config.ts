// Loads %APPDATA%\Muxbird\muxbird.json (created from the template on first launch) and applies it live.
// A bad file never replaces the last good config: a red banner says what's wrong (8s).
import { themeById, cssVars } from "./apptheme";
import { tabsAlways } from "./panes";
import { syncAllWorkspaces } from "./workspaces";
import { setSidebar } from "./sidebarstate";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { parseConfig, setConfig, template, cfg, changedPaths, setDefaultFolderExists } from "./configmodel";
import { parseKey } from "./keys";
import { applyTheme, parseGhostty, parseWtScheme, safeThemeName, shade, wtSchemeNames, type Theme } from "./themes";
import type { Config } from "./configmodel";
import { setConfigValues, type ConfigPath } from "./configedit";
import { actions, applyBindings } from "./actions";
import { syncCloseAsk } from "./closing";
import { workspaces, syncBadge } from "./workspaces";
import { allSurfaces } from "./panes";
import { terminalOptions, setFontSize } from "./terminal";
import { renderSidebar } from "./sidebar";
import { scheduleSync } from "./browser";

const banner = document.getElementById("banner")!;
let bannerTimer: number | undefined;

function showBanner(text: string, kind: "error" | "warning") {
  banner.textContent = text;
  banner.className = kind;
  banner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = window.setTimeout(hideBanner, 8000);
  scheduleSync(); // the banner pushes the panes down: browser webviews follow
}
function hideBanner() {
  if (banner.hidden) return;
  banner.hidden = true;
  scheduleSync();
}

/** Every action with its default key, for the template (alternative default keys are named in the comment). */
const templateActions = () => actions.map((a) => ({
  id: a.id,
  title: a.title + (a.defaultKeys.length > 1 ? ` (also ${a.defaultKeys.slice(1).join(", ")})` : ""),
  keys: a.defaultKeys[0] ?? "",
}));

let lastVisible: boolean | null = null;

/** Font, colors, cursor… on every open terminal, then refit. */
export function refreshTerminals() {
  for (const ws of workspaces) {
    for (const s of allSurfaces(ws.root)) {
      if (s.kind !== "terminal" || !s.handle) continue;
      Object.assign(s.handle.term.options, terminalOptions());
      s.handle.fit();
    }
  }
}

/** Applies the current config to everything that's already on screen. */
function applyConfig() {
  const c = cfg();
  refreshTerminals();
  document.body.style.setProperty("--sidebar-width", `${c.sidebar.width}px`);
  // the UI follows the terminal background (cmux matchTerminalBackground): sidebar ~8% darker, borders ~6% lighter
  const bg = c.terminal.colors.background;
  document.body.style.setProperty("--term-bg", bg); // the padding around each terminal
  const th = themeById(c.app.theme);
  if (c.app.theme === "dark") { // today's look: the UI follows the terminal background
    document.body.style.setProperty("--bg", bg);
    document.body.style.setProperty("--sidebar-bg", shade(bg, -0.08));
    document.body.style.setProperty("--border", shade(bg, 0.06));
    for (const k of ["--text", "--text-dim", "--item-hover", "--item-active", "--accent", "--accent-fg", "--ok", "--warn", "--bad", "--idle"]) document.body.style.setProperty(k, cssVars(th.ui)[k]);
  } else for (const [k, v] of Object.entries(cssVars(th.ui))) document.body.style.setProperty(k, v);
  document.body.style.setProperty("--term-bg", bg);
  document.body.classList.toggle("theme-light", c.app.theme === "light");
  if (tabsAlways.on !== c.tabs.alwaysShow) { tabsAlways.on = c.tabs.alwaysShow; syncAllWorkspaces(); }
  if (c.sidebar.visible !== lastVisible) { // the file's start state; not re-applied on unrelated edits
    lastVisible = c.sidebar.visible;
    setSidebar(c.sidebar.visible ? "full" : c.sidebar.collapsed === "hidden" ? "hidden" : "rail");
  }
  invoke("set_close_to_tray", { on: c.app.closeToTray === true }).catch(() => {});
  syncCloseAsk();
  const hk = c.app.globalHotkey;
  invoke("set_global_hotkey", { key: hk ? parseKey(hk) : null }).catch((e) => {
    const why = String(e) === "in-use" ? "is already in use by another app" : `can't be registered (${e})`;
    showBanner(`muxbird.json: globalHotkey "${hk}" ${why}`, "error");
  });
  syncBadge(); // taskbarBadge / trayBadge may have changed
  renderSidebar();
  scheduleSync();
}

/** Reads, validates and applies muxbird.json. Returns an error message, or null when it was applied. */
/** True when this start created muxbird.json (a brand-new user). */
export let firstRun = false;

export async function loadConfig(): Promise<string | null> {
  let text: string | null;
  try {
    text = await invoke<string | null>("config_read");
    if (text === null) {
      firstRun = true; // no settings file yet: a new user (the welcome screen shows once)
      text = template(templateActions());
      await invoke("config_init", { text });
    }
  } catch (e) {
    const msg = `muxbird.json: ${e}`;
    showBanner(msg, "error");
    return msg;
  }
  const r = parseConfig(text);
  if (!r.ok) {
    const msg = `muxbird.json: ${r.error}`;
    console.error(msg);
    showBanner(msg, "error");
    return msg;
  }
  if (r.config.terminal.fontSize !== cfg().terminal.fontSize) setFontSize(null); // a new size in the file wins
  // terminal.theme: built-in colors → the imported theme → the file's own terminal.colors keys
  let themeError: string | null = null;
  let config: Config = r.config;
  if (r.config.terminal.theme) {
    try {
      config = applyTheme(r.config, await loadTheme(r.config.terminal.theme), new Set(changedPaths(r.config, r.explicit)));
    } catch (e) {
      themeError = `muxbird.json: terminal.theme "${r.config.terminal.theme}": ${e instanceof Error ? e.message : e} (built-in theme kept)`;
    }
  }
  if (config.app.theme !== "dark") { // the theme's palette, except the terminal colours the file sets itself
    const own = new Set(changedPaths(r.config, r.explicit));
    const p = themeById(config.app.theme).term, k = config.terminal.colors;
    config = { ...config, terminal: { ...config.terminal, colors: {
      background: own.has("terminal.colors.background") ? k.background : p.background, foreground: own.has("terminal.colors.foreground") ? k.foreground : p.foreground,
      cursor: own.has("terminal.colors.cursor") ? k.cursor : p.cursor, selection: own.has("terminal.colors.selection") ? k.selection : p.selection,
      ansi: own.has("terminal.colors.ansi") ? k.ansi : p.ansi } } };
  }
  setConfig(config);
  // app.defaultWorkspacePath: a missing folder → new workspaces start in %USERPROFILE%, and a banner says so
  const dwp = config.app.defaultWorkspacePath;
  const dwpOk = !!dwp && (await invoke<boolean>("path_is_dir", { path: dwp }).catch(() => false));
  setDefaultFolderExists(dwpOk);
  if (dwp && !dwpOk) themeError ??= `muxbird.json: app.defaultWorkspacePath "${dwp}" not found (new workspaces start in your user folder)`;
  const warnings = [...r.warnings, ...applyBindings(r.config.shortcuts.bindings)];
  applyConfig();
  if (themeError) {
    console.error(themeError);
    showBanner(themeError, "error");
    return themeError;
  }
  if (warnings.length) {
    console.warn(warnings.join("\n"));
    showBanner(`muxbird.json: ${warnings[0]}${warnings.length > 1 ? ` (+${warnings.length - 1} more)` : ""}`, "warning");
  } else hideBanner();
  return null;
}

/** Ctrl+Shift+, : the file in the default editor (created from the template if it's missing). */
export async function openSettings() {
  try {
    if ((await invoke<string | null>("config_read")) === null) await invoke("config_init", { text: template(templateActions()) });
    await invoke("config_open");
  } catch (e) {
    showBanner(`muxbird.json: ${e}`, "error");
  }
}

let writing: Promise<void> = Promise.resolve();

/** Changes keys in muxbird.json from the settings/welcome screens: comments and formatting are kept, the result
 *  must still be a valid config, nothing is written if the file changed meanwhile, then it applies live.
 *  Writes run one after another. */
export function updateConfig(changes: [ConfigPath, unknown][]): Promise<void> {
  const run = writing.then(async () => {
    const current = await invoke<string | null>("config_read");
    const next = setConfigValues(current ?? template(templateActions()), changes);
    const r = parseConfig(next);
    if (!r.ok) throw new Error(r.error);
    await invoke("config_write", { text: next, expected: current });
    await loadConfig();
  });
  writing = run.catch(() => {}); // a failed write doesn't block the next one
  return run;
}

/** Saving the file reloads it (Rust polls its modified time). */
export function startConfigWatch() {
  listen("config-changed", () => { loadConfig(); });
}

type ThemeFile = { path: string; text: string };
const readTheme = async (kind: string) => JSON.parse(await invoke<string>("theme_read", { kind })) as ThemeFile;

/** "ghostty" → its config (+ the `theme = name` file under it); "windows-terminal:<name>" → that scheme. */
async function loadTheme(spec: string): Promise<Theme> {
  if (spec === "ghostty") {
    const config = await readTheme("ghostty");
    const named = parseGhostty(config.text).theme;
    let base: Theme | undefined;
    if (named) {
      if (!safeThemeName(named)) throw new Error(`bad Ghostty theme name "${named}"`);
      base = parseGhostty((await readTheme(`ghostty-theme:${named}`)).text); // the theme first, the config on top
    }
    return parseGhostty(config.text, base);
  }
  const name = spec.slice("windows-terminal:".length);
  const wt = await readTheme("windows-terminal");
  const scheme = parseWtScheme(wt.text, name);
  if (!scheme) throw new Error(`no scheme "${name}" in ${wt.path} (mb list-themes shows the names)`);
  return scheme;
}

/** `mb list-themes`: Windows Terminal scheme names and whether a Ghostty config exists. */
export async function listThemes() {
  const wt = await readTheme("windows-terminal").catch((e) => ({ path: null, text: "", error: String(e) }));
  let names: string[] = [];
  try { names = wt.text ? wtSchemeNames(wt.text) : []; } catch { /* not valid JSON: no names */ }
  const gh = await readTheme("ghostty").catch(() => null);
  return {
    windowsTerminal: { settings: wt.path, schemes: names },
    ghostty: { config: gh?.path ?? null },
    lines: [...(gh ? ['"theme": "ghostty",'] : []), ...names.map((n) => `"theme": ${JSON.stringify("windows-terminal:" + n)},`)],
  };
}
