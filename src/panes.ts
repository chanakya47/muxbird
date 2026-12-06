// Layout tree for split panes (Window → Workspace → Pane → Surface/tab).
// Tree helpers are pure (they return a new root); surface helpers edit a pane's tab list in place.
// None of them touch the DOM.
import type { Terminal } from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import type { TermHandle } from "./terminal";
import type { Agent } from "./agents";

export type Notif = { surfaceId: string; workspaceId: string; title: string; body: string; time: number };

type SurfaceBase = {
  id: string; // terminals: also the PTY id (MUXBIRD_SURFACE_ID); browsers: the webview is "browser-<id>"
  name: string | null; // user rename
  title: string; // terminal: from xterm onTitleChange; browser: the page title
  cwd: string; // terminals: "" until known; browsers: always ""
  branch: string | null; // terminals only
  ports: number[]; // terminals only
  el: HTMLElement;
  exited: boolean;
  unread: number;
  lastNotif: Notif | null;
  agent: Agent | null; // the coding agent running here: kind, state, session id (agents.ts)
  usage?: import("./usage").Usage | null; // its token usage, from the agent's own session file (Claude, Codex)
};

/** One terminal tab. */
export type TerminalSurface = SurfaceBase & {
  kind: "terminal";
  shell: string | null; // the shell spec it runs (see shells.ts); null = the default shell
  term: Terminal;
  fitAddon: FitAddon;
  handle: TermHandle; // undefined while the shell is starting
  queue?: import("./queue").Queue; // prompts waiting for this chat (queue.ts)
  typedAt?: number; // the user's last keystroke here
  job?: { name: string; id: string; session: string }; // its chat in Claude's agents view (chatnames.ts)
};

/** One browser tab: a native WebView2 laid over `view`. */
export type BrowserSurface = SurfaceBase & {
  kind: "browser";
  url: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  zoom: number; // 1 = 100%
  view: HTMLElement; // the placeholder the webview covers
  lazy?: boolean; // restored but not created yet: the webview is made when it's first shown
};

/** A read-only review of spawned worktrees (mb spawn): branch picker, changed files, unified diff, merge. */
export type DiffSurface = SurfaceBase & {
  kind: "diff";
  root: string; // the main checkout (where the merge goes)
  base: string; // the branch the worktrees started from
  prefix: string;
  worktrees: { path: string; branch: string }[];
  selected: number;
};

export type Surface = TerminalSurface | BrowserSurface | DiffSurface;

export type Pane = {
  kind: "pane";
  id: string; // its own uuid, separate from the surfaces
  surfaces: Surface[];
  activeSurfaceId: string;
  el: HTMLElement;
};

export type Split = {
  kind: "split";
  id: string;
  dir: "row" | "col"; // row = side by side (split right), col = stacked (split down)
  ratio: number; // 0..1, size of the first child
  a: Node;
  b: Node;
  el: HTMLElement | null; // built by the renderer
};
export type Node = Pane | Split;

// --- tree ------------------------------------------------------------------------

export function findPane(root: Node, id: string): Pane | null {
  if (root.kind === "pane") return root.id === id ? root : null;
  return findPane(root.a, id) ?? findPane(root.b, id);
}

export function parentOf(root: Node, id: string): Split | null {
  if (root.kind === "pane") return null;
  if (root.a.id === id || root.b.id === id) return root;
  return parentOf(root.a, id) ?? parentOf(root.b, id);
}

export function allPanes(root: Node): Pane[] {
  return root.kind === "pane" ? [root] : [...allPanes(root.a), ...allPanes(root.b)];
}

/** Replaces the pane with a split of it and `newPane` (ratio 0.5). `first` puts the new pane first (left/up). */
export function splitPane(root: Node, paneId: string, dir: Split["dir"], newPane: Pane, first = false): Node {
  if (root.kind === "pane") {
    if (root.id !== paneId) return root;
    const [a, b] = first ? [newPane, root] : [root, newPane];
    return { kind: "split", id: crypto.randomUUID(), dir, ratio: 0.5, a, b, el: null };
  }
  const a = splitPane(root.a, paneId, dir, newPane, first);
  const b = splitPane(root.b, paneId, dir, newPane, first);
  return a === root.a && b === root.b ? root : { ...root, a, b };
}

/** A split of the whole tree and `newPane` at its edge (a drop on the workspace's outer edge). The new pane gets 30 %. */
export function splitRoot(root: Node, dir: Split["dir"], newPane: Pane, first = false): Node {
  const [a, b] = first ? [newPane, root] : [root, newPane];
  return { kind: "split", id: crypto.randomUUID(), dir, ratio: first ? 0.3 : 0.7, a, b, el: null };
}

/** tabs.alwaysShow: every pane has its tab bar (the height is counted in the minimum sizes). */
export const tabsAlways = { on: true };

export const PANE_MIN = { row: 80, col: 40 }; // px; also in styles.css (.pane min-width/min-height)
export const TABBAR = 28; // px, shown when a pane has 2+ surfaces
export const DIVIDER = 4; // px

/** Equal space for sibling panes along each axis: a split's ratio = the panes side by side along its axis in `a`
 *  over those in `a` + `b` (a split across the other axis counts as one). row(P | col(P | P)) → 1/2 · 1/4 · 1/4. */
export function equalize(node: Node): void {
  if (node.kind === "pane") return;
  const along = (n: Node): number => (n.kind === "split" && n.dir === node.dir ? along(n.a) + along(n.b) : 1);
  node.ratio = along(node.a) / (along(node.a) + along(node.b));
  equalize(node.a);
  equalize(node.b);
}

/** The nearest split above the pane whose divider runs across `dir` (row = a vertical divider), or null. */
export function nearestSplit(root: Node, paneId: string, dir: Split["dir"]): Split | null {
  let id = paneId;
  for (let s = parentOf(root, id); s; s = parentOf(root, id)) {
    if (s.dir === dir) return s;
    id = s.id;
  }
  return null;
}

/** Smallest size (px) a subtree can take along an axis (row = width, col = height). */
export function minSize(node: Node, axis: Split["dir"]): number {
  if (node.kind === "pane") return PANE_MIN[axis] + (axis === "col" && (tabsAlways.on || node.surfaces.length > 1) ? TABBAR : 0);
  const a = minSize(node.a, axis), b = minSize(node.b, axis);
  return node.dir === axis ? a + DIVIDER + b : Math.max(a, b);
}

/** Removes the pane; its parent split is replaced by the sibling. Returns null if it was the last pane. */
export function removePane(root: Node, paneId: string): Node | null {
  if (root.kind === "pane") return root.id === paneId ? null : root;
  const a = removePane(root.a, paneId);
  if (a === null) return root.b;
  const b = removePane(root.b, paneId);
  if (b === null) return a;
  return a === root.a && b === root.b ? root : { ...root, a, b };
}

// --- surfaces ----------------------------------------------------------------------

export const activeSurface = (pane: Pane): Surface | undefined =>
  pane.surfaces.find((s) => s.id === pane.activeSurfaceId) ?? pane.surfaces[0];

export const allSurfaces = (root: Node): Surface[] => allPanes(root).flatMap((p) => p.surfaces);

export function findSurface(root: Node, surfaceId: string): { pane: Pane; surface: Surface } | null {
  for (const pane of allPanes(root)) {
    const surface = pane.surfaces.find((s) => s.id === surfaceId);
    if (surface) return { pane, surface };
  }
  return null;
}

/** Inserts at `index` (clamped; default: the end) and makes it the active surface. */
export function insertSurface(pane: Pane, s: Surface, index = pane.surfaces.length) {
  const i = Math.max(0, Math.min(index, pane.surfaces.length));
  pane.surfaces.splice(i, 0, s);
  pane.activeSurfaceId = s.id;
}

/** Removes a surface. If it was active, its right neighbour (else left) becomes active. Returns its old index, or -1. */
export function detachSurface(pane: Pane, surfaceId: string): number {
  const i = pane.surfaces.findIndex((s) => s.id === surfaceId);
  if (i < 0) return -1;
  pane.surfaces.splice(i, 1);
  if (pane.activeSurfaceId === surfaceId && pane.surfaces.length) {
    pane.activeSurfaceId = pane.surfaces[Math.min(i, pane.surfaces.length - 1)].id;
  }
  return i;
}

/** Moves a surface to `to` at `index` (its position in the final list); it becomes active there. */
export function moveSurface(from: Pane, to: Pane, surfaceId: string, index: number): boolean {
  const s = from.surfaces.find((x) => x.id === surfaceId);
  if (!s) return false;
  detachSurface(from, surfaceId);
  insertSurface(to, s, index);
  return true;
}

// Claude Code sets the terminal title to "<glyph> <chat name>": ✳ when idle, a spinner glyph while it works;
// the name is the /rename name, else Claude's own session title, else "Claude Code" (= no name yet).
const CLAUDE_GLYPH = /^[\u2733\u273B\u2736\u273D\u2722\u00B7\u25D0-\u25D3\u2800-\u28FF*]\s+/;

/** The Claude chat name shown in this terminal, or null (not Claude, or no name yet). */
export function chatName(s: { kind?: Surface["kind"]; title: string; job?: { name: string } }): string | null {
  if (s.kind === "browser") return null;
  if (s.job?.name) return s.job.name.slice(0, 60); // Claude's own name for the chat beats its terminal title
  const m = CLAUDE_GLYPH.exec(s.title);
  const name = m ? s.title.slice(m[0].length).trim() : "";
  return name && name !== "Claude Code" ? name.slice(0, 60) : null;
}

/** "Muxbird — <workspace> — <chat name | tab label | page title>" */
export function windowTitle(wsName: string | undefined, s: Parameters<typeof tabLabel>[0] | undefined): string {
  const item = s ? (chatName(s) ?? tabLabel(s).replace(CLAUDE_GLYPH, "").trim()).slice(0, 60) : "";
  return ["Muxbird", wsName, item].filter(Boolean).join(" — ");
}

/** Tab label: the user's name, else the title, else (terminal) the last folder name / (browser) the host. */
export function tabLabel(s: { kind?: Surface["kind"]; name: string | null; title: string; cwd: string; url?: string; job?: { name: string } }): string {
  if (s.name) return s.name;
  if (s.job?.name) return s.job.name;
  if (s.title) return s.title;
  if (s.kind === "diff") return "Review";
  if (s.kind === "browser") {
    try {
      return new URL(s.url ?? "").host || "Browser";
    } catch {
      return "Browser";
    }
  }
  const folder = s.cwd.replace(/[\\/]+$/, "").split(/[\\/]/).pop();
  return folder || "Terminal";
}
