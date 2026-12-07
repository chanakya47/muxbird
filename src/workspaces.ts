import { playAttention } from "./sound";
import { record } from "./activity";
import { invoke } from "@tauri-apps/api/core";
import { sendNotification } from "@tauri-apps/plugin-notification";
import { createTerminal } from "./terminal";
import {
  equalize, nearestSplit,
  activeSurface, tabsAlways, splitRoot, allPanes, allSurfaces, detachSurface, findPane, findSurface, insertSurface, minSize, moveSurface,
  parentOf, removePane, splitPane, DIVIDER, type Node, type Pane, type Split, type Surface, type BrowserSurface,
  chatName, type DiffSurface,
} from "./panes";
import { queuePhoneAlert, startPhoneAlerts } from "./phonealerts";
import { buildDiffDom, loadDiff, refreshDiffOnOpen } from "./diffview";
import { alertTitle } from "./phone";
import type { Usage } from "./usage";
import { renderTabBar } from "./tabbar";
import { endAtContent, type Agent as SavedAgent, type LayoutJson, type SnapshotJson, type SurfaceJson } from "./sessionmodel";
import { AGENT_INFO, isAgentKind, nextAgent, titleWorking, type AgentEvent } from "./agents";
import { buildBrowserDom, startBrowser, closeBrowser, focusWebview, ensureMainFocus, scheduleSync, navigate, setOverlay } from "./browser";
import { recordNotification, markSurfaceRead, markAllHistoryRead, panelOpen } from "./notifpanel";
import { cfg, newWorkspaceFolder } from "./configmodel";
import { logError } from "./log";

export type StatusPill = { text: string; icon?: string; color?: string; priority: number };
export type LogLevel = "info" | "progress" | "success" | "warning" | "error";
export type LogLine = { level: LogLevel; source?: string; text: string; time: number };

export interface Workspace {
  id: string;
  name: string;
  root: Node;
  activePaneId: string;
  exited: boolean;
  el: HTMLElement; // container that holds the rendered layout
  status: Map<string, StatusPill>;
  progress: { value: number; label?: string } | null;
  log: LogLine[]; // ring buffer, newest last
  lastBrowserId: string | null; // most recently used browser surface (link opening, `mb browser` default)
  chatsOpen?: boolean; // chat tree expanded (undefined = the sidebar.chatTree setting)
  recentOpen?: boolean; // its "Recent" part
  zoomedPaneId?: string | null; // pane zoom (Ctrl+Alt+Shift+Enter): that pane fills the workspace
  color?: string | null; // a cmux color name or #rrggbb (sidebar rail + tint); saved in the session
}

export const workspaces: Workspace[] = [];
export let activeId: string | null = null;
/** Surface recorded by the Claude `prompt` hook (Ctrl+Alt+Shift+B jumps back to it). */
let lastPrompted: string | null = null;
type Closed = { workspaceId: string; paneId: string; index: number; name: string | null; cwd: string };
const closedStack: Closed[] = []; // max 20, for Ctrl+Alt+Shift+T

let onChange: () => void = () => {};
export function setOnChange(fn: () => void) { onChange = fn; }

let container: HTMLElement;
export function setContainer(el: HTMLElement) { container = el; }

export const activeWorkspace = () => workspaces.find((w) => w.id === activeId);
export const activePane = (ws: Workspace) => findPane(ws.root, ws.activePaneId);
/** The surface you'd type into in this workspace. */
export const currentSurface = (ws: Workspace) => {
  const p = activePane(ws);
  return p ? activeSurface(p) : undefined;
};

export function locateSurface(surfaceId: string): { ws: Workspace; pane: Pane; surface: Surface } | null {
  for (const ws of workspaces) {
    const hit = findSurface(ws.root, surfaceId);
    if (hit) return { ws, ...hit };
  }
  return null;
}

export function locatePane(paneId: string): { ws: Workspace; pane: Pane } | null {
  for (const ws of workspaces) {
    const pane = findPane(ws.root, paneId);
    if (pane) return { ws, pane };
  }
  return null;
}

function nextName(): string {
  const used = new Set(workspaces.map((w) => w.name));
  let n = 1;
  while (used.has(`Workspace ${n}`)) n++;
  return `Workspace ${n}`;
}

// --- building blocks ----------------------------------------------------------------

/** pane.el = .pane > (.tabbar, .surfaces > .surface*) */
function makePane(ws: Workspace): Pane {
  const el = document.createElement("div");
  el.className = "pane";
  const id = crypto.randomUUID();
  el.dataset.paneId = id;
  const bar = document.createElement("div");
  bar.className = "tabbar";
  const host = document.createElement("div");
  host.className = "surfaces";
  el.append(bar, host);
  const pane: Pane = { kind: "pane", id, surfaces: [], activeSurfaceId: "", el };
  // capture: runs before xterm's own handlers, so a click anywhere in the pane activates it
  el.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest("input, .find-bar")) return; // don't steal focus from a rename box / find bar
    activatePane(ws, pane.id);
  }, true);
  return pane;
}

const hostOf = (pane: Pane) => pane.el.querySelector<HTMLElement>(".surfaces")!;

/** A surface without its terminal/webview yet; startSurface fills in the rest. */
function makeSurface(kind: Surface["kind"] = "terminal", name: string | null = null, url = ""): Surface {
  const el = document.createElement("div");
  el.className = "surface";
  const id = crypto.randomUUID(); // terminals: also the PTY id; browsers: webview "browser-<id>"
  el.dataset.surfaceId = id;
  const base = { kind, id, name, title: "", cwd: "", branch: null, ports: [], el, exited: false, unread: 0, lastNotif: null, agent: null, shell: null };
  if (kind === "terminal") return base as unknown as Surface;
  if (kind === "diff") {
    const d = { ...base, root: "", base: "", prefix: "", worktrees: [], selected: 0 } as unknown as DiffSurface;
    buildDiffDom(d);
    return d;
  }
  const b = { ...base, url, canGoBack: false, canGoForward: false, loading: url !== "about:blank", // a blank page never reports "loaded": no spinner for ever
    zoom: 1 } as unknown as BrowserSurface;
  buildBrowserDom(b);
  return b;
}

const ready = new Set<string>(); // surfaces whose shell has shown its first prompt
const readyWaiters = new Map<string, (() => void)[]>();

/** Resolves once the shell has shown its first prompt (or after `ms`). */
export function whenReady(s: Surface, ms = 5000): Promise<void> {
  if (ready.has(s.id)) return Promise.resolve();
  return new Promise((resolve) => {
    const list = readyWaiters.get(s.id) ?? [];
    list.push(resolve);
    readyWaiters.set(s.id, list);
    setTimeout(resolve, ms);
  });
}

/** Starts the surface's shell or webview. Its element must already be in the layout so it opens at its real size. */
async function startSurface(ws: Workspace, s: Surface, cwd?: string, restoreText?: string) {
  if (s.kind === "diff") {
    await loadDiff(s);
    return;
  }
  if (s.kind === "browser") {
    ws.lastBrowserId = s.id;
    await startBrowser(s, s.url || "about:blank");
    if (ws.id === activeId && currentSurface(ws) === s) focusCurrent(ws);
    return;
  }
  // until the shell reports its folder, assume the one we asked for, so an immediate split inherits it
  if (cwd) s.cwd = cwd;
  const handle = await createTerminal(s.el, false, cwd, ws.id, s.id, s.shell, {
    onLocalLink: (url) => openLocalUrl(ws, s.id, url),
    onCwd: (c) => {
      if (!ready.has(s.id)) {
        ready.add(s.id);
        readyWaiters.get(s.id)?.forEach((r) => r());
        readyWaiters.delete(s.id);
      }
      setSurfaceCwd(s, c);
    },
    onNotify: (title, body) => {
      notify(s.id, title, body);
      applyAgent(s, { type: "osc" }); // an agent's own terminal notification = it waits for you
    },
    onOutput: (n) => countOutput(s.id, n),
    onInput: () => { if (s.kind === "terminal") s.typedAt = Date.now(); },
    onTitle: (t) => {
      // ConPTY's default title is the shell's exe path: treat it as "no title" so the label falls back to the folder
      s.title = /\\(pwsh|powershell|cmd)\.exe$/i.test(t) ? "" : t;
      const working = titleWorking(s.title); // Claude: a spinner glyph while it works, ✳ when not
      if (working !== null) applyAgent(s, { type: "title", working });
      refreshSurface(s);
    },
  }, restoreText).catch((e) => {
    // the shell didn't start (a saved shell that was uninstalled, a bad terminal.shell): say so in the pane, and don't
    // let one pane stop the rest of a restore
    logError("shell start", e, "warn");
    if (!s.exited) {
      s.el.replaceChildren(Object.assign(document.createElement("div"), { className: "surface-error", textContent: `This terminal could not start: ${e instanceof Error ? e.message : String(e)}` }));
    }
    return null;
  });
  if (!handle) return;
  if (s.exited) return handle.dispose(); // closed while starting
  Object.assign(s, { term: handle.term, fitAddon: handle.fitAddon, handle });
  syncWorkspace(ws); // turns WebGL on if it's visible
  if (ws.id === activeId && currentSurface(ws) === s) focusCurrent(ws);
}

// --- rendering ---------------------------------------------------------------------

const basis = (ratio: number) => `0 0 calc(${ratio * 100}% - 2px)`;

function build(node: Node): HTMLElement {
  if (node.kind === "pane") return node.el; // reused: moving it keeps the terminals and their scrollback
  const el = document.createElement("div");
  el.className = `split ${node.dir}`;
  node.el = el;
  const a = build(node.a);
  const b = build(node.b);
  a.style.flex = basis(node.ratio);
  b.style.flex = "1 1 0";
  el.append(a, makeDivider(node, el, a), b);
  return el;
}

function makeDivider(node: Split, splitEl: HTMLElement, aEl: HTMLElement): HTMLElement {
  const div = document.createElement("div");
  div.className = "divider";
  const row = node.dir === "row";
  div.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    div.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging");
    document.body.style.cursor = row ? "col-resize" : "row-resize";
    setOverlay("divider", true); // a native webview would swallow the pointer and lag behind
    const move = (ev: PointerEvent) => {
      const r = splitEl.getBoundingClientRect();
      const size = row ? r.width : r.height;
      const pos = row ? ev.clientX - r.left : ev.clientY - r.top;
      // each side keeps the minimum of its whole subtree (+ half the divider)
      const minA = minSize(node.a, node.dir) + DIVIDER / 2;
      const minB = minSize(node.b, node.dir) + DIVIDER / 2;
      node.ratio = Math.min(Math.max(pos / size, minA / size), 1 - minB / size);
      aEl.style.flex = basis(node.ratio); // the terminals' ResizeObservers refit (debounced)
    };
    const up = () => {
      div.removeEventListener("pointermove", move);
      div.removeEventListener("pointerup", up);
      div.removeEventListener("lostpointercapture", up);
      document.body.classList.remove("dragging");
      document.body.style.cursor = "";
      setOverlay("divider", false);
      onChange(); // the ratio is part of the saved session
    };
    div.addEventListener("pointermove", move);
    div.addEventListener("pointerup", up);
    div.addEventListener("lostpointercapture", up);
  });
  div.addEventListener("dblclick", () => {
    node.ratio = 0.5;
    aEl.style.flex = basis(0.5);
  });
  return div;
}

export function render(ws: Workspace) {
  const root = build(ws.root);
  root.style.flex = "1 1 0";
  ws.el.replaceChildren(root);
  syncWorkspace(ws);
}

/** Tab bar, which surface is shown, WebGL (only the visible surface of each visible pane), ring. */
export function syncPane(ws: Workspace, pane: Pane) {
  const shown = ws.id === activeId;
  const current = activeSurface(pane);
  pane.el.classList.toggle("tabs", tabsAlways.on || pane.surfaces.length > 1);
  pane.el.classList.toggle("notified", pane.surfaces.some((s) => s.unread > 0));
  for (const s of pane.surfaces) {
    const visible = s === current;
    s.el.classList.toggle("active", visible);
    if (s.kind === "terminal") s.handle?.setWebgl(shown && visible);
  }
  renderTabBar(ws, pane);
  scheduleSync(); // native browser webviews follow their placeholders / visibility
}

export const syncAllWorkspaces = () => workspaces.forEach(syncWorkspace);

export function syncWorkspace(ws: Workspace) {
  const panes = allPanes(ws.root);
  ws.el.classList.toggle("multi", panes.length > 1);
  for (const p of panes) {
    p.el.classList.toggle("active", p.id === ws.activePaneId);
    syncPane(ws, p);
  }
}

/** A surface's label/dot changed: redraw just its tab bar and the sidebar. */
export function refreshSurface(s: Surface) {
  const loc = locateSurface(s.id);
  if (loc) renderTabBar(loc.ws, loc.pane);
  onChange();
}

// --- workspaces --------------------------------------------------------------------

export async function createWorkspace(opts: { cwd?: string; name?: string; shell?: string | null } = {}): Promise<Workspace> {
  const el = document.createElement("div");
  el.className = "ws-container";
  container.appendChild(el);
  const ws: Workspace = {
    id: crypto.randomUUID(), name: opts.name?.trim() || nextName(), root: null as unknown as Node,
    activePaneId: "", exited: false, el, status: new Map(), progress: null, log: [], lastBrowserId: null,
  };
  const pane = makePane(ws);
  const s = makeSurface();
  if (s.kind === "terminal") s.shell = opts.shell ?? null; // splits inherit it
  insertSurface(pane, s);
  hostOf(pane).append(s.el);
  ws.root = pane;
  ws.activePaneId = pane.id;
  el.appendChild(pane.el);
  pane.el.style.flex = "1 1 0";
  // app.newWorkspacePlacement: at the end, or right after the current one
  const after = cfg().app.newWorkspacePlacement === "afterCurrent" ? workspaces.findIndex((w) => w.id === activeId) + 1 : 0;
  workspaces.splice(after > 0 ? after : workspaces.length, 0, ws);
  selectWorkspace(ws.id);
  await startSurface(ws, s, opts.cwd ?? newWorkspaceFolder()); // app.defaultWorkspacePath, else %USERPROFILE%
  return ws;
}

/** When each workspace was last switched to (the Ctrl+Shift+P switcher's order). */
export const lastUsed = new Map<string, number>();

export function selectWorkspace(id: string) {
  const ws = workspaces.find((w) => w.id === id);
  if (!ws) return;
  lastUsed.set(id, performance.now());
  const prev = activeWorkspace();
  if (prev === ws) return focusCurrent(ws); // no re-render: it would break a double-click rename
  if (prev) unzoom(prev); // leaving a workspace unzooms it
  activeId = id;
  for (const w of workspaces) w.el.classList.toggle("active", w === ws);
  if (prev) syncWorkspace(prev); // drops its WebGL contexts (browsers cap them at ~16)
  syncWorkspace(ws);
  for (const s of allSurfaces(ws.root)) if (s.kind === "terminal") s.handle?.fit();
  focusCurrent(ws);
  onChange();
}

/** Focuses the workspace's current surface; looking at a surface clears its notifications. */
function focusCurrent(ws: Workspace) {
  const s = currentSurface(ws);
  if (!s) return;
  if (s.kind === "terminal") {
    ensureMainFocus(); // a web page may hold native focus
    s.term?.focus();
  } else if (s.kind === "diff") {
    ensureMainFocus();
    s.el.focus();
    // the agents keep working while this tab sits in the background: show their latest changes whenever it is opened
    refreshDiffOnOpen(s);
  } else {
    ws.lastBrowserId = s.id;
    focusWebview(s);
  }
  clearUnread(s);
}

/** Back to the current surface of the active workspace (after a rename box etc.). */
export function refocusCurrent() {
  const ws = activeWorkspace();
  if (ws) focusCurrent(ws);
}

/** The page itself got focus (click into the webview): make its surface current without re-focusing it. */
export function focusFromWebview(surfaceId: string) {
  const loc = locateSurface(surfaceId);
  if (!loc) return;
  const { ws, pane, surface } = loc;
  ws.lastBrowserId = surface.id;
  if (ws.activePaneId !== pane.id || pane.activeSurfaceId !== surface.id) {
    ws.activePaneId = pane.id;
    pane.activeSurfaceId = surface.id;
    syncWorkspace(ws);
    onChange();
  }
  clearUnread(surface);
}

function clearUnread(s: Surface) {
  if (!s.unread) return;
  s.unread = 0;
  markSurfaceRead(s.id);
  const loc = locateSurface(s.id);
  if (loc) syncPane(loc.ws, loc.pane);
  onChange();
}

export function closeWorkspace(id: string) {
  const i = workspaces.findIndex((w) => w.id === id);
  if (i < 0) return;
  const [ws] = workspaces.splice(i, 1);
  ws.exited = true;
  for (const s of allSurfaces(ws.root)) disposeSurface(s);
  ws.el.remove();
  if (workspaces.length === 0) {
    activeId = null;
    createWorkspace();
    return;
  }
  if (activeId === id) {
    activeId = null; // the closed one: nothing to unload
    selectWorkspace(workspaces[Math.min(i, workspaces.length - 1)].id);
  } else onChange();
}

export function renameWorkspace(id: string, name: string) {
  const ws = workspaces.find((w) => w.id === id);
  if (ws && name.trim()) ws.name = name.trim();
  onChange();
}

export function selectIndex(i: number) {
  if (workspaces[i]) selectWorkspace(workspaces[i].id);
}

export function selectRelative(step: number) {
  const i = workspaces.findIndex((w) => w.id === activeId);
  const n = workspaces.length;
  selectIndex((i + step + n) % n);
}

// --- panes ---------------------------------------------------------------------------

export function activatePane(ws: Workspace, paneId: string) {
  if (ws.zoomedPaneId && ws.zoomedPaneId !== paneId) unzoom(ws); // focus moved to a hidden pane
  if (ws.activePaneId !== paneId) {
    ws.activePaneId = paneId;
    syncWorkspace(ws);
    onChange(); // the sidebar shows the current surface's cwd/branch
  }
  focusCurrent(ws);
}

export async function splitActive(dir: Split["dir"]) {
  const ws = activeWorkspace();
  if (ws) await splitAt(ws, ws.activePaneId, dir);
}

/** Splits a pane; the new pane's shell inherits the folder and becomes active (its workspace is shown).
 *  `first` puts the new pane before the old one (split left/up). */
export async function splitAt(
  ws: Workspace, paneId: string, dir: Split["dir"], first = false, kind: Surface["kind"] = "terminal", url = "", cwdOverride?: string,
) {
  const from = findPane(ws.root, paneId);
  if (!from) throw new Error("no such pane");
  unzoom(ws);
  const cwd = cwdOverride ?? activeSurface(from)?.cwd;
  selectWorkspace(ws.id);
  const pane = makePane(ws);
  const s = makeSurface(kind, null, url);
  const src = activeSurface(from); // the new pane runs the same shell as the one it splits (like its folder)
  if (s.kind === "terminal" && src?.kind === "terminal") s.shell = src.shell;
  insertSurface(pane, s);
  hostOf(pane).append(s.el);
  ws.root = splitPane(ws.root, paneId, dir, pane, first);
  ws.activePaneId = pane.id;
  render(ws); // place the element first so the terminal opens at its real size
  onChange();
  await startSurface(ws, s, cwd);
  return { pane, surface: s };
}

/** Removes a pane from the layout (closing any surfaces still in it). */
export function closePane(ws: Workspace, paneId: string) {
  const pane = findPane(ws.root, paneId);
  if (!pane) return;
  unzoom(ws);
  const parent = parentOf(ws.root, paneId);
  for (const s of pane.surfaces) disposeSurface(s);
  const root = removePane(ws.root, paneId);
  if (!root) return closeWorkspace(ws.id);
  pane.el.remove();
  ws.root = root;
  if (ws.activePaneId === paneId && parent) {
    const sibling = parent.a.id === paneId ? parent.b : parent.a;
    ws.activePaneId = allPanes(sibling)[0].id;
  }
  render(ws);
  if (ws.id === activeId) focusCurrent(ws);
  onChange();
}

/** The nearest pane whose center lies in that direction (Ctrl+Alt+Arrow logic). */
function neighbourPane(ws: Workspace, code: string): Pane | null {
  const center = (p: Pane) => {
    const r = p.el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  const panes = allPanes(ws.root);
  const cur = panes.find((p) => p.id === ws.activePaneId);
  if (!cur) return null;
  const c = center(cur);
  const inDir: Record<string, (dx: number, dy: number) => boolean> = {
    ArrowLeft: (dx) => dx < 0, ArrowRight: (dx) => dx > 0,
    ArrowUp: (_, dy) => dy < 0, ArrowDown: (_, dy) => dy > 0,
  };
  let best: Pane | null = null;
  let bestDist = Infinity;
  for (const p of panes) {
    if (p === cur) continue;
    const o = center(p);
    const dx = o.x - c.x, dy = o.y - c.y;
    if (!inDir[code]?.(dx, dy)) continue;
    const d = Math.hypot(dx, dy);
    if (d < bestDist) { best = p; bestDist = d; }
  }
  return best;
}

export function focusDirection(code: string) {
  const ws = activeWorkspace();
  const target = ws && neighbourPane(ws, code);
  if (ws && target) activatePane(ws, target.id);
}

// --- surfaces (tabs) ---------------------------------------------------------------

function disposeSurface(s: Surface) {
  if (s.exited) return;
  s.exited = true;
  if (s.kind === "terminal") s.handle?.dispose(); // undefined while the shell is still starting
  else if (s.kind === "browser") closeBrowser(s); // destroys the native webview
  s.el.remove();
  ready.delete(s.id);
  readyWaiters.get(s.id)?.forEach((r) => r()); // anyone still waiting for this shell stops waiting now
  readyWaiters.delete(s.id);
  outBuckets.delete(s.id);
  outActive.delete(s.id);
  scheduleSync();
}

/** New tab in a pane (default: after the others). Terminals start in `cwd` (default: the pane's current folder). */
export async function newTab(
  ws: Workspace, pane: Pane,
  opts: {
    cwd?: string; name?: string | null; index?: number; kind?: Surface["kind"]; url?: string; shell?: string | null;
    diff?: Pick<DiffSurface, "root" | "base" | "prefix" | "worktrees">; background?: boolean;
  } = {},
) {
  const cwd = opts.cwd ?? activeSurface(pane)?.cwd;
  const s = makeSurface(opts.kind ?? "terminal", opts.name ?? null, opts.url ?? "");
  if (s.kind === "terminal") s.shell = opts.shell ?? null; // null = the default shell (terminal.shell)
  if (s.kind === "diff" && opts.diff) Object.assign(s, opts.diff);
  const before = pane.activeSurfaceId;
  insertSurface(pane, s, opts.index);
  hostOf(pane).append(s.el);
  ws.activePaneId = pane.id;
  syncWorkspace(ws);
  onChange();
  if (opts.background) {
    // added behind the current tab (the spawn's Review tab): the agent stays in view
    pane.activeSurfaceId = before;
    syncWorkspace(ws);
  }
  await startSurface(ws, s, cwd || undefined);
  return s;
}

export async function newTabInActivePane(shell: string | null = null) {
  const ws = activeWorkspace();
  const pane = ws && activePane(ws);
  if (ws && pane) await newTab(ws, pane, { shell });
}

/** Shows a surface: switches workspace, pane and tab, focuses it and clears its unread. */
export function focusSurface(surfaceId: string) {
  const loc = locateSurface(surfaceId);
  if (!loc) return false;
  const { ws, pane, surface } = loc;
  // set the targets first, so switching workspace doesn't clear a different surface
  pane.activeSurfaceId = surface.id;
  ws.activePaneId = pane.id;
  syncWorkspace(ws);
  selectWorkspace(ws.id); // focuses + clears it (also when it's the current workspace)
  onChange();
  return true;
}

/** Closes every terminal tab whose folder is one of `folders` or inside it (mb spawn's clean-up). Returns how many. */
export function closeSurfacesIn(folders: string[]): number {
  const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const roots = folders.map(norm);
  const hits = workspaces.flatMap((ws) => allSurfaces(ws.root))
    .filter((s) => s.kind === "terminal" && roots.some((r) => norm(s.cwd) === r || norm(s.cwd).startsWith(r + "\\")));
  for (const s of hits) closeSurface(s.id, false);
  return hits.length;
}

/** Closes a tab; an emptied pane closes, and an emptied workspace closes (Ctrl+Shift+W). */
export function closeSurface(surfaceId: string, remember = true) {
  const loc = locateSurface(surfaceId);
  if (!loc) return;
  const { ws, pane, surface } = loc;
  const cwd = surface.cwd;
  if (surface.kind === "terminal" && surface.agent) record("closed", surface.id);
  disposeSurface(surface);
  const index = detachSurface(pane, surface.id);
  if (remember) {
    closedStack.push({ workspaceId: ws.id, paneId: pane.id, index, name: surface.name, cwd });
    if (closedStack.length > 20) closedStack.shift();
  }
  if (pane.surfaces.length === 0) return closePane(ws, pane.id);
  syncWorkspace(ws);
  if (ws.id === activeId) focusCurrent(ws);
  onChange();
}

export function closeCurrentSurface() {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  if (s) closeSurface(s.id);
}

/** pty-exit: the shell ended, so its tab closes (not remembered for reopening). */
export function closeSurfaceByPty(ptyId: string) {
  if (locateSurface(ptyId)) closeSurface(ptyId, false);
}

/** Ctrl+Alt+Shift+T: a new shell in the closed tab's folder, back in its pane and position if it still exists. */
export async function reopenClosedTab() {
  const c = closedStack.pop();
  if (!c) return;
  const loc = locatePane(c.paneId);
  const ws = loc?.ws ?? activeWorkspace();
  const pane = loc?.pane ?? (ws && activePane(ws));
  if (!ws || !pane) return;
  selectWorkspace(ws.id);
  await newTab(ws, pane, { cwd: c.cwd || undefined, name: c.name, index: loc ? c.index : undefined });
}

export function selectTab(ws: Workspace, pane: Pane, surfaceId: string) {
  pane.activeSurfaceId = surfaceId;
  ws.activePaneId = pane.id;
  syncWorkspace(ws);
  if (ws.id === activeId) focusCurrent(ws);
  onChange();
}

/** Alt+1..9 (9 = last). */
export function selectTabIndex(i: number) {
  const ws = activeWorkspace();
  const pane = ws && activePane(ws);
  if (!ws || !pane) return;
  const s = i === 8 ? pane.surfaces[pane.surfaces.length - 1] : pane.surfaces[i];
  if (s) selectTab(ws, pane, s.id);
}

/** Ctrl+Alt+Shift+] / [ (wraps). */
export function cycleTab(step: number) {
  const ws = activeWorkspace();
  const pane = ws && activePane(ws);
  if (!ws || !pane || pane.surfaces.length < 2) return;
  const n = pane.surfaces.length;
  const i = pane.surfaces.findIndex((s) => s.id === pane.activeSurfaceId);
  selectTab(ws, pane, pane.surfaces[(i + step + n) % n].id);
}

export function renameSurface(surfaceId: string, name: string | null) {
  const loc = locateSurface(surfaceId);
  if (!loc) return;
  loc.surface.name = name?.trim() || null;
  refreshSurface(loc.surface);
}

/** Moves a tab to `target` (same workspace) at `index`; an emptied source pane is removed. */
export function moveSurfaceTo(surfaceId: string, target: Pane, index: number) {
  const loc = locateSurface(surfaceId);
  if (!loc) return;
  const { ws, pane: from, surface } = loc;
  if (!findPane(ws.root, target.id)) return;
  moveSurface(from, target, surface.id, index);
  hostOf(target).append(surface.el); // moving the element keeps the shell and scrollback
  ws.activePaneId = target.id;
  if (from !== target && from.surfaces.length === 0) return closePane(ws, from.id); // re-renders + focuses
  syncWorkspace(ws);
  if (ws.id === activeId) focusCurrent(ws);
  onChange();
}

/** Moves a surface into a NEW pane next to `targetPaneId` (null = at the outer edge of the whole workspace), same
 *  workspace. Its shell, scrollback or webview move with it; an emptied source pane is removed. Does nothing (false)
 *  when the surface is the only tab of the very pane it is dropped on. */
export function splitWithSurface(surfaceId: string, targetPaneId: string | null, dir: Split["dir"], first: boolean): boolean {
  const loc = locateSurface(surfaceId);
  if (!loc) return false;
  const { ws, pane: from, surface } = loc;
  if (targetPaneId && !findPane(ws.root, targetPaneId)) return false;
  if (from.surfaces.length === 1 && (targetPaneId === from.id || (!targetPaneId && ws.root.kind === "pane"))) return false;
  unzoom(ws);
  const pane = makePane(ws);
  moveSurface(from, pane, surface.id, 0);
  hostOf(pane).append(surface.el);
  ws.root = targetPaneId ? splitPane(ws.root, targetPaneId, dir, pane, first) : splitRoot(ws.root, dir, pane, first);
  ws.activePaneId = pane.id;
  if (from.surfaces.length === 0) closePane(ws, from.id); // re-renders + focuses
  else {
    render(ws);
    if (ws.id === activeId) focusCurrent(ws);
    onChange();
  }
  return true;
}

/** Moves a surface to another workspace as a new pane on its right. Refused (false) when it is the only surface of its
 *  workspace: that would close the workspace. Limit: its shell keeps the old MUXBIRD_WORKSPACE_ID in its environment. */
export function moveSurfaceToWorkspace(surfaceId: string, targetWsId: string): boolean {
  const loc = locateSurface(surfaceId);
  const target = workspaces.find((w) => w.id === targetWsId);
  if (!loc || !target || target === loc.ws || allSurfaces(loc.ws.root).length < 2) return false;
  const { ws, pane: from, surface } = loc;
  unzoom(target);
  const pane = makePane(target);
  moveSurface(from, pane, surface.id, 0);
  hostOf(pane).append(surface.el);
  target.root = splitRoot(target.root, "row", pane, false);
  render(target);
  if (from.surfaces.length === 0) closePane(ws, from.id);
  else syncWorkspace(ws);
  onChange();
  return true;
}

/** Ctrl+Alt+Shift+Arrow: move the current tab into the neighbouring pane. */
export function moveCurrentSurface(code: string) {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  const target = ws && neighbourPane(ws, code);
  if (s && target) moveSurfaceTo(s.id, target, target.surfaces.length);
}

/** Ctrl+Alt+Shift+U: 0 → 1 unread (keeps the last message or a placeholder), >0 → 0. */
export function toggleUnreadCurrent() {
  const ws = activeWorkspace();
  const pane = ws && activePane(ws);
  const s = pane && activeSurface(pane);
  if (!ws || !pane || !s) return;
  if (s.unread > 0) return clearUnread(s);
  s.unread = 1;
  s.lastNotif ??= { surfaceId: s.id, workspaceId: ws.id, title: "", body: "Marked unread", time: Date.now() };
  syncPane(ws, pane);
  onChange();
}

export function markPrompted(surfaceId: string) {
  lastPrompted = surfaceId;
}

/** Ctrl+Alt+Shift+B */
export function jumpToLastPrompted() {
  if (lastPrompted) focusSurface(lastPrompted);
}

// --- agent awareness ---------------------------------------------------------------

function setSurfaceCwd(s: Surface, cwd: string) {
  if (s.cwd === cwd) return;
  s.cwd = cwd;
  refreshSurface(s); // the label can be the folder name
  refreshBranch(s);
}

async function refreshBranch(s: Surface) {
  if (s.kind !== "terminal" || !s.cwd || s.exited) return;
  const branch = await invoke<string | null>("git_branch", { cwd: s.cwd }).catch(() => null);
  if (branch !== s.branch) {
    s.branch = branch;
    onChange();
  }
}

/** A notification for a surface (OSC sequences and `mb notify` both land here). */
export function notify(surfaceId: string, title: string, body: string) {
  const loc = locateSurface(surfaceId);
  if (!loc || loc.surface.exited) return;
  const { ws, pane, surface } = loc;
  const visible = ws.id === activeId && activeSurface(pane) === surface;
  const focused = document.hasFocus();
  // the user is already looking: active surface of the active pane of the active workspace, window focused
  if (visible && ws.activePaneId === pane.id && focused) return;
  surface.unread++;
  surface.lastNotif = { surfaceId, workspaceId: ws.id, title, body, time: Date.now() };
  if (cfg().notifications.reorderOnNotification) moveWorkspaceTo(ws.id, 0); // newest attention at the top
  recordNotification(surface.lastNotif);
  queuePhoneAlert(surface.id, phoneTitle(ws, surface, title), body);
  syncPane(ws, pane);
  onChange();
  // no toasts while the notification panel is open (cmux behaviour)
  const n = cfg().notifications;
  if (n.toast && !panelOpen() && (!focused || !visible) && !(n.suppressWhenAppFocused && focused)) {
    sendNotification({ title: title || ws.name, body });
  }
}

/** "<agent or notification title> needs you — <workspace> / <chat>" for a phone alert. */
function phoneTitle(ws: Workspace, s: Surface, fallback: string): string {
  const who = s.kind === "terminal" && s.agent ? AGENT_INFO[s.agent.kind].name : fallback || "Muxbird";
  return alertTitle(who, ws.name, chatName(s));
}

/** Ctrl+Shift+U: an agent waiting for you first (the one waiting longest, cycling through them), else the
 *  surface with the newest unread notification. */
export function jumpToUnread() {
  const current = (() => { const ws = activeWorkspace(); return ws ? currentSurface(ws) : undefined; })();
  const waiting = workspaces.flatMap((ws) => allSurfaces(ws.root)).filter((s) => s.agent?.state === "waiting")
    .sort((a, b) => a.agent!.since - b.agent!.since);
  const pick = waiting.find((s) => s !== current) ?? waiting[0];
  if (pick) return focusSurface(pick.id);
  let best: Surface | null = null;
  for (const ws of workspaces) {
    for (const s of allSurfaces(ws.root)) {
      if (s.unread > 0 && s.lastNotif && (!best || s.lastNotif.time > best.lastNotif!.time)) best = s;
    }
  }
  if (best) focusSurface(best.id);
}

/** Clears unread on every surface. */
export function markAllRead() {
  for (const ws of workspaces) {
    for (const s of allSurfaces(ws.root)) s.unread = 0;
    syncWorkspace(ws);
  }
  markAllHistoryRead();
  onChange();
}

// --- sidebar metadata (status pills, progress, log) -----------------------------------------

export function setStatus(ws: Workspace, key: string, pill: StatusPill) {
  ws.status.set(key, pill);
  onChange();
}
export function clearStatus(ws: Workspace, key: string) {
  ws.status.delete(key);
  onChange();
}
export function setProgress(ws: Workspace, value: number, label?: string) {
  ws.progress = { value: Math.min(1, Math.max(0, value)), label };
  onChange();
}
export function clearProgress(ws: Workspace) {
  ws.progress = null;
  onChange();
}
export function addLog(ws: Workspace, line: Omit<LogLine, "time">) {
  ws.log.push({ ...line, time: Date.now() });
  if (ws.log.length > 100) ws.log.shift();
  onChange();
}
export function clearLog(ws: Workspace) {
  ws.log = [];
  onChange();
}

/** Branch every 5s (it can change without a cd), ports every 3s. */
export function startPolling() {
  startAgentWatch(); // agent detection + state (Phase 12)
  // phone alerts: a surface still needs the user while its agent waits or it has unread notifications
  startPhoneAlerts((id) => {
    const s = locateSurface(id)?.surface;
    return !!s && !s.exited && (s.unread > 0 || (s.kind === "terminal" && s.agent?.state === "waiting"));
  });
  setInterval(() => {
    for (const ws of workspaces) {
      const s = currentSurface(ws);
      if (s) refreshBranch(s);
    }
  }, 5000);
  setInterval(async () => {
    const map = await invoke<Record<string, number[]>>("pty_ports").catch(() => null);
    if (!map) return;
    let changed = false;
    for (const ws of workspaces) {
      for (const s of allSurfaces(ws.root)) {
        if (s.kind !== "terminal") continue;
        const ports = map[s.id] ?? [];
        if (ports.join() !== s.ports.join()) {
          s.ports = ports;
          changed = true;
        }
      }
    }
    if (changed) onChange();
  }, 3000);
}

// --- links → the built-in browser -------------------------------------------------------------------------

/** A localhost link (terminal link or sidebar port): reuse the workspace's browser surface, else split one
 *  to the right of `fromSurfaceId`'s pane (or the active pane). */
export async function openLocalUrl(ws: Workspace, fromSurfaceId: string | null, url: string) {
  const browsers = allSurfaces(ws.root).filter((s): s is BrowserSurface => s.kind === "browser" && !s.exited);
  const reuse = browsers.find((s) => s.id === ws.lastBrowserId) ?? browsers[0];
  if (reuse) {
    focusSurface(reuse.id);
    await navigate(reuse, url);
    return reuse;
  }
  const from = (fromSurfaceId && locateSurface(fromSurfaceId)?.pane) || activePane(ws);
  if (!from) return null;
  return (await splitAt(ws, from.id, "row", false, "browser", url)).surface;
}

// --- session restore ---------------------------------------------------------------------------------------

/** Turn off to never auto-run `claude --resume` (becomes a Phase 8 setting). */

// The old session's input modes must not stick to the new shell: focus reporting, mouse, bracketed paste,
// application cursor keys, the alternate screen (e.g. Claude's UI; ?1047l, not ?1049l, which would also restore a
// never-saved cursor and jump to the top-left), colours.
const MODE_RESET = "\x1b[?1004l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?1l\x1b[?1047l\x1b[?25h\x1b[0m";

const restoredLine = (savedAt: string) => {
  const when = savedAt ? new Date(savedAt).toLocaleString() : "an earlier session";
  return `\r\n\x1b[2m── restored ${when} ──\x1b[0m\r\n`;
};

/** Rebuilds the snapshot's workspaces after the current ones. `trusted` = our own session file:
 *  saved Claude sessions are resumed; from an imported file the command is only typed, not run. */
export async function restoreSnapshot(snap: SnapshotJson, opts: { trusted: boolean; selectSaved: boolean; fresh?: boolean }) {
  const starts: Promise<unknown>[] = [];
  const restored: Workspace[] = [];
  for (const wp of snap.workspaces) {
    const el = document.createElement("div");
    el.className = "ws-container";
    container.appendChild(el);
    const ws: Workspace = {
      id: crypto.randomUUID(), name: wp.name, root: null as unknown as Node, activePaneId: "", exited: false, el,
      status: new Map(), progress: null, log: [], lastBrowserId: null,
    };
    const pending: { s: Surface; json: SurfaceJson }[] = [];
    const build = (l: LayoutJson): Node => {
      if ("split" in l) return { kind: "split", id: crypto.randomUUID(), dir: l.split, ratio: l.ratio, a: build(l.a), b: build(l.b), el: null };
      const pane = makePane(ws);
      for (const sj of l.pane.surfaces) {
        const s = makeSurface(sj.kind, sj.name, sj.kind === "browser" ? sj.url : "");
        if (s.kind === "terminal" && sj.kind === "terminal") {
          s.shell = sj.shell ?? null;
          s.queue = sj.queue;
        }
        if (s.kind === "browser" && sj.kind === "browser") {
          s.zoom = sj.zoom;
          s.lazy = true; // made when first shown, so a big session starts fast
          s.loading = false;
        }
        pane.surfaces.push(s);
        hostOf(pane).append(s.el);
        pending.push({ s, json: sj });
      }
      pane.activeSurfaceId = pane.surfaces[l.pane.activeSurface]?.id ?? pane.surfaces[0].id;
      return pane;
    };
    ws.root = build(wp.layout);
    ws.activePaneId = allPanes(ws.root)[wp.activePaneIndex]?.id ?? allPanes(ws.root)[0].id;
    ws.color = wp.color ?? null;
    ws.chatsOpen = wp.chatsOpen;
    ws.recentOpen = wp.recentOpen;
    workspaces.push(ws);
    restored.push(ws);
    render(ws);
    for (const { s, json } of pending) {
      if (s.kind !== "terminal" || json.kind !== "terminal") continue;
      const text = opts.fresh ? "" : (json.scrollback ? endAtContent(json.scrollback) + MODE_RESET : "") + restoredLine(snap.savedAt);
      // a Claude session resumes where Claude ran (the hook's cwd): a `cd x; claude` line never showed a prompt in x
      const cwd = json.agent?.cwd || json.cwd || undefined;
      // one pane that fails must not reject the whole restore (the board, the sidebar mode and the other panes come after it)
      starts.push(startSurface(ws, s, cwd, text).then(() => resumeAgent(s, json.agent, opts.trusted)).catch((e) => logError("restore", e, "warn")));
    }
  }
  if (opts.selectSaved && restored[snap.activeWorkspace]) selectWorkspace(restored[snap.activeWorkspace].id);
  else if (restored[0] && !activeWorkspace()) selectWorkspace(restored[0].id);
  onChange();
  performance.mark("mb-restore-ui"); // the restored UI is built and usable (startup timing)
  await Promise.all(starts); // shells spawn in parallel
  performance.mark("mb-restore-shells");
  return restored;
}

/** Restore: the agent that ran here starts again with its resume command (BUILD_LOG 12.1), once the shell is ready. */
async function resumeAgent(s: Surface, agent: SavedAgent | null, trusted: boolean) {
  if (!agent || s.kind !== "terminal" || s.exited || !cfg().app.autoResumeAgents) return;
  if (cfg().agents.resume[agent.kind] === false) return;
  const cmd = AGENT_INFO[agent.kind].resume(agent.sessionId);
  if (!cmd) return;
  await whenReady(s); // the shell's first prompt (the folder is already right)
  if (s.exited) return;
  // an imported file is untrusted: type the command but don't run it
  await invoke("pty_write", { id: s.id, data: trusted ? cmd + "\r" : cmd });
  // stays resumable if the app quits again before the agent is seen running
  if (trusted) s.agent = { kind: agent.kind, state: "idle", since: Date.now(), source: "process", sessionId: agent.sessionId, cwd: agent.cwd };
}

let agentDoneHook: ((id: string, a: { state: string; since: number; source: string }) => void) | null = null;
/** The Dispatch watcher polls once a second; this tells it about every "done" so a short one is not missed. */
export const setAgentDoneHook = (fn: typeof agentDoneHook) => { agentDoneHook = fn; };

/** One event for a terminal's agent (agents.ts decides the new state); redraws only when something changed. */
export function applyAgent(s: Surface, e: AgentEvent) {
  if (s.kind !== "terminal") return;
  // just resumed or just seen: give the process a moment before "no agent there" clears it
  if (e.type === "process" && !e.kind && s.agent && Date.now() - s.agent.since < 15_000 && s.agent.source === "process") return;
  const next = nextAgent(s.agent, e, Date.now());
  if (next === s.agent) return;
  const startedWaiting = next?.state === "waiting" && s.agent?.state !== "waiting";
  // activity log: an agent appeared, changed state or went away (Muxbird's own records only)
  if (next && (!s.agent || s.agent.kind !== next.kind)) record("started", s.id);
  else if (next && s.agent && next.state !== s.agent.state && next.state !== "idle") record(next.state, s.id, next.state === "waiting" ? s.lastNotif?.body : undefined);
  else if (!next && s.agent) record("closed", s.id);
  s.agent = next;
  if (next?.state === "done") agentDoneHook?.(s.id, { state: next.state, since: next.since, source: next.source });
  if (startedWaiting) {
    playAttention();
    const ws = locateSurface(s.id)?.ws;
    if (ws) queuePhoneAlert(s.id, phoneTitle(ws, s, ""), s.lastNotif?.body ?? "");
  }
  refreshSurface(s);
}

// output activity per terminal: bytes in the current second + the two before (the "working" fallback)
const outBuckets = new Map<string, number[]>();
const outActive = new Map<string, boolean>();
function countOutput(id: string, n: number) {
  const b = outBuckets.get(id) ?? [0, 0, 0];
  b[0] += n;
  outBuckets.set(id, b);
}

/** Token usage of every Claude / Codex terminal, read from their own session files (read-only, incremental). */
export async function refreshUsage() {
  const terms = workspaces.flatMap((ws) => allSurfaces(ws.root))
    .filter((s): s is Extract<Surface, { kind: "terminal" }> => s.kind === "terminal" && !!s.agent && (s.agent.kind === "claude" || s.agent.kind === "codex"));
  if (!terms.length) return;
  const reqs = terms.map((s) => ({ id: s.id, kind: s.agent!.kind, sessionId: s.agent!.sessionId ?? null, cwd: s.agent!.cwd ?? s.cwd ?? null, since: s.agent!.since }));
  const got = await invoke<Record<string, Usage>>("agent_usage", { reqs }).catch(() => null);
  if (!got) return;
  let changed = false;
  for (const s of terms) {
    const u = got[s.id] ?? s.usage ?? null; // keep the last known numbers if the file can't be read right now
    if (JSON.stringify(u) !== JSON.stringify(s.usage ?? null)) {
      s.usage = u;
      changed = true;
    }
  }
  if (changed && cfg().sidebar.showUsage) onChange();
}

let agentTick = 0;
/** Every second: output activity; every 2 s: which agent runs under which shell (the process tree). */
export function startAgentWatch() {
  setInterval(async () => {
    agentTick++;
    for (const ws of workspaces) {
      for (const s of allSurfaces(ws.root)) {
        if (s.kind !== "terminal") continue;
        const b = outBuckets.get(s.id) ?? [0, 0, 0];
        const working = b[0] + b[1] + b[2] > 1500; // typing echo stays below this; an agent redrawing doesn't
        outBuckets.set(s.id, [0, b[0], b[1]]);
        // Claude reports through its spinner title (and hooks): its status line redraws would look like work
        if (s.agent && s.agent.kind !== "claude" && working !== (outActive.get(s.id) ?? false)) {
          applyAgent(s, { type: "activity", working });
        }
        outActive.set(s.id, working);
      }
    }
    if (agentTick % 10 === 0) refreshUsage();
    if (agentTick % 2) return;
    const map = await invoke<Record<string, string>>("pty_agents").catch(() => null);
    if (!map) return;
    for (const ws of workspaces) {
      for (const s of allSurfaces(ws.root)) {
        if (s.kind !== "terminal" || s.exited) continue;
        const k = map[s.id];
        applyAgent(s, { type: "process", kind: isAgentKind(k) ? k : null });
      }
    }
  }, 1000);
}

// --- pane zoom, equalize, keyboard resize, focus by number, workspace order (Phase 8.6) ---------------

function setZoom(ws: Workspace, paneId: string | null) {
  ws.zoomedPaneId = paneId;
  ws.el.classList.toggle("zoomed", !!paneId);
  for (const p of allPanes(ws.root)) p.el.classList.toggle("zoomed", p.id === paneId);
  scheduleSync(); // browser webviews of hidden panes hide; the zoomed one grows
}
export function unzoom(ws: Workspace) {
  if (ws.zoomedPaneId) setZoom(ws, null);
}
/** Ctrl+Alt+Shift+Enter: the active pane fills the workspace (the layout itself is untouched); again = back. */
export function toggleZoom(ws = activeWorkspace()) {
  if (!ws) return;
  if (ws.zoomedPaneId) unzoom(ws);
  else if (allPanes(ws.root).length > 1) setZoom(ws, ws.activePaneId);
  focusCurrent(ws);
}

/** Ctrl+Alt+Shift+=: sibling panes get equal space along each axis. */
export function equalizeWorkspace(ws = activeWorkspace()) {
  if (!ws || ws.root.kind === "pane") return;
  unzoom(ws);
  equalize(ws.root);
  render(ws);
  onChange();
}

/** Alt+Shift+H/L/K/J: moves the nearest divider of the active pane along that axis by 20px (min sizes kept). */
export function resizeActive(dir: "left" | "right" | "up" | "down") {
  const ws = activeWorkspace();
  if (!ws) return;
  const axis = dir === "left" || dir === "right" ? "row" : "col";
  const s = nearestSplit(ws.root, ws.activePaneId, axis);
  if (!s?.el) return;
  unzoom(ws);
  const r = s.el.getBoundingClientRect();
  const size = axis === "row" ? r.width : r.height;
  const minA = minSize(s.a, axis) + DIVIDER / 2;
  const minB = minSize(s.b, axis) + DIVIDER / 2;
  const step = (dir === "left" || dir === "up" ? -20 : 20) / size;
  s.ratio = Math.min(Math.max(s.ratio + step, minA / size), 1 - minB / size);
  (s.a.el as HTMLElement).style.flex = basis(s.ratio);
  onChange();
}

/** Ctrl+Alt+1…9: the Nth pane in visual order. */
export function focusPaneIndex(i: number) {
  const ws = activeWorkspace();
  const p = ws && allPanes(ws.root)[i];
  if (ws && p) activatePane(ws, p.id);
}

/** Reorders a workspace in the sidebar (Ctrl+1…9 follow the new order). */
export function moveWorkspace(id: string, to: "up" | "down" | "top" | "bottom") {
  const i = workspaces.findIndex((w) => w.id === id);
  if (i < 0) return;
  moveWorkspaceTo(id, to === "top" ? 0 : to === "bottom" ? workspaces.length - 1 : i + (to === "up" ? -1 : 1));
}

/** Puts the workspace at index `j` (clamped) of the sidebar order. */
export function moveWorkspaceTo(id: string, j: number) {
  const i = workspaces.findIndex((w) => w.id === id);
  j = Math.min(Math.max(j, 0), workspaces.length - 1);
  if (i < 0 || i === j) return;
  const [ws] = workspaces.splice(i, 1);
  workspaces.splice(j, 0, ws);
  onChange();
}

export function setWorkspaceColor(id: string, color: string | null) {
  const ws = workspaces.find((w) => w.id === id);
  if (!ws) return;
  ws.color = color;
  onChange();
}

/** Ctrl+Alt+U: marks the oldest unread surface read, then jumps to the next oldest one (if any). */
export function readOldestJumpNext() {
  const unread = workspaces
    .flatMap((ws) => allSurfaces(ws.root))
    .filter((s) => s.unread > 0 && s.lastNotif)
    .sort((a, b) => a.lastNotif!.time - b.lastNotif!.time);
  if (!unread.length) return;
  clearUnread(unread[0]);
  if (unread[1]) focusSurface(unread[1].id);
}

/** A new workspace in that folder, named after its last segment (Ctrl+Shift+O, `muxbird.exe FOLDER`, Explorer). */
export function openFolderWorkspace(folder: string) {
  const name = folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || folder;
  return createWorkspace({ cwd: folder, name });
}

let lastBadge = "";
/** Total unread → tray tooltip/icon and the taskbar badge (only when something changed). */
export function syncBadge() {
  const count = workspaces.reduce((n, ws) => n + allSurfaces(ws.root).reduce((m, s) => m + s.unread, 0), 0);
  const n = cfg().notifications;
  const agents = workspaces.reduce((m, ws) => m + allSurfaces(ws.root).filter((s) => s.kind === "terminal" && s.agent).length, 0);
  const key = `${count}/${agents}/${n.trayBadge}/${n.taskbarBadge}`;
  if (key === lastBadge) return;
  lastBadge = key;
  invoke("set_unread", { count, agents, tray: n.trayBadge, taskbar: n.taskbarBadge }).catch(() => {});
}
