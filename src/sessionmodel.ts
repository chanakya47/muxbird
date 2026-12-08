// Session snapshot format (schemaVersion 1) and the pure conversions live state ⇄ snapshot ⇄ restore plan.
// No DOM, no Tauri: covered by src/sessionmodel.test.ts.
import type { Node, Surface } from "./panes";
import { normalizeColor } from "./colors.ts"; // .ts: this module also runs under node (self-check)
import { isAgentKind, type AgentKind } from "./agents.ts";
import { restoreQueue, type Queue } from "./queue.ts";

export const SCHEMA_VERSION = 1;

/** A saved agent: resumed after a restart (sessionId: Claude's exact session; others resume their latest one). */
export type Agent = { kind: AgentKind; sessionId?: string; cwd: string };
export type SurfaceJson =
  | { kind: "terminal"; name: string | null; cwd: string; scrollback: string; agent: Agent | null; shell?: string | null; queue?: Queue }
  | { kind: "browser"; name: string | null; url: string; zoom: number };
export type LayoutJson =
  | { split: "row" | "col"; ratio: number; a: LayoutJson; b: LayoutJson }
  | { pane: { activeSurface: number; surfaces: SurfaceJson[] } };
export type WorkspaceJson = { name: string; activePaneIndex: number; layout: LayoutJson; color?: string | null; chatsOpen?: boolean; recentOpen?: boolean };
export type SnapshotJson = {
  schemaVersion: number;
  savedAt: string;
  activeWorkspace: number;
  sidebar?: "full" | "rail" | "hidden";
  workspaces: WorkspaceJson[];
  dispatches?: unknown; // the Dispatch board (validated by dispatchmodel.planDispatches when attached)
  machine?: string; // snapshots: the PC that saved it (snapshots.ts)
};

// --- live state → snapshot -------------------------------------------------------------------------------

export function layoutToJson(node: Node, surface: (s: Surface) => SurfaceJson): LayoutJson {
  if (node.kind === "split") {
    return { split: node.dir, ratio: node.ratio, a: layoutToJson(node.a, surface), b: layoutToJson(node.b, surface) };
  }
  const active = Math.max(0, node.surfaces.findIndex((s) => s.id === node.activeSurfaceId));
  return { pane: { activeSurface: active, surfaces: node.surfaces.map(surface) } };
}

/** Keeps the last `maxLines` lines and at most `maxBytes` (UTF-16 length as a proxy), cutting the oldest first. */
export function capScrollback(text: string, maxLines = 2000, maxBytes = 512 * 1024): string {
  let lines = text.split("\r\n");
  if (lines.length > maxLines) lines = lines.slice(lines.length - maxLines);
  let out = lines.join("\r\n");
  while (out.length > maxBytes && lines.length > 1) {
    lines = lines.slice(Math.ceil(lines.length / 10)); // drop the oldest 10% at a time
    out = lines.join("\r\n");
  }
  return out.length > maxBytes ? out.slice(out.length - maxBytes) : out;
}

// --- snapshot → restore plan (validated + repaired) ----------------------------------------------------------

const isObj = (x: unknown): x is Record<string, any> => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown, d = "") => (typeof x === "string" ? x : d);
const num = (x: unknown, d: number) => (typeof x === "number" && Number.isFinite(x) ? x : d);
const clampIndex = (i: unknown, n: number) => Math.min(Math.max(0, Math.trunc(num(i, 0))), Math.max(0, n - 1));

function planSurface(x: unknown): SurfaceJson {
  if (isObj(x) && x.kind === "browser") {
    return { kind: "browser", name: typeof x.name === "string" ? x.name : null, url: str(x.url, "about:blank") || "about:blank", zoom: Math.min(3, Math.max(0.25, num(x.zoom, 1))) };
  }
  const o = isObj(x) ? x : {};
  const a = o.agent;
  // older sessions only had Claude ({kind:"claude", sessionId, cwd}). An unknown kind, or a session id that isn't
  // a plain id (it's typed into a shell on resume), drops the whole agent.
  const badId = isObj(a) && a.sessionId !== undefined && !(typeof a.sessionId === "string" && /^[\w-]{1,100}$/.test(a.sessionId));
  const agent: Agent | null = isObj(a) && isAgentKind(a.kind) && !badId
    ? { kind: a.kind, ...(typeof a.sessionId === "string" ? { sessionId: a.sessionId } : {}), cwd: str(a.cwd) }
    : null;
  // shell: optional (older sessions have none = the default shell); a spec id or an exe path
  const shell = typeof o.shell === "string" && o.shell.length > 0 && o.shell.length <= 260 ? o.shell : null;
  const queue = restoreQueue(o.queue);
  return { kind: "terminal", name: typeof o.name === "string" ? o.name : null, cwd: str(o.cwd), scrollback: str(o.scrollback), agent, ...(shell ? { shell } : {}), ...(queue ? { queue } : {}) };
}

/** Bad or missing parts are repaired (an empty pane gets one terminal), never thrown on. */
export function planLayout(x: unknown, depth = 0): LayoutJson {
  if (depth < 32 && isObj(x) && (x.split === "row" || x.split === "col") && x.a && x.b) {
    return { split: x.split, ratio: Math.min(0.95, Math.max(0.05, num(x.ratio, 0.5))), a: planLayout(x.a, depth + 1), b: planLayout(x.b, depth + 1) };
  }
  const p = isObj(x) && isObj(x.pane) ? x.pane : {};
  const surfaces = Array.isArray(p.surfaces) && p.surfaces.length ? p.surfaces.map(planSurface) : [planSurface(null)];
  return { pane: { activeSurface: clampIndex(p.activeSurface, surfaces.length), surfaces } };
}

export const countPanes = (l: LayoutJson): number => ("pane" in l ? 1 : countPanes(l.a) + countPanes(l.b));

/** Parses + validates a snapshot into a restore plan. Throws only if it isn't a snapshot at all. */
export function planSnapshot(text: string): SnapshotJson {
  const x = JSON.parse(text.replace(/^﻿/, "")); // a BOM from an editor or PowerShell 5
  if (!isObj(x) || typeof x.schemaVersion !== "number") throw new Error("not a session snapshot");
  if (x.schemaVersion > SCHEMA_VERSION) throw new Error(`snapshot schemaVersion ${x.schemaVersion} is newer than ${SCHEMA_VERSION}`);
  if (!Array.isArray(x.workspaces)) throw new Error("snapshot has no workspaces");
  const workspaces: WorkspaceJson[] = x.workspaces.filter(isObj).map((w: Record<string, any>, i: number) => {
    const layout = planLayout(w.layout);
    const color = normalizeColor(w.color ?? null) ?? null; // unknown values are dropped
    return { name: str(w.name).trim() || `Workspace ${i + 1}`, activePaneIndex: clampIndex(w.activePaneIndex, countPanes(layout)), layout, color, ...(typeof w.chatsOpen === "boolean" ? { chatsOpen: w.chatsOpen } : {}), ...(w.recentOpen === true ? { recentOpen: true } : {}) };
  });
  return { schemaVersion: SCHEMA_VERSION, savedAt: str(x.savedAt), activeWorkspace: clampIndex(x.activeWorkspace, workspaces.length), ...(x.sidebar === "rail" || x.sidebar === "hidden" ? { sidebar: x.sidebar } : {}), ...(Array.isArray(x.dispatches) ? { dispatches: x.dispatches } : {}), workspaces };
}

/** Serialized scrollback ends by moving the cursor back to where it was (mid-screen while a TUI like Claude was
 *  drawing) and re-setting modes. Drop those trailing sequences, so text written after the replay goes after
 *  the content instead of over it. */
export function endAtContent(scrollback: string): string {
  return scrollback.replace(/(?:\x1b\[[0-9;?]*[A-Za-z])+$/, "");
}
