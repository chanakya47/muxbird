// Session saving/loading: snapshot of the live state → %APPDATA%\Muxbird\session.json (via session.rs).
// Saved 2s after changes, every 30s (new scrollback), and when the window closes.
// Not saved: unread/notifications, sidebar status/progress/log, the closed-tab stack, browser history
// (shortcut: only the current URL is restored; WebView2 has no history import).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { allPanes, type Surface } from "./panes";
import { workspaces, activeId, restoreSnapshot } from "./workspaces";
import { setSidebar, sidebarMode } from "./sidebarstate";
import { logError } from "./log";
import { confirmQuit } from "./closing";
import { attachDispatches, dispatchesJson } from "./dispatch";
import { restoreDispatchWindow } from "./dispatchwin";
import { hideNotice, showNotice } from "./hooksnotice";
import { SCHEMA_VERSION, capScrollback, layoutToJson, planSnapshot, type SnapshotJson, type SurfaceJson } from "./sessionmodel";

let ready = false; // nothing is saved until the startup restore is done (never overwrite with a half-built state)
let previous: SnapshotJson | null = null; // the session we started from (Ctrl+Alt+Shift+O)

function surfaceJson(s: Surface): SurfaceJson {
  if (s.kind === "browser") return { kind: "browser", name: s.name, url: s.url || "about:blank", zoom: s.zoom };
  // a diff tab is only a view (mb spawn can show it again): it comes back as a terminal in the repo
  if (s.kind === "diff") return { kind: "terminal", name: null, cwd: s.root, scrollback: "", agent: null };
  const text = s.handle ? s.handle.serialize(2000) : ""; // no handle = the shell is still starting
  const agent = s.agent ? { kind: s.agent.kind, ...(s.agent.sessionId ? { sessionId: s.agent.sessionId } : {}), cwd: s.agent.cwd || s.cwd } : null;
  return { kind: "terminal", name: s.name, cwd: s.cwd, scrollback: capScrollback(text), agent, shell: s.shell, ...(s.queue ? { queue: s.queue } : {}) };
}

export function buildSnapshot(withDispatches = true): SnapshotJson {
  const dispatches = withDispatches ? dispatchesJson() : [];
  return {
    schemaVersion: SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    activeWorkspace: Math.max(0, workspaces.findIndex((w) => w.id === activeId)),
    ...(sidebarMode() === "full" ? {} : { sidebar: sidebarMode() }),
    ...(dispatches.length ? { dispatches } : {}),
    workspaces: workspaces.map((ws) => ({
      name: ws.name,
      color: ws.color ?? null,
      ...(ws.chatsOpen === undefined ? {} : { chatsOpen: ws.chatsOpen }),
      ...(ws.recentOpen ? { recentOpen: true } : {}),
      activePaneIndex: Math.max(0, allPanes(ws.root).findIndex((p) => p.id === ws.activePaneId)),
      layout: layoutToJson(ws.root, surfaceJson),
    })),
  };
}

export async function saveNow() {
  if (!ready || workspaces.length === 0) return;
  await invoke("session_save", { json: JSON.stringify(buildSnapshot()) });
}

let timer: number | undefined;
/** Call after any change; saves 2s after the last one. */
export function markDirty() {
  if (!ready) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => saveNow().catch(saveFailed), 2000);
}

let warnedAt = 0;
/** A failed save (read-only file, full disk, a locked folder) goes to the log, and the user is told once an hour:
 *  otherwise they'd find out at the next restart that their workspaces are gone. */
export function saveFailed(e: unknown) {
  logError("session save", e, "warn");
  if (Date.now() - warnedAt < 3_600_000) return;
  warnedAt = Date.now();
  showNotice(`Muxbird couldn't save your session (${String(e).slice(0, 120)}). Your workspaces may not come back after a restart.`, [["OK", hideNotice]]);
}

/** Startup: restore the saved session (returns false if there's none, so the caller makes `Workspace 1`). */
export async function restoreAtStartup(): Promise<boolean> {
  try {
    const text = await invoke<string | null>("session_load");
    if (!text) return false;
    previous = planSnapshot(text);
    if (!previous.workspaces.length) return false;
    await restoreSnapshot(previous, { trusted: true, selectSaved: true });
    attachDispatches(previous.dispatches);
    restoreDispatchWindow();
    if (previous.sidebar) setSidebar(previous.sidebar);
    return workspaces.length > 0;
  } catch (e) {
    console.warn("session restore failed, starting fresh:", e);
    return workspaces.length > 0;
  }
}

/** Ctrl+Alt+Shift+O / `mb restore-session`: add the previous session's workspaces next to the current ones. */
export async function reopenPrevious(): Promise<number> {
  if (!previous) return 0;
  return (await restoreSnapshot(previous, { trusted: true, selectSaved: false })).length;
}

/** `mb restore-session --from PATH`: an imported file is untrusted (Claude resume commands are typed, not run). */
export async function restoreFromFile(path: string): Promise<number> {
  const snap = planSnapshot(await invoke<string>("session_read", { path }));
  return (await restoreSnapshot(snap, { trusted: false, selectSaved: false })).length;
}

export async function exportTo(path: string, force: boolean) {
  await invoke("session_export", { path, json: JSON.stringify(buildSnapshot()), force });
}

export function startSessionSaving() {
  ready = true;
  setInterval(() => saveNow().catch(saveFailed), 30_000);
  // the window is closing: save, then let Rust quit (it quits anyway after 2s)
  listen("session-save-now", async () => {
    clearTimeout(timer);
    await invoke("app_hold_quit", { hold: true }); // Rust would otherwise quit after 2s
    if (!(await confirmQuit())) {
      await invoke("app_hold_quit", { hold: false });
      return;
    }
    await saveNow().catch((e) => logError("session save on quit", e, "warn"));
    await invoke("app_quit");
  });
}
