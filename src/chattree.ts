// The chat tree under a workspace row: open chats (click → focus), recent chats (click → resume) and "+ New chat".
import { invoke } from "@tauri-apps/api/core";
import { allSurfaces, chatName, tabLabel, type Surface } from "./panes";
import { AGENT_INFO } from "./agents";
import { cfg } from "./configmodel";
import { openChats, recentChats, resumeCommand, SHOWN_RECENT, ago, stepChat, isHidden, setHidden, jobDot, type Hidden, type PastChat } from "./chats";
import {
  workspaces, activeId, activeWorkspace, activePane, currentSurface, selectWorkspace, focusSurface, closeSurface, newTab,
  whenReady, refreshSurface, type Workspace,
} from "./workspaces";
import { createOverlay, button, h } from "./overlay";
import { logError } from "./log";
import { matchJob, type Job } from "./chats";

let byCwd: Record<string, PastChat[]> = {};
let rerender = () => {};
let loading = false;

/** The folders a workspace's chats belong to: where its terminals and agents are. */
export function folders(ws: Workspace): string[] {
  const dirs = allSurfaces(ws.root).flatMap((s) => (s.kind === "terminal" ? [s.agent?.cwd, s.cwd] : []));
  return [...new Set(dirs.filter((d): d is string => !!d))];
}

export const expanded = (ws: Workspace) => ws.chatsOpen ?? cfg().sidebar.chatTree === "expanded";

export async function refreshChats() {
  if (loading || cfg().sidebar.chatTree === "off") return;
  const cwds = [...new Set(workspaces.flatMap(folders))];
  if (!cwds.length) return;
  loading = true;
  try {
    const got = await invoke<Record<string, Omit<PastChat, "cwd">[]>>("recent_chats", { cwds });
    const next = Object.fromEntries(Object.entries(got).map(([cwd, list]) => [cwd, list.map((c) => ({ ...c, cwd }))]));
    if (JSON.stringify(next) !== JSON.stringify(byCwd)) {
      byCwd = next;
      rerender();
    }
  } catch (e) {
    logError("recent chats", e, "warn");
  } finally {
    loading = false;
  }
}

export function startChatTree(render: () => void) {
  rerender = render;
  setInterval(refreshChats, 2_000); // Claude's job files are small and cached by their time stamps
  // "waiting 3m" counts up
  setInterval(() => { if (workspaces.some((w) => allSurfaces(w.root).some((s) => s.agent?.state === "waiting"))) rerender(); }, 30_000);
  setTimeout(refreshChats, 1500);
  setInterval(refreshNames, 2_000);
  setTimeout(refreshNames, 1000);
}

let naming = false;
/** Gives every open Claude tab the name Claude's agents view has for its chat (and forgets it when the chat is gone). */
export async function refreshNames() {
  if (naming) return;
  naming = true;
  try {
    const got = await invoke<{ jobs: Job[]; refs: Record<string, string> }>("chat_names");
    let any = false;
    // 26.1 step 2: a Claude tab the agents view doesn't list is named by its transcript's /rename title
    const unlisted = workspaces.flatMap((ws) => allSurfaces(ws.root)).filter((s) => s.kind === "terminal" && s.agent?.kind === "claude" && s.agent.sessionId && !matchJob(got.jobs, got.refs[s.id], s.agent.sessionId, s.job?.id));
    const titles: Record<string, string> = unlisted.length ? await invoke<Record<string, string>>("chat_titles", { ids: unlisted.map((s) => s.agent!.sessionId) }).catch(() => ({})) : {};
    for (const ws of workspaces) {
      for (const s of allSurfaces(ws.root)) {
        if (s.kind !== "terminal") continue;
        const j = matchJob(got.jobs, got.refs[s.id], s.agent?.sessionId, s.job?.id);
        const t = !j && s.agent?.sessionId ? titles[s.agent.sessionId] : undefined;
        const next = j ? { name: j.name, id: j.attach, session: j.id } : t ? { name: t, id: "", session: s.agent!.sessionId! } : undefined;
        if (JSON.stringify(next) === JSON.stringify(s.job)) continue;
        s.job = next;
        any = true;
        refreshSurface(s);
      }
    }
    if (any) changed();
  } catch (e) {
    logError("chat names", e, "warn");
  } finally {
    naming = false;
  }
}

const openIds = () => new Set(workspaces.flatMap((w) => allSurfaces(w.root)).flatMap((s) => [s.agent?.sessionId, s.kind === "terminal" ? s.job?.session : undefined]).filter((x): x is string => !!x));

const HIDDEN_KEY = "muxbird.hiddenChats";
const hiddenChats = (): Hidden => { try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? "{}") ?? {}; } catch { return {}; } };
function hide(chat: PastChat, on: boolean) {
  localStorage.setItem(HIDDEN_KEY, JSON.stringify(setHidden(hiddenChats(), chat, on)));
  rerender();
}

const allPast = (ws: Workspace) => recentChats(byCwd, folders(ws), openIds());
export const pastChats = (ws: Workspace) => { const h0 = hiddenChats(); return allPast(ws).filter((c) => !isHidden(h0, c)); };

/** The palette's "Show hidden chats": click one to put it back. */
export function showHiddenChats() {
  const h0 = hiddenChats();
  const list = [...new Map(workspaces.flatMap(allPast).filter((c) => isHidden(h0, c)).map((c) => [c.id, c])).values()];
  menu.el.replaceChildren(h("div", "ov-title", "Hidden chats"),
    ...(list.length ? list.map((c) => button(`Show again: ${c.title}`, () => { hide(c, false); menu.close(); }, "ov-item"))
      : [h("div", "ov-item", "Nothing is hidden in the open workspaces.")]));
  menu.open();
  menu.el.querySelector<HTMLElement>("button")?.focus();
}

function recentMenu(chat: PastChat) {
  menu.el.replaceChildren(h("div", "ov-title", chat.title),
    button("Hide from list", () => { hide(chat, true); menu.close(); }, "ov-item"));
  menu.open();
  menu.el.querySelector<HTMLElement>("button")?.focus();
}

export const openLabel = (s: Surface) => chatName(s) ?? tabLabel(s);

/** A new tab in the workspace's active pane that runs `command` once the shell is ready. */
export async function openInNewTab(ws: Workspace, command: string | null, cwd?: string, made?: (surfaceId: string) => void, inPane?: import("./panes").Pane) {
  selectWorkspace(ws.id);
  const pane = inPane ?? activePane(ws);
  if (!pane) return;
  const s = await newTab(ws, pane, cwd ? { cwd } : {});
  made?.(s.id);
  if (!command || s.kind !== "terminal") return;
  await whenReady(s);
  if (!s.exited) await invoke("pty_write", { id: s.id, data: command + "\r" }); // the user clicked it
}

export function resume(ws: Workspace, chat: PastChat) {
  const cmd = resumeCommand(chat);
  if (!cmd) return;
  // a chat that is already open anywhere: jump to it, never a second copy
  const open = workspaces.flatMap((w) => allSurfaces(w.root)).find((s) => s.kind === "terminal" && !s.exited && (s.agent?.sessionId === chat.id || s.job?.session === chat.id));
  if (open) return focusSurface(open.id);
  openInNewTab(ws, cmd, chat.cwd, (id) => {
    const s = workspaces.flatMap((w) => allSurfaces(w.root)).find((x) => x.id === id);
    if (s?.kind === "terminal" && chat.attach) { s.job = { name: chat.title, id: chat.attach, session: chat.id }; refreshSurface(s); }
  }).catch((e) => logError("resume chat", e, "warn"));
}

export function stepOpenChat(step: 1 | -1) {
  const ws = activeWorkspace();
  if (!ws) return;
  const id = stepChat(allSurfaces(ws.root).map((s) => s.id), currentSurface(ws)?.id, step);
  if (id) focusSurface(id);
}

// --- "+ New chat" ------------------------------------------------------------------------------------------

export const NEW_CHATS: [string, string | null, string | null][] = [
  ["Claude Code", "claude", "claude"], ["Claude Code — Opus", "claude --model opus", "claude"],
  ["Claude Code — Sonnet", "claude --model sonnet", "claude"], ["Codex", "codex", "codex"],
  ["Antigravity CLI", "agy", "agy"], ["OpenCode", "opencode", "opencode"], ["Plain shell", null, null],
];
const menu = createOverlay("newchat", "chat-menu");

/** The agents of NEW_CHATS that are installed (plus a plain shell). */
export async function installedChats() {
  const names = NEW_CHATS.map(([, , exe]) => exe).filter((x): x is string => !!x);
  const found = await invoke<string[]>("agents_on_path", { names }).catch(() => names);
  return NEW_CHATS.filter(([, , exe]) => !exe || found.includes(exe));
}

async function newChatMenu(ws: Workspace) {
  menu.el.replaceChildren(h("div", "ov-title", "New chat"),
    ...(await installedChats()).map(([label, cmd]) =>
      button(label, () => { menu.close(false); openInNewTab(ws, cmd).catch((e) => logError("new chat", e, "warn")); }, "ov-item")));
  menu.open();
  menu.el.querySelector<HTMLElement>("button")?.focus();
}

// --- rendering ---------------------------------------------------------------------------------------------

/** Pointer-down (the sidebar re-renders while agents work, which can swallow a click); Enter/Space still work. */
function act(el: HTMLElement, run: () => void, middle?: () => void) {
  el.addEventListener("pointerdown", (e) => {
    e.stopPropagation(); // not a row drag or workspace click
    if (e.button === 0) run();
    else if (e.button === 1 && middle) { e.preventDefault(); middle(); }
  });
  el.addEventListener("click", (e) => { e.stopPropagation(); if (e.detail === 0) run(); });
}

function line(className: string, text: string, hint: string, run: () => void, middle?: () => void) {
  const row = h("button", `tree-line ${className}`);
  row.type = "button";
  row.title = text;
  row.append(h("span", "tree-text", text), h("span", "tree-hint", hint));
  act(row, run, middle);
  return row;
}

export function arrow(ws: Workspace): HTMLElement {
  const a = h("button", "tree-arrow", expanded(ws) ? "▾" : "▸");
  a.type = "button";
  a.title = expanded(ws) ? "Hide chats" : "Show chats";
  a.setAttribute("aria-expanded", String(expanded(ws)));
  act(a, () => toggleTree(ws));
  return a;
}

/** Remembered with the session. */
export function toggleTree(ws: Workspace, open = !expanded(ws)) {
  ws.chatsOpen = open;
  changed();
  if (open) refreshChats();
}

const changed = () => { rerender(); document.dispatchEvent(new Event("muxbird-tree")); };

/** `badge` adds what a chat line shows after its name (the queue count). */
export function renderTree(ws: Workspace, badge: (surfaceId: string) => string): HTMLElement {
  const box = h("div", "tree");
  const current = ws.id === activeId ? currentSurface(ws)?.id : undefined;
  const inputs = allSurfaces(ws.root).map((s) => ({ id: s.id, label: openLabel(s), kind: s.kind, agent: s.agent, active: s.id === current }));
  for (const c of openChats(inputs, Date.now())) {
    const mark = c.agent ? AGENT_INFO[c.agent.kind].letter : c.kind === "browser" ? "◎" : "›";
    const row = line(c.active ? "open active" : "open", c.label, [badge(c.id), c.waiting ?? ""].filter(Boolean).join(" "),
      () => focusSurface(c.id), () => closeSurface(c.id));
    const dot = h("span", `agent-dot ${c.agent ? "state-" + c.agent.state : "state-none"}`);
    row.prepend(h("span", "tree-mark", mark), dot);
    const x = h("span", "tree-close", "×");
    x.title = "Close";
    act(x, () => closeSurface(c.id));
    row.append(x);
    row.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      row.dispatchEvent(new CustomEvent("muxbird-queue", { bubbles: true, detail: c.id }));
    });
    box.append(row);
  }
  const past = pastChats(ws);
  if (past.length) {
    // no job id on any Claude chat = this Claude Code has no agents view
    const history = past.some((c) => c.kind === "claude") && !past.some((c) => c.attach);
    const head = h("button", "tree-line tree-head", `Recent ${ws.recentOpen ? "▾" : "▸"}${history ? " — from /resume history" : ""}`);
    head.type = "button";
    head.setAttribute("aria-expanded", String(!!ws.recentOpen));
    act(head, () => { ws.recentOpen = !ws.recentOpen; changed(); });
    box.append(head);
    if (ws.recentOpen) {
      for (const c of past.slice(0, SHOWN_RECENT)) {
        const row = line("past", c.title, `${c.kind === "codex" ? "X " : ""}${ago(Date.now() - c.updated)}`, () => resume(ws, c));
        if (c.attach) row.prepend(h("span", `agent-dot ${jobDot(c.state)}`));
        row.title = c.state ? `${c.title} (${c.state})` : c.title;
        row.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); recentMenu(c); });
        box.append(row);
      }
      if (past.length > SHOWN_RECENT) box.append(line("more", `more… (${past.length - SHOWN_RECENT})`, "", () => box.dispatchEvent(new CustomEvent("muxbird-more", { bubbles: true, detail: ws.id }))));
    }
  }
  box.append(line("new", "+ New chat", "", () => { newChatMenu(ws); }));
  return box;
}
