import { addPrompt, touched } from "./queuerunner";
import { applyLayout } from "./layouts";
import { LAYOUTS, layoutById } from "./layoutspec";
import { startTime, whyNoQueue } from "./queue";
import { newFromTemplate } from "./templateui";
import { groupRows, sinceDays, sumRows, claudeUse, statsCache, dayKey, type By, type History, type Sum } from "./usagehist";
import { pastChats } from "./chattree";
// Handles requests from the `mb` CLI (forwarded by the Rust pipe server as `api-request`).
// Surface ids are the PTY ids — the same value as $env:MUXBIRD_SURFACE_ID in the shell.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { isAgentKind } from "./agents";
import { sumUsage } from "./usage";
import { openReview, spawnAgents } from "./spawn";
import { dispatchStatus, specFromCli, startDispatch } from "./dispatch";
import { deleteSnapshot, openSnapshot, saveSnapshot, snapshotList } from "./snapshots";
import { cfg } from "./configmodel";
import { activeSurface, allPanes, allSurfaces, chatName, type Pane, type Surface } from "./panes";
import {
  workspaces, activeId, currentSurface, createWorkspace, splitAt, notify, focusSurface,
  selectWorkspace, renameWorkspace, closeWorkspace, newTab, closeSurface, renameSurface, whenReady,
  markPrompted, setStatus, clearStatus, setProgress, clearProgress, addLog, clearLog, locateSurface,
  applyAgent, moveWorkspace, setWorkspaceColor, toggleZoom, unzoom, activatePane, equalizeWorkspace, refreshUsage,
  type Workspace, type LogLevel,
} from "./workspaces";
import { normalizeColor, WS_COLORS } from "./colors";
import { currentFontSize, setFontSize } from "./terminal";
import { openPalette } from "./palette";
import { notificationHistory, clearNotifications } from "./notifpanel";
import { browserCommand, type BrowserReq } from "./browsercli";
import { reopenPrevious, restoreFromFile, exportTo } from "./session";
import { loadConfig, refreshTerminals, listThemes } from "./config";

type Req = { reqId: string; cmd: string; args: Record<string, unknown> | null; callerPane: string | null };
type Hit<T> = { ws: Workspace; item: T };

/** Full id, or a unique prefix of 4+ characters (case-insensitive). */
function match<T>(id: string, items: Hit<T>[], idOf: (t: T) => string, what: string): Hit<T> | null {
  const q = id.toLowerCase();
  const exact = items.find((h) => idOf(h.item).toLowerCase() === q);
  if (exact) return exact;
  const hits = items.filter((h) => idOf(h.item).toLowerCase().startsWith(q));
  if (hits.length === 0) return null;
  if (q.length < 4) throw new Error(`${what} id prefix '${id}' is too short (use at least 4 characters)`);
  if (hits.length > 1) throw new Error(`${what} id prefix '${id}' matches ${hits.length} ${what}s`);
  return hits[0];
}

const liveSurfaces = (): Hit<Surface>[] =>
  workspaces.flatMap((ws) => allSurfaces(ws.root).filter((s) => !s.exited).map((item) => ({ ws, item })));
const allPaneHits = (): Hit<Pane>[] => workspaces.flatMap((ws) => allPanes(ws.root).map((item) => ({ ws, item })));
const findSurfaceHit = (id: string) => match(id, liveSurfaces(), (s) => s.id, "surface");
const findPaneHit = (id: string) => match(id, allPaneHits(), (p) => p.id, "pane");
const findWsHit = (id: string) => match(id, workspaces.map((ws) => ({ ws, item: ws })), (w) => w.id, "workspace");

const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);
const NO_TARGET = "no target (run inside Muxbird or pass --surface/--pane/--workspace)";

function caller(req: Req) {
  const id = str(req.callerPane);
  return id ? locateSurface(id) : null;
}

/** --surface/--tab, else --pane (a pane → its current tab, or a surface id), else the caller surface. */
function targetSurface(req: Req): { ws: Workspace; pane: Pane; surface: Surface } {
  const a = req.args ?? {};
  const sid = str(a.surface) ?? str(a.tab);
  if (sid) {
    const hit = findSurfaceHit(sid);
    if (!hit) throw new Error(`no surface matches '${sid}'`);
    return locateSurface(hit.item.id)!;
  }
  const pid = str(a.pane);
  if (pid) {
    const { ws, pane } = targetPane(req);
    const surface = activeSurface(pane);
    if (!surface) throw new Error(`pane '${pid}' has no tabs`);
    return { ws, pane, surface };
  }
  const c = caller(req);
  if (!c) throw new Error(NO_TARGET);
  return c;
}

/** --pane (pane id or surface id), else the caller's pane. */
function targetPane(req: Req): { ws: Workspace; pane: Pane } {
  const pid = str(req.args?.pane);
  if (pid) {
    const p = findPaneHit(pid);
    if (p) return { ws: p.ws, pane: p.item };
    const s = findSurfaceHit(pid);
    if (s) return locateSurface(s.item.id)!;
    throw new Error(`no pane or surface matches '${pid}'`);
  }
  const c = caller(req);
  if (!c) throw new Error(NO_TARGET);
  return c;
}

/** --workspace, else the caller's workspace. */
function targetWorkspace(req: Req): Workspace {
  const id = str(req.args?.workspace);
  if (id) {
    const hit = findWsHit(id);
    if (!hit) throw new Error(`no workspace matches '${id}'`);
    return hit.ws;
  }
  const c = caller(req);
  if (!c) throw new Error(NO_TARGET);
  return c.ws;
}

const unionPorts = (ws: Workspace) => [...new Set(allSurfaces(ws.root).flatMap((s) => s.ports))].sort((a, b) => a - b);

/** mb usage: per workspace, each agent with token usage (from its own session file) and the estimated cost. */
/** `mb usage --days N --by agent|model|project`: from all history, as the dashboard shows it. */
async function usageReport(days: number, by: string) { // days 0 = all time
  if (!Number.isInteger(days) || days < 0 || days > 3650) throw new Error("--days must be 1 to 3650");
  if (by !== "agent" && by !== "model" && by !== "project") throw new Error("--by must be agent, model or project");
  const history = await invoke<History>("usage_history");
  const from = days ? sinceDays(Date.now(), days) : 0;
  const rows = history.rows.filter((r) => r.t >= from);
  const prices = cfg().usage.prices;
  const pick = (s: Sum) => ({ input: s.input, output: s.output, cacheRead: s.cacheRead, cacheWrite: s.cacheWrite + s.cacheWrite1h, tokens: s.tokens, cost: Math.round(s.cost * 10000) / 10000, messages: s.msgs });
  const stats = statsCache(history.stats);
  if (stats) {
    // Claude: its own records, as the dashboard and /stats show them
    const use = claudeUse(stats, history.rows, days ? dayKey(from) : "", prices);
    const codex = sumRows(rows.filter((r) => r.kind === "codex"), prices);
    const split = { input: use.split.input, output: use.split.output, cacheRead: use.split.cacheRead, cacheWrite: use.split.cacheWrite + use.split.cacheWrite1h };
    const total = { ...split, tokens: use.total + codex.tokens, cost: Math.round((use.cost + codex.cost) * 100) / 100 };
    const list = by === "model" ? use.models.map((m) => ({ name: m.model, tokens: m.tokens, cost: Math.round(m.cost * 10000) / 10000 })).concat(groupRows(rows.filter((r) => r.kind === "codex"), "model", prices).map((g) => ({ name: g.label, tokens: g.tokens, cost: g.cost })))
      : groupRows(rows, by as By, prices).map((g) => ({ name: g.label, ...pick(g) }));
    return { note: `Claude from its /stats records${by === "model" ? "" : "; these rows from chat files still on disk"}; cost at API list prices, not what a subscription charges`, days, by, total, rows: list };
  }
  return { note: "estimate from your local session files; cost at API list prices", days, by, total: pick(sumRows(rows, prices)), rows: groupRows(rows, by as By, prices).map((g) => ({ name: g.label, ...pick(g) })) };
}

/** `mb queue add|list|clear|pause|resume|start [--surface ID] [--at HH:MM]` */
function queueCommand(req: Req) {
  const a = req.args as Record<string, unknown>;
  const action = String(a.action ?? "list");
  const { surface } = targetSurface(req);
  if (surface.kind !== "terminal") throw new Error("only a terminal has a queue");
  const q = surface.queue;
  const text = typeof a.text === "string" ? a.text : "";
  if (action === "add") {
    const why = whyNoQueue(surface.agent);
    if (why) throw new Error(why);
    addPrompt(surface, text);
  } else if (action === "clear") surface.queue = undefined;
  else if (action === "pause" || action === "resume") {
    if (!q) throw new Error("this chat has no queue");
    q.paused = action === "pause" ? "user" : null;
  } else if (action === "start") {
    const at = startTime(String(a.at ?? ""), Date.now());
    if (at === null) throw new Error("start needs --at HH:MM (24 hour)");
    if (!q) throw new Error("this chat has no queue");
    q.startAt = at;
    q.paused = null;
  } else if (action !== "list") throw new Error("queue: add, list, clear, pause, resume or start");
  if (action !== "list") touched(surface);
  const now = surface.queue;
  return { surfaceId: surface.id, paused: now?.paused ?? null, startAt: now?.startAt ? new Date(now.startAt).toISOString() : null,
    items: (now?.items ?? []).map((i) => ({ status: i.status, text: i.text })) };
}

async function usageData() {
  await refreshUsage(); // fresh numbers, not the last 10-second poll
  const prices = cfg().usage.prices;
  return {
    note: "cost = estimate at API list prices (usage.prices in muxbird.json)",
    workspaces: workspaces.map((ws) => {
      const agents = allSurfaces(ws.root).filter((s) => s.kind === "terminal" && s.agent).map((s) => {
        const u = s.kind === "terminal" ? s.usage ?? null : null;
        const sum = sumUsage([u], prices);
        return { surfaceId: s.id, agent: s.kind === "terminal" ? s.agent!.kind : "", chatName: chatName(s), file: u?.file ?? null,
          byModel: u?.byModel ?? {}, tokens: sum.tokens, cost: Math.round(sum.cost * 10000) / 10000, unpriced: sum.unpriced };
      });
      const all = sumUsage(agents.map((a) => ({ file: "", byModel: a.byModel })), prices);
      return { id: ws.id, name: ws.name, tokens: all.tokens, cost: Math.round(all.cost * 10000) / 10000, agents };
    }),
  };
}

function listData() {
  return {
    workspaces: workspaces.map((ws, i) => {
      const cur = currentSurface(ws);
      return {
        id: ws.id,
        name: ws.name, recentChats: pastChats(ws).slice(0, 8).map(({ id, kind, title, updated }) => ({ id, kind, title, updated })),
        index: i + 1,
        active: ws.id === activeId,
        cwd: cur?.cwd ?? "",
        branch: cur?.branch ?? null,
        ports: unionPorts(ws),
        unread: allSurfaces(ws.root).reduce((n, s) => n + s.unread, 0),
        panes: allPanes(ws.root).map((p) => ({
          id: p.id,
          active: p.id === ws.activePaneId,
          cwd: activeSurface(p)?.cwd ?? "",
          unread: p.surfaces.reduce((n, s) => n + s.unread, 0),
          surfaces: p.surfaces.map((s) => ({
            id: s.id, name: s.name, title: s.title, chatName: chatName(s), active: s.id === p.activeSurfaceId,
            agent: s.agent ? { kind: s.agent.kind, state: s.agent.state, stateSource: s.agent.source, since: s.agent.since, sessionId: s.agent.sessionId ?? null } : null, cwd: s.cwd, unread: s.unread,
          })),
        })),
      };
    }),
  };
}

const statusList = (ws: Workspace) => [...ws.status].map(([key, p]) => ({ key, ...p }));

const KEYS: Record<string, string> = {
  enter: "\r", tab: "\t", escape: "\x1b", backspace: "\x7f", delete: "\x1b[3~",
  up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", home: "\x1b[H", end: "\x1b[F",
  pageup: "\x1b[5~", pagedown: "\x1b[6~", "ctrl-c": "\x03", "ctrl-d": "\x04",
};
const LEVELS: LogLevel[] = ["info", "progress", "success", "warning", "error"];

async function dispatch(req: Req): Promise<unknown> {
  const a = req.args ?? {};
  switch (req.cmd) {
    case "ping":
      return { pong: true };
    case "list-themes":
      return await listThemes();
    case "config-path":
      return { path: await invoke<string>("config_path") };
    case "set-color": {
      const color = normalizeColor(a.color);
      if (color === undefined) throw new Error(`unknown color '${a.color}' (use ${Object.keys(WS_COLORS).join(", ").toLowerCase()}, #rrggbb or none)`);
      setWorkspaceColor(targetWorkspace(req).id, color);
      return { color };
    }
    case "move-workspace": {
      const ws = targetWorkspace(req);
      moveWorkspace(ws.id, str(a.to) as "up" | "down" | "top" | "bottom");
      return { index: workspaces.indexOf(ws) + 1 };
    }
    case "zoom-pane": {
      const { ws, pane } = targetPane(req);
      if (ws.zoomedPaneId === pane.id) unzoom(ws);
      else {
        selectWorkspace(ws.id);
        activatePane(ws, pane.id);
        toggleZoom(ws);
      }
      return { zoomed: ws.zoomedPaneId === pane.id };
    }
    case "equalize":
      equalizeWorkspace(targetWorkspace(req));
      return {};
    case "font-size": {
      const v = str(a.value) ?? "";
      const n = Number(v);
      if (v === "reset") setFontSize(null);
      else if (/^[+-]\d+$/.test(v)) setFontSize(currentFontSize() + n);
      else if (/^\d+$/.test(v)) setFontSize(n);
      else throw new Error("font-size needs +N, -N, reset or a size N");
      refreshTerminals();
      return { fontSize: currentFontSize() };
    }
    case "palette":
      openPalette("commands");
      return {};
    case "reload-config": {
      const err = await loadConfig();
      if (err) throw new Error(err);
      return {};
    }
    case "identify": {
      const c = caller(req);
      if (!c) throw new Error("not running inside an Muxbird terminal");
      return { workspaceId: c.ws.id, paneId: c.pane.id, surfaceId: c.surface.id };
    }
    case "list":
      return listData();
    case "queue":
      return queueCommand(req);
    case "usage": {
      const a = req.args as Record<string, unknown>;
      if (a.all) return usageReport(0, String(a.by ?? "model"));
      if (a.days !== undefined && Number(a.days) < 1) throw new Error("--days must be 1 to 3650 (or use --all)");
      return a.days || a.by ? usageReport(Number(a.days ?? 7), String(a.by ?? "model")) : usageData();
    }
    case "spawn": {
      const a = req.args as Record<string, unknown>;
      const str = (k: string) => (typeof a[k] === "string" ? (a[k] as string) : null);
      const cwd = str("cwd") ?? (caller(req)?.surface.cwd || "");
      return spawnAgents({ cwd, n: Number(a.n), agent: str("agent") ?? "", prompt: str("prompt") ?? "", base: str("base"), name: str("name") });
    }
    case "dispatch": {
      const a = req.args as Record<string, unknown>;
      if (a.action === "status") return { dispatches: dispatchStatus() };
      const parts = Array.isArray(a.parts) ? a.parts.filter((x): x is string => typeof x === "string") : [];
      const spec = specFromCli(String(a.goal ?? ""), parts, typeof a.code === "boolean" ? a.code : null, typeof a.chef === "string" ? a.chef : null,
        typeof a.layout === "string" ? a.layout : null, typeof a.cwd === "string" ? a.cwd : caller(req)?.surface.cwd || "");
      return { id: await startDispatch(spec), parts: spec.parts.length };
    }
    case "snapshot": {
      const a = req.args as Record<string, unknown>;
      const name = typeof a.name === "string" ? a.name : "";
      switch (a.action) {
        case "list": return { snapshots: await snapshotList() };
        case "save": await saveSnapshot(name); return {};
        case "open": return { workspacesAdded: await openSnapshot(name, a.replace === true) };
        case "delete": await deleteSnapshot(name); return {};
        default: throw new Error("snapshot needs save, list, open or delete");
      }
    }
    case "dispatch": {
      const a = req.args as Record<string, unknown>;
      if (a.action === "status") return { dispatches: dispatchStatus() };
      const parts = Array.isArray(a.parts) ? a.parts.filter((x): x is string => typeof x === "string") : [];
      const spec = specFromCli(String(a.goal ?? ""), parts, typeof a.code === "boolean" ? a.code : null, typeof a.chef === "string" ? a.chef : null,
        typeof a.layout === "string" ? a.layout : null, typeof a.cwd === "string" ? a.cwd : caller(req)?.surface.cwd || "");
      return { id: await startDispatch(spec), parts: spec.parts.length };
    }
    case "snapshot": {
      const a = req.args as Record<string, unknown>;
      const name = typeof a.name === "string" ? a.name : "";
      switch (a.action) {
        case "list": return { snapshots: await snapshotList() };
        case "save": await saveSnapshot(name); return {};
        case "open": return { workspacesAdded: await openSnapshot(name, a.replace === true) };
        case "delete": await deleteSnapshot(name); return {};
        default: throw new Error("snapshot needs save, list, open or delete");
      }
    }
    case "review": {
      const a = req.args as Record<string, unknown>;
      const cwd = typeof a.cwd === "string" ? a.cwd : caller(req)?.surface.cwd || "";
      return { surfaceId: await openReview(cwd, typeof a.name === "string" ? a.name : null) };
    }
    case "current-workspace": {
      const i = workspaces.findIndex((w) => w.id === activeId);
      if (i < 0) throw new Error("no active workspace");
      return { id: workspaces[i].id, name: workspaces[i].name, index: i + 1 };
    }
    case "select-workspace": {
      if (!str(a.workspace)) throw new Error("select-workspace needs --workspace");
      selectWorkspace(targetWorkspace(req).id);
      return {};
    }
    case "close-workspace":
      closeWorkspace(targetWorkspace(req).id);
      return {};
    case "new": {
      if (typeof (req.args as Record<string, unknown>).template === "string") {
        const made = await newFromTemplate((req.args as Record<string, string>).template);
        return { workspaceId: made.id };
      }
      const ws = await createWorkspace({ cwd: str(a.cwd), name: str(a.name) });
      return { workspaceId: ws.id, paneId: ws.activePaneId, surfaceId: currentSurface(ws)?.id };
    }
    case "new-tab": {
      const { ws, pane } = targetPane(req);
      selectWorkspace(ws.id);
      const s = await newTab(ws, pane, { cwd: str(a.cwd), name: str(a.name) ?? null });
      return { surfaceId: s.id };
    }
    case "close-tab":
      closeSurface(targetSurface(req).surface.id);
      return {};
    case "layout": {
      const name = str(a.name) ?? "";
      if (!layoutById(name)) throw new Error(`unknown layout "${name}" (${LAYOUTS.map((l) => l.id).join(", ")})`);
      await applyLayout(name, targetWorkspace(req));
      return {};
    }
    case "rename-tab": {
      const name = typeof a.name === "string" ? a.name : "";
      renameSurface(targetSurface(req).surface.id, name || null);
      return {};
    }
    case "split": {
      const dirs: Record<string, ["row" | "col", boolean]> = {
        right: ["row", false], down: ["col", false], left: ["row", true], up: ["col", true],
      };
      const d = dirs[String(a.dir)];
      if (!d) throw new Error("split needs right, down, left or up");
      const { ws, pane } = targetPane(req);
      const created = await splitAt(ws, pane.id, d[0], d[1]);
      const command = str(a.command);
      if (command) {
        // after the reply: wait for the new shell's first prompt, then run it
        whenReady(created.surface).then(() => invoke("pty_write", { id: created.surface.id, data: command + "\r" }));
      }
      return { paneId: created.pane.id, surfaceId: created.surface.id };
    }
    case "send": {
      const { surface } = targetSurface(req);
      if (surface.kind !== "terminal") throw new Error("not a terminal surface");
      await invoke("pty_write", { id: surface.id, data: String(a.text ?? "") });
      return {};
    }
    case "send-key": {
      const seq = KEYS[String(a.key).toLowerCase()];
      if (!seq) throw new Error(`unknown key '${a.key}' (known: ${Object.keys(KEYS).join(" ")})`);
      const { surface } = targetSurface(req);
      if (surface.kind !== "terminal") throw new Error("not a terminal surface");
      await invoke("pty_write", { id: surface.id, data: seq });
      return {};
    }
    case "focus": {
      const id = str(a.id);
      if (!id) throw new Error("focus needs an id");
      const s = findSurfaceHit(id);
      if (s) focusSurface(s.item.id);
      else {
        const p = findPaneHit(id);
        const ps = p && activeSurface(p.item);
        if (ps) focusSurface(ps.id);
        else {
          const w = findWsHit(id);
          if (!w) throw new Error(`no surface, pane or workspace matches '${id}'`);
          selectWorkspace(w.ws.id);
        }
      }
      return {};
    }
    case "rename": {
      const name = str(a.name)?.trim();
      if (!name) throw new Error("rename needs a name");
      renameWorkspace(targetWorkspace(req).id, name);
      return {};
    }
    case "notify": {
      const { surface } = targetSurface(req);
      const title = [str(a.title), str(a.subtitle)].filter(Boolean).join(" — ");
      notify(surface.id, title, str(a.body) ?? "");
      return {};
    }
    case "list-notifications":
      return { notifications: notificationHistory() };
    case "clear-notifications":
      clearNotifications();
      return {};
    case "mark-prompted":
      markPrompted(targetSurface(req).surface.id);
      return {};
    case "set-status": {
      const key = str(a.key), text = str(a.text);
      if (!key || !text) throw new Error("set-status needs KEY and TEXT");
      const priority = Number(a.priority ?? 0);
      if (!Number.isFinite(priority)) throw new Error("--priority must be a number");
      setStatus(targetWorkspace(req), key, { text, icon: str(a.icon), color: str(a.color), priority });
      return {};
    }
    case "clear-status": {
      const key = str(a.key);
      if (!key) throw new Error("clear-status needs KEY");
      clearStatus(targetWorkspace(req), key);
      return {};
    }
    case "list-status":
      return { status: statusList(targetWorkspace(req)) };
    case "set-progress": {
      const value = Number(a.value);
      if (!Number.isFinite(value)) throw new Error("set-progress needs a number between 0.0 and 1.0");
      setProgress(targetWorkspace(req), value, str(a.label));
      return {};
    }
    case "clear-progress":
      clearProgress(targetWorkspace(req));
      return {};
    case "log": {
      const text = str(a.text);
      if (!text) throw new Error("log needs a message");
      const level = (str(a.level) ?? "info") as LogLevel;
      if (!LEVELS.includes(level)) throw new Error(`--level must be one of ${LEVELS.join(", ")}`);
      addLog(targetWorkspace(req), { level, source: str(a.source), text });
      return {};
    }
    case "clear-log":
      clearLog(targetWorkspace(req));
      return {};
    case "list-log": {
      const ws = targetWorkspace(req);
      const limit = Number(a.limit ?? 0);
      return { log: limit > 0 ? ws.log.slice(-limit) : ws.log };
    }
    case "sidebar-state": {
      const ws = targetWorkspace(req);
      const cur = currentSurface(ws);
      return {
        workspaceId: ws.id, name: ws.name, cwd: cur?.cwd ?? "", branch: cur?.branch ?? null,
        ports: unionPorts(ws), status: statusList(ws), progress: ws.progress, log: ws.log,
      };
    }
    case "agent-event": {
      // from `mb agent-hook <agent> <event>`: the agent's state and session id in the caller's terminal
      const { surface } = targetSurface(req);
      const kind = str(a.kind);
      const event = str(a.event);
      if (!isAgentKind(kind)) throw new Error("unknown agent");
      if (!event || !/^[a-z-]{1,30}$/.test(event)) throw new Error("bad event");
      const sessionId = str(a.sessionId);
      if (sessionId && !/^[\w-]{1,100}$/.test(sessionId)) throw new Error("bad session id");
      const cwd = str(a.cwd);
      applyAgent(surface, { type: "hook", kind, event, sessionId: sessionId || undefined, cwd: cwd && cwd.length < 1000 ? cwd : undefined });
      return {};
    }
    case "restore-session": {
      const exp = str(a.export), from = str(a.from);
      if (exp) {
        await exportTo(exp, a.force === true);
        return { exported: exp };
      }
      const added = from ? await restoreFromFile(from) : await reopenPrevious();
      if (!from && added === 0) throw new Error("no previous session to reopen");
      return { workspacesAdded: added };
    }
    case "browser": {
      const b = a as unknown as BrowserReq;
      const sid = b.flags?.surface ?? b.flags?.tab;
      let explicit = null;
      if (sid) {
        const hit = findSurfaceHit(sid);
        if (!hit) throw new Error(`no surface matches '${sid}'`);
        if (hit.item.kind !== "browser") throw new Error(`surface '${sid}' is not a browser`);
        explicit = locateSurface(hit.item.id) as Parameters<typeof browserCommand>[1];
      }
      return browserCommand({ sub: b.sub, pos: b.pos ?? [], flags: b.flags ?? {} }, explicit, caller(req));
    }
    default:
      throw new Error(`unknown command '${req.cmd}'`);
  }
}

export function startApi() {
  listen<Req>("api-request", async ({ payload }) => {
    let response: unknown;
    try {
      response = { ok: true, data: await dispatch(payload) };
    } catch (e) {
      response = { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    await invoke("api_reply", { reqId: payload.reqId, response }).catch(() => {});
  });
}

