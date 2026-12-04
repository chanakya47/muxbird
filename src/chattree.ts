// The chat tree under a workspace row: open chats (click → focus), recent chats (click → resume) and "+ New chat".
import { invoke } from "@tauri-apps/api/core";
import { allSurfaces, chatName, tabLabel, type Surface } from "./panes";
import { AGENT_INFO } from "./agents";
import { cfg } from "./configmodel";
import { openChats, recentChats, resumeCommand, SHOWN_RECENT, ago, stepChat, type PastChat } from "./chats";
import {
  workspaces, activeId, activeWorkspace, activePane, currentSurface, selectWorkspace, focusSurface, closeSurface, newTab,
  whenReady, type Workspace,
} from "./workspaces";
import { createOverlay, button, h } from "./overlay";
import { logError } from "./log";

let byCwd: Record<string, PastChat[]> = {};
let rerender = () => {};
let loading = false;

/** The folders a workspace's chats belong to: where its terminals and agents are. */
export function folders(ws: Workspace): string[] {
  const dirs = allSurfaces(ws.root).flatMap((s) => (s.kind === "terminal" ? [s.agent?.cwd, s.cwd] : []));
  return [...new Set(dirs.filter((d): d is string => !!d))];
}

export const expanded = (ws: Workspace) => ws.tree ?? cfg().sidebar.chatTree === "expanded";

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
  setInterval(refreshChats, 15_000);
  // "waiting 3m" counts up
  setInterval(() => { if (workspaces.some((w) => allSurfaces(w.root).some((s) => s.agent?.state === "waiting"))) rerender(); }, 30_000);
  setTimeout(refreshChats, 1500);
}

const openIds = () => new Set(workspaces.flatMap((w) => allSurfaces(w.root)).map((s) => s.agent?.sessionId).filter((x): x is string => !!x));

export const pastChats = (ws: Workspace) => recentChats(byCwd, folders(ws), openIds());

export const openLabel = (s: Surface) => chatName(s) ?? tabLabel(s);

/** A new tab in the workspace's active pane that runs `command` once the shell is ready. */
export async function openInNewTab(ws: Workspace, command: string | null, cwd?: string) {
  selectWorkspace(ws.id);
  const pane = activePane(ws);
  if (!pane) return;
  const s = await newTab(ws, pane, cwd ? { cwd } : {});
  if (!command || s.kind !== "terminal") return;
  await whenReady(s);
  if (!s.exited) await invoke("pty_write", { id: s.id, data: command + "\r" }); // the user clicked it
}

export function resume(ws: Workspace, chat: PastChat) {
  const cmd = resumeCommand(chat);
  if (cmd) openInNewTab(ws, cmd, chat.cwd).catch((e) => logError("resume chat", e, "warn"));
}

export function stepOpenChat(step: 1 | -1) {
  const ws = activeWorkspace();
  if (!ws) return;
  const id = stepChat(allSurfaces(ws.root).map((s) => s.id), currentSurface(ws)?.id, step);
  if (id) focusSurface(id);
}

// --- "+ New chat" ------------------------------------------------------------------------------------------

const NEW_CHATS: [string, string | null, string | null][] = [
  ["Claude Code", "claude", "claude"], ["Claude Code — Opus", "claude --model opus", "claude"],
  ["Claude Code — Sonnet", "claude --model sonnet", "claude"], ["Codex", "codex", "codex"],
  ["Antigravity CLI", "agy", "agy"], ["OpenCode", "opencode", "opencode"], ["Plain shell", null, null],
];
const menu = createOverlay("newchat", "chat-menu");

async function newChatMenu(ws: Workspace) {
  const names = NEW_CHATS.map(([, , exe]) => exe).filter((x): x is string => !!x);
  const found = await invoke<string[]>("agents_on_path", { names }).catch(() => names);
  menu.el.replaceChildren(h("div", "ov-title", "New chat"),
    ...NEW_CHATS.filter(([, , exe]) => !exe || found.includes(exe)).map(([label, cmd]) =>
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
  act(a, () => { ws.tree = !expanded(ws); rerender(); refreshChats(); });
  return a;
}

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
    box.append(h("div", "tree-head", "Recent"));
    for (const c of past.slice(0, SHOWN_RECENT)) {
      box.append(line("past", c.title, `${c.kind === "codex" ? "X " : ""}${ago(Date.now() - c.updated)}`, () => resume(ws, c)));
    }
    if (past.length > SHOWN_RECENT) box.append(line("more", `more… (${past.length - SHOWN_RECENT})`, "", () => box.dispatchEvent(new CustomEvent("muxbird-more", { bubbles: true, detail: ws.name }))));
  }
  box.append(line("new", "+ New chat", "", () => { newChatMenu(ws); }));
  return box;
}
