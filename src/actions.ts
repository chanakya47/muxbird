// The one list of app actions. Shortcuts in the main UI, in terminals (xterm's key handler), and in web pages
// (Rust AcceleratorKeyPressed → browser-shortcut) all resolve through here.
import { pickTheme } from "./themepick";
import { stepSwitcher } from "./switcher";
import { logError } from "./log";
import { applyLayout } from "./layouts";
const runLayout = (id: string) => { applyLayout(id).catch((e) => logError("layout", e, "warn")); };
import { toggleSidebar } from "./sidebarstate";
import { checkForUpdates } from "./updater";
import { openSpawnForm, reviewCurrent } from "./spawn";
import { openDispatch } from "./dispatchsimple";
import { toggleDispatchWindow, reviewChanges } from "./dispatchwin";
import { openActivity } from "./activitypanel";
import { wantNameFocus } from "./snapshots";
import { invoke } from "@tauri-apps/api/core";
import {
  workspaces, activeId, activeWorkspace, activePane, currentSurface, createWorkspace, closeWorkspace, selectIndex,
  selectRelative, splitActive, splitAt, focusDirection, jumpToUnread, newTab, newTabInActivePane, closeCurrentSurface,
  reopenClosedTab, cycleTab, selectTabIndex, moveCurrentSurface, toggleUnreadCurrent, jumpToLastPrompted,
  toggleZoom, equalizeWorkspace, resizeActive, focusPaneIndex, moveWorkspace, readOldestJumpNext, openFolderWorkspace,
} from "./workspaces";
import { pickFolder } from "./folderpicker";
import { stepOpenChat, toggleTree, showHiddenChats } from "./chattree";
import { openDashboard } from "./dashboard";
import { stopAllAgents } from "./closing";
import { openQueue } from "./queuepanel";
import { pickSnippet, pickTemplate, saveAsTemplate } from "./templateui";
import { openShortcutSheet } from "./sheet";
import { renameActiveWorkspace } from "./sidebar";
import { startTabRename } from "./tabbar";
import { togglePanel } from "./notifpanel";
import { reopenPrevious } from "./session";
import { back, forward, reload, zoom, devtools, focusAddressBar, ensureMainFocus } from "./browser";
import type { BrowserSurface } from "./panes";
import { loadConfig, openSettings, refreshTerminals } from "./config";
import { fire } from "./log";
import { openAbout } from "./about";
import { toggleNavigator } from "./navigator";
import { openSettingsScreen } from "./settings";
import { openWelcome } from "./welcome";
import { currentFontSize, setFontSize } from "./terminal";
import { openPalette } from "./palette";
import { openFind, findStep } from "./find";
import {
  canonical, findConflicts, formatBinding, MODIFIER_CODES, parseKey, parseBindingValue, type Binding, type KeyLike, type When,
} from "./keys";

export type Action = { id: string; title: string; defaultKeys: string[]; when?: When; run(): unknown };

export function currentBrowser(): BrowserSurface | null {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  return s && s.kind === "browser" ? s : null;
}
const withBrowser = (fn: (b: BrowserSurface) => unknown) => () => { const b = currentBrowser(); if (b) fn(b); };

/** A new browser surface: a tab in the active pane, or a split right/down of it. */
async function openBrowser(where: "tab" | "right" | "down") {
  const ws = activeWorkspace();
  const pane = ws && activePane(ws);
  if (!ws || !pane) return;
  const s = where === "tab"
    ? await newTab(ws, pane, { kind: "browser", url: "about:blank" })
    : (await splitAt(ws, pane.id, where === "right" ? "row" : "col", false, "browser", "about:blank")).surface;
  if (s.kind === "browser") focusAddressBar(s);
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
const DIRS = [["Left", "left"], ["Right", "right"], ["Up", "up"], ["Down", "down"]] as const;

export const actions: Action[] = [
  // workspaces
  { id: "newWorkspace", title: "New workspace", defaultKeys: ["ctrl+shift+n"], run: () => createWorkspace() },
  { id: "openFolder", title: "Open folder…", defaultKeys: ["ctrl+shift+o"], run: () => { openFolder(); } },
  { id: "quit", title: "Quit Muxbird", defaultKeys: ["ctrl+alt+shift+q"], run: () => fire("app_request_quit") },
  { id: "openLogFolder", title: "Open log folder", defaultKeys: [], run: () => fire("log_open") },
  { id: "about", title: "About Muxbird", defaultKeys: [], run: () => { openAbout(); } },
  { id: "showWelcome", title: "Show welcome", defaultKeys: [], run: () => { openWelcome(); } },
  { id: "checkUpdates", title: "Check for updates", defaultKeys: [], run: () => { checkForUpdates(true); } },
  { id: "spawnAgents", title: "Spawn agents on git worktrees…", defaultKeys: [], run: () => { openSpawnForm(); } },
  { id: "dispatch", title: "Dispatch…", defaultKeys: ["ctrl+alt+shift+space"], run: () => { openDispatch(); } },
  { id: "dispatchBoard", title: "Dispatch window", defaultKeys: [], run: () => toggleDispatchWindow() },
  { id: "reviewChanges", title: "Review changes", defaultKeys: [], run: () => { void reviewChanges(); } },
  { id: "activityLog", title: "Activity", defaultKeys: ["ctrl+alt+shift+y"], run: () => { openActivity(); } },
  { id: "saveSnapshot", title: "Save snapshot…", defaultKeys: [], run: () => { wantNameFocus(); openSettingsScreen("Snapshots"); } },
  { id: "openSnapshot", title: "Open snapshot…", defaultKeys: [], run: () => { openSettingsScreen("Snapshots"); } },
  { id: "reviewSpawn", title: "Review spawned work (diff + merge)", defaultKeys: [], run: () => { reviewCurrent(); } },
  // dev builds only: checks the problem banner end to end
  ...(import.meta.env.DEV ? [{ id: "debugForceError", title: "Debug: force a test error", defaultKeys: [], run: () => { setTimeout(() => { throw new Error("test error from the debug action"); }); } }] : []),
  { id: "closeWorkspace", title: "Close workspace", defaultKeys: ["ctrl+alt+shift+w"], run: () => { if (activeId) closeWorkspace(activeId); } },
  { id: "renameWorkspace", title: "Rename workspace", defaultKeys: ["ctrl+alt+shift+r"], run: () => { renameActiveWorkspace(); } },
  { id: "nextWorkspace", title: "Next workspace", defaultKeys: ["ctrl+pagedown"], run: () => selectRelative(1) },
  { id: "previousWorkspace", title: "Previous workspace", defaultKeys: ["ctrl+pageup"], run: () => selectRelative(-1) },
  { id: "switchTab", title: "Switch tab (recent tabs; hold Ctrl, release to jump)", defaultKeys: ["ctrl+tab"], run: () => stepSwitcher(1) },
  { id: "switchTabBack", title: "Switch tab, backwards", defaultKeys: ["ctrl+shift+tab"], run: () => stepSwitcher(-1) },
  ...range(8).map((n): Action => ({ id: `selectWorkspace${n}`, title: `Go to workspace ${n}`, defaultKeys: [`ctrl+${n}`], run: () => selectIndex(n - 1) })),
  { id: "selectLastWorkspace", title: "Go to last workspace", defaultKeys: ["ctrl+9"], run: () => selectIndex(workspaces.length - 1) },
  // panes
  { id: "layout.side-by-side", title: "Layout: 2 side by side", defaultKeys: [], run: () => runLayout("side-by-side") },
  { id: "layout.stacked", title: "Layout: 2 stacked", defaultKeys: [], run: () => runLayout("stacked") },
  { id: "layout.one-two", title: "Layout: 1 + 2", defaultKeys: [], run: () => runLayout("one-two") },
  { id: "layout.two-one", title: "Layout: 2 + 1", defaultKeys: [], run: () => runLayout("two-one") },
  { id: "layout.grid", title: "Layout: 2 × 2 grid", defaultKeys: [], run: () => runLayout("grid") },
  { id: "layout.columns", title: "Layout: 3 columns", defaultKeys: [], run: () => runLayout("columns") },
  { id: "changeTheme", title: "Change theme…", defaultKeys: [], run: () => pickTheme() },
  { id: "splitRight", title: "Split right", defaultKeys: ["ctrl+shift+d"], run: () => splitActive("row") },
  { id: "splitDown", title: "Split down", defaultKeys: ["ctrl+shift+e"], run: () => splitActive("col") },
  ...DIRS.map(([d, k]): Action => ({ id: `focusPane${d}`, title: `Focus pane ${k}`, defaultKeys: [`ctrl+alt+${k}`], run: () => focusDirection(`Arrow${d}`) })),
  // tabs (surfaces)
  { id: "newSurface", title: "New tab", defaultKeys: ["ctrl+shift+t"], run: () => { newTabInActivePane(); } },
  { id: "closeSurface", title: "Close tab", defaultKeys: ["ctrl+shift+w"], run: () => { closeCurrentSurface(); } },
  { id: "reopenClosedTab", title: "Reopen closed tab", defaultKeys: ["ctrl+alt+shift+t"], run: () => { reopenClosedTab(); } },
  { id: "nextTab", title: "Next tab", defaultKeys: ["ctrl+alt+shift+]"], run: () => cycleTab(1) },
  { id: "previousTab", title: "Previous tab", defaultKeys: ["ctrl+alt+shift+["], run: () => cycleTab(-1) },
  ...range(8).map((n): Action => ({ id: `selectTab${n}`, title: `Go to tab ${n}`, defaultKeys: [`alt+${n}`], run: () => selectTabIndex(n - 1) })),
  { id: "selectLastTab", title: "Go to last tab", defaultKeys: ["alt+9"], run: () => selectTabIndex(8) },
  {
    id: "renameTab", title: "Rename tab", defaultKeys: ["ctrl+shift+r"], when: "terminal",
    run: () => { const ws = activeWorkspace(); const s = ws && currentSurface(ws); if (s) startTabRename(s.id); },
  },
  ...DIRS.map(([d, k]): Action => ({ id: `moveTab${d}`, title: `Move tab to the pane ${k}`, defaultKeys: [`ctrl+alt+shift+${k}`], run: () => moveCurrentSurface(`Arrow${d}`) })),
  // notifications
  { id: "nextChat", title: "Next chat in this workspace", defaultKeys: ["alt+shift+down"], run: () => stepOpenChat(1) },
  { id: "expandChats", title: "Show this workspace's chats", defaultKeys: ["alt+shift+right"], run: () => { const ws = activeWorkspace(); if (ws) toggleTree(ws, true); } },
  { id: "collapseChats", title: "Hide this workspace's chats", defaultKeys: ["alt+shift+left"], run: () => { const ws = activeWorkspace(); if (ws) toggleTree(ws, false); } },
  { id: "showHiddenChats", title: "Show hidden chats", defaultKeys: [], run: () => { showHiddenChats(); } },
  { id: "previousChat", title: "Previous chat in this workspace", defaultKeys: ["alt+shift+up"], run: () => stepOpenChat(-1) },
  { id: "jumpToUnread", title: "Jump to an agent that needs you / latest unread", defaultKeys: ["ctrl+shift+u"], run: () => { jumpToUnread(); } },
  { id: "agentNavigator", title: "Agents: who needs you", defaultKeys: ["ctrl+shift+a"], run: () => { toggleNavigator(); } },
  { id: "toggleNotifications", title: "Show notifications", defaultKeys: ["ctrl+shift+i"], run: () => { togglePanel(); } },
  { id: "toggleUnread", title: "Toggle unread on this tab", defaultKeys: ["ctrl+alt+shift+u"], run: () => { toggleUnreadCurrent(); } },
  { id: "jumpToLastPrompted", title: "Jump to the last prompted tab", defaultKeys: ["ctrl+alt+shift+b"], run: () => { jumpToLastPrompted(); } },
  { id: "chatQueue", title: "Queue for this chat", defaultKeys: ["ctrl+alt+shift+j"], run: () => { openQueue(); } },
  { id: "insertSnippet", title: "Insert snippet…", defaultKeys: ["ctrl+alt+shift+s"], run: () => { pickSnippet(); } },
  { id: "saveTemplate", title: "Save workspace as template", defaultKeys: [], run: () => { saveAsTemplate(); } },
  { id: "newFromTemplate", title: "New workspace from template", defaultKeys: [], run: () => { pickTemplate(); } },
  { id: "shortcutSheet", title: "Keyboard shortcuts", defaultKeys: ["ctrl+shift+/"], run: () => { openShortcutSheet(); } },
  { id: "stopAllAgents", title: "Stop all agents (Ctrl+C)", defaultKeys: [], run: () => { stopAllAgents(); } },
  { id: "usageDashboard", title: "Usage dashboard", defaultKeys: ["ctrl+alt+shift+m"], run: () => { openDashboard(); } },
  // terminal and pane commands
  { id: "fontBigger", title: "Bigger font (all terminals)", defaultKeys: ["ctrl+shift+="], when: "terminal", run: () => font(currentFontSize() + 1) },
  { id: "fontSmaller", title: "Smaller font (all terminals)", defaultKeys: ["ctrl+shift+-"], when: "terminal", run: () => font(currentFontSize() - 1) },
  { id: "fontReset", title: "Reset font size", defaultKeys: ["ctrl+shift+0"], when: "terminal", run: () => font(null) },
  { id: "clearScreen", title: "Clear screen (keep scrollback)", defaultKeys: ["ctrl+shift+k"], when: "terminal", run: () => { clearScreen(); } },
  { id: "zoomPane", title: "Zoom pane (toggle)", defaultKeys: ["ctrl+alt+shift+enter"], run: () => toggleZoom() },
  { id: "equalizeSplits", title: "Equalize splits", defaultKeys: ["ctrl+alt+shift+="], run: () => equalizeWorkspace() },
  ...([["Left", "h"], ["Right", "l"], ["Up", "k"], ["Down", "j"]] as const).map(([d, k]): Action => ({
    id: `resizePane${d}`, title: `Resize pane: divider ${d.toLowerCase()}`, defaultKeys: [`alt+shift+${k}`],
    run: () => resizeActive(d.toLowerCase() as "left" | "right" | "up" | "down"),
  })),
  ...range(9).map((n): Action => ({ id: `focusPane${n}`, title: `Focus pane ${n}`, defaultKeys: [`ctrl+alt+${n}`], run: () => focusPaneIndex(n - 1) })),
  { id: "toggleSidebar", title: "Toggle sidebar", defaultKeys: ["ctrl+shift+b"], run: () => { toggleSidebarAction(); } },
  { id: "moveWorkspaceUp", title: "Move workspace up", defaultKeys: ["ctrl+alt+shift+pageup"], run: () => { if (activeId) moveWorkspace(activeId, "up"); } },
  { id: "moveWorkspaceDown", title: "Move workspace down", defaultKeys: ["ctrl+alt+shift+pagedown"], run: () => { if (activeId) moveWorkspace(activeId, "down"); } },
  { id: "readOldestUnread", title: "Mark oldest unread read, jump to the next", defaultKeys: ["ctrl+alt+u"], run: () => { readOldestJumpNext(); } },
  // find in terminal (in a browser, the page's own Ctrl+F)
  { id: "find", title: "Find in terminal", defaultKeys: ["ctrl+shift+f"], when: "terminal", run: () => { openFind(); } },
  { id: "findNext", title: "Find next", defaultKeys: ["ctrl+shift+g"], when: "terminal", run: () => findStep(1) },
  { id: "findPrevious", title: "Find previous", defaultKeys: ["ctrl+alt+shift+g"], when: "terminal", run: () => findStep(-1) },
  // palette
  { id: "commandPalette", title: "Command palette", defaultKeys: ["ctrl+alt+shift+p"], run: () => openPalette("commands") },
  { id: "workspaceSwitcher", title: "Switch workspace…", defaultKeys: ["ctrl+shift+p"], run: () => openPalette("workspaces") },
  // settings
  { id: "reloadConfig", title: "Reload settings (muxbird.json)", defaultKeys: ["ctrl+alt+shift+,"], run: () => { loadConfig(); } },
  { id: "openSettings", title: "Settings", defaultKeys: ["ctrl+shift+,"], run: () => { openSettingsScreen(); } },
  { id: "openSettingsFile", title: "Open settings file (muxbird.json)", defaultKeys: [], run: () => { openSettings(); } },
  // session
  { id: "reopenPreviousSession", title: "Reopen previous session", defaultKeys: ["ctrl+alt+shift+o"], run: () => { reopenPrevious(); } },
  // browser
  { id: "newBrowserTab", title: "New browser tab", defaultKeys: ["ctrl+alt+shift+l"], run: () => openBrowser("tab") },
  { id: "splitBrowserRight", title: "Split browser right", defaultKeys: ["ctrl+alt+shift+d"], run: () => openBrowser("right") },
  { id: "splitBrowserDown", title: "Split browser down", defaultKeys: ["ctrl+alt+shift+e"], run: () => openBrowser("down") },
  { id: "focusAddressBar", title: "Focus address bar", defaultKeys: ["ctrl+shift+l"], when: "browser", run: withBrowser((b) => focusAddressBar(b)) },
  { id: "browserBack", title: "Back", defaultKeys: ["ctrl+shift+[", "alt+left"], when: "browser", run: withBrowser((b) => back(b)) },
  { id: "browserForward", title: "Forward", defaultKeys: ["ctrl+shift+]", "alt+right"], when: "browser", run: withBrowser((b) => forward(b)) },
  // in a browser, Ctrl+Shift+R reloads (as ⌘R in cmux); in a terminal it renames the tab
  { id: "reloadPage", title: "Reload page", defaultKeys: ["f5", "ctrl+shift+r"], when: "browser", run: withBrowser((b) => reload(b, false)) },
  { id: "hardReloadPage", title: "Hard reload page", defaultKeys: ["ctrl+f5"], when: "browser", run: withBrowser((b) => reload(b, true)) },
  { id: "zoomIn", title: "Zoom in (page)", defaultKeys: ["ctrl+shift+="], when: "browser", run: withBrowser((b) => zoom(b, 1)) },
  { id: "zoomOut", title: "Zoom out (page)", defaultKeys: ["ctrl+shift+-"], when: "browser", run: withBrowser((b) => zoom(b, -1)) },
  { id: "zoomReset", title: "Reset zoom (page)", defaultKeys: ["ctrl+shift+0"], when: "browser", run: withBrowser((b) => zoom(b, 0)) },
  { id: "devtools", title: "Developer tools", defaultKeys: ["ctrl+alt+shift+i", "f12"], when: "browser", run: withBrowser((b) => devtools(b)) },
  // shortcut: opens DevTools only; WebView2 can't pick its Console panel
  { id: "jsConsole", title: "JavaScript console", defaultKeys: ["ctrl+alt+shift+c"], when: "browser", run: withBrowser((b) => devtools(b)) },
];

/** Ctrl+Shift+O: a native folder picker → a new workspace there. */
export async function openFolder() {
  const folder = await pickFolder("Open folder in a new workspace");
  if (typeof folder === "string") await openFolderWorkspace(folder);
}

function font(size: number | null) {
  setFontSize(size);
  refreshTerminals();
}

function clearScreen() {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  if (s?.kind === "terminal") s.handle?.clearScreen();
}

/** Ctrl+Shift+B: full sidebar ⇄ the rail (or hidden: sidebar.collapsed). sidebar.visible in the config is the start state. */
function toggleSidebarAction() { toggleSidebar(); }

// --- bindings ----------------------------------------------------------------------------------------------

const byId = new Map(actions.map((a) => [a.id, a]));
let bindings = new Map<string, Binding[]>();

/** Defaults + overrides from the config (`shortcuts.bindings`). Returns warnings; bad entries keep the default. */
export function applyBindings(overrides: Record<string, unknown> = {}): string[] {
  const warnings: string[] = [];
  const next = new Map<string, Binding[]>();
  for (const a of actions) next.set(a.id, a.defaultKeys.map((k) => [parseKey(k)!]));
  for (const [id, v] of Object.entries(overrides)) {
    if (!byId.has(id)) { warnings.push(`shortcuts.bindings: unknown action "${id}"`); continue; }
    const r = parseBindingValue(v);
    if (r.ok) next.set(id, r.bindings);
    else warnings.push(`shortcuts.bindings.${id}: ${r.error}`);
  }
  const conflicts = findConflicts(actions.map((a) => ({ id: a.id, when: a.when ?? "always", bindings: next.get(a.id)! })));
  warnings.push(...conflicts.map((c) => `shortcut conflict: ${c}`));
  bindings = next;
  // web pages see keys first; Rust needs every key (or chord prefix) the browser context owns
  const pageKeys = new Set<string>();
  for (const a of actions) if (a.when !== "terminal") for (const b of bindings.get(a.id)!) pageKeys.add(b[0]);
  invoke("set_app_shortcuts", { keys: [...pageKeys] }).catch(() => {});
  return warnings;
}

/** The action's keys for display ("ctrl+shift+t", chords as "ctrl+b c"); "" if unbound. */
/** The action (other than `except`) a single key is bound to, if any (the settings screen's conflict warning). */
export function bindingOwner(canon: string, except: string): string | null {
  for (const [id, list] of bindings) if (id !== except && list.some((b) => b.length === 1 && b[0] === canon)) return id;
  return null;
}

export const keyLabel = (id: string) => (bindings.get(id) ?? []).map(formatBinding).join(", ");

export const context = (): When => (currentBrowser() ? "browser" : "terminal");
const inContext = (a: Action, ctx: When) => (a.when ?? "always") === "always" || a.when === ctx;

function lookup(seq: string[], ctx: When): { action?: Action; prefix?: boolean } {
  let prefix = false;
  for (const a of actions) {
    if (!inContext(a, ctx)) continue;
    for (const b of bindings.get(a.id) ?? []) {
      if (b.join(" ") === seq.join(" ")) return { action: a };
      if (b.length > seq.length && b.slice(0, seq.length).join(" ") === seq.join(" ")) prefix = true;
    }
  }
  return { prefix };
}

/** Runs an action; a throw or a rejected promise is logged with the action's id (not just the generic banner). */
function runLogged(a: Action) {
  try {
    const r: unknown = a.run();
    if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch((e) => logError(`action ${a.id}`, e, "warn"));
  } catch (e) {
    logError(`action ${a.id}`, e, "warn");
  }
}

export function runAction(id: string) {
  const a = byId.get(id);
  if (a) runLogged(a);
}

// --- chords (a prefix key, then a second key within 1.5s) -----------------------------------------------------

let pending: string | null = null;
let pendingTimer: number | undefined;
const hint = document.createElement("div");
hint.className = "chord-hint";
document.body.appendChild(hint);

function setPending(key: string | null) {
  pending = key;
  clearTimeout(pendingTimer);
  hint.classList.toggle("show", !!key);
  if (key) {
    hint.textContent = `${formatBinding([key])} …`;
    pendingTimer = window.setTimeout(() => setPending(null), 1500);
  }
}

/** DOM event → key. AltGr (Ctrl+Alt on many layouts) types characters, so it is never a shortcut. */
export function eventKey(e: KeyboardEvent): KeyLike | null {
  if (e.ctrlKey && e.altKey && e.getModifierState("AltGraph")) return null;
  return { code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey };
}

/** True if the app owns this key (xterm and the page must not see it). Doesn't run anything. */
export function isAppKey(e: KeyboardEvent): boolean {
  const k = eventKey(e);
  if (!k) return false;
  if (pending) return true;
  if (MODIFIER_CODES.includes(k.code)) return false;
  const r = lookup([canonical(k)], context());
  return !!(r.action || r.prefix);
}

/** Runs the action for this key (or starts/finishes a chord). Returns true if the key was consumed. */
export function handleKey(k: KeyLike, fromPage = false): boolean {
  if (MODIFIER_CODES.includes(k.code)) return false;
  const key = canonical(k);
  const ctx = context();
  if (pending) {
    const seq = [pending, key];
    setPending(null);
    const hit = lookup(seq, ctx).action; if (hit) runLogged(hit);
    return true; // the second key of a chord is always swallowed (as in tmux)
  }
  const r = lookup([key], ctx);
  if (r.action) { runLogged(r.action); return true; }
  if (r.prefix) {
    setPending(key);
    if (fromPage) ensureMainFocus(); // the second key must reach the main UI, not the page
    return true;
  }
  return false;
}
