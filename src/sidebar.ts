import {
  workspaces, activeId, refocusCurrent, openLocalUrl, selectWorkspace, renameWorkspace, createWorkspace, currentSurface,
  moveWorkspace, moveWorkspaceTo, setWorkspaceColor, closeWorkspace, type Workspace,
} from "./workspaces";
import { sumUsage, usageLabel, usageNote } from "./usage";
import { setOverlay } from "./browser";
import { icon } from "./icons";
import { WS_COLORS, colorValue } from "./colors";
import { allPanes, allSurfaces, chatName } from "./panes";
import { AGENT_INFO } from "./agents";
import { shortenHome } from "./osc";
import { openUrl } from "@tauri-apps/plugin-opener";
import { cfg } from "./configmodel";
import { arrow, expanded, renderTree, startChatTree } from "./chattree";
import { clampWidth, sidebarMode, toggleSidebar } from "./sidebarstate";
import { updateConfig } from "./config";

const PANEL_ICON = icon("panelLeft", 16, 1.75);
let list: HTMLElement;
let rail: HTMLElement;
let editing: string | null = null;
let dragging = false; // a row is being dragged: no re-render until it's dropped
let suppressClick = false;
let home = "";
export function setHome(dir: string) { home = dir; }

export function initSidebar(root: HTMLElement) {
  root.innerHTML = `
    <div class="sidebar-header">
      <button class="side-toggle" title="Hide sidebar (Ctrl+Shift+B)" aria-label="Toggle sidebar">${PANEL_ICON}</button>
      <span class="sidebar-title">Workspaces</span>
      <button class="new-btn" title="New workspace (Ctrl+Shift+N)" aria-label="New workspace">${icon("plus", 16, 1.75)}</button>
    </div>
    <div class="ws-list"></div>
    <div class="rail"><button class="side-toggle" title="Show sidebar (Ctrl+Shift+B)" aria-label="Toggle sidebar">${PANEL_ICON}</button><div class="rail-list"></div><button class="rail-new" title="New workspace (Ctrl+Shift+N)" aria-label="New workspace">${icon("plus", 16, 1.75)}</button></div>
    <div class="sidebar-edge" title="Drag to resize · double-click: default"></div>`;
  root.querySelectorAll(".side-toggle").forEach((b) => b.addEventListener("click", () => toggleSidebar()));
  rail = root.querySelector(".rail-list")!;
  root.querySelector(".rail-new")!.addEventListener("click", () => createWorkspace());
  initEdge(root.querySelector<HTMLElement>(".sidebar-edge")!);
  startChatTree(renderSidebar);
  root.querySelector(".new-btn")!.addEventListener("click", () => createWorkspace());
  list = root.querySelector(".ws-list")!;
  // Delegated: the first click of a double-click re-renders the rows, so per-row listeners miss it.
  list.addEventListener("dblclick", (e) => {
    const name = (e.target as HTMLElement).closest<HTMLElement>(".ws-name");
    const id = name?.closest<HTMLElement>(".ws-row")?.dataset.id;
    if (name && id) startRename(id, name);
  });
}

/** What a chat line shows after its name (set by the queue). */
let queueBadge: (surfaceId: string) => string = () => "";
export function setQueueBadge(fn: (surfaceId: string) => string) { queueBadge = fn; }

export function renderSidebar() {
  renderRail();
  if (editing || dragging) return; // don't clobber an open rename input or a drag
  // rows are rebuilt on every change: keep keyboard focus on the same control of the tree
  const held = list.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  const heldRow = held?.closest<HTMLElement>(".ws-row");
  const heldAt = heldRow ? [...heldRow.querySelectorAll("button")].indexOf(held as HTMLButtonElement) : -1;
  list.replaceChildren(
    ...workspaces.map((ws, i) => {
      const row = document.createElement("div");
      row.className = "ws-row" + (ws.id === activeId ? " active" : "");
      row.dataset.id = ws.id;
      row.innerHTML =
        `<div class="ws-line1"><span class="ws-name"></span><span class="ws-panes"></span>` +
        `<span class="ws-badge"></span><span class="ws-index"></span></div><div class="ws-line ws-chat"></div>` +
        `<div class="ws-line ws-cwd"></div><div class="ws-line ws-meta"></div><div class="ws-line ws-usage"></div><div class="ws-line ws-notif"></div>` +
        `<div class="ws-pills"></div><div class="ws-progress"><div class="ws-progress-label"></div>` +
        `<div class="ws-progress-track"><div class="ws-progress-fill"></div></div></div><div class="ws-line ws-log"></div>`;
      const set = (sel: string, text: string) => {
        const el = row.querySelector<HTMLElement>(sel)!;
        el.textContent = text;
        el.hidden = !text; // empty lines are hidden
      };
      const panes = allPanes(ws.root);
      const surfaces = allSurfaces(ws.root);
      const active = currentSurface(ws);
      // a waiting agent counts as (at least) one unread: it needs you
      const unread = surfaces.reduce((n, s) => n + Math.max(s.unread, s.agent?.state === "waiting" ? 1 : 0), 0);
      const latest = surfaces
        .filter((s) => s.unread > 0 && s.lastNotif)
        .sort((a, b) => b.lastNotif!.time - a.lastNotif!.time)[0];
      const show = cfg().sidebar;
      const ports = show.showPorts ? [...new Set(surfaces.flatMap((s) => s.ports))].sort((a, b) => a - b) : [];
      const branch = show.showBranch && active?.branch ? `⎇ ${active.branch}` : "";

      set(".ws-name", ws.name);
      row.querySelector<HTMLElement>(".ws-name")!.hidden = false;
      set(".ws-panes", panes.length > 1 ? `▦ ${panes.length}` : "");
      const chat = active && chatName(active);
      const otherChats = surfaces.filter((s) => s !== active && chatName(s)).length;
      // one state dot per running agent, then the chat name (or the agents' names when there's none)
      const agents = surfaces.filter((s) => s.agent);
      const chatText = show.showChatName && chat ? `▸ ${chat}${otherChats ? `  +${otherChats}` : ""}`
        : agents.map((s) => AGENT_INFO[s.agent!.kind].name).join(", ");
      const chatEl = row.querySelector<HTMLElement>(".ws-chat")!;
      chatEl.replaceChildren(...agents.map((s) => {
        const dot = document.createElement("span");
        dot.className = `agent-dot state-${s.agent!.state}`;
        dot.title = `${AGENT_INFO[s.agent!.kind].name}: ${s.agent!.state}`;
        return dot;
      }), chatText);
      // collapsed rows still say how much is queued
      const queued = expanded(ws) && show.chatTree !== "off" ? "" : surfaces.map((s) => queueBadge(s.id)).filter(Boolean).join(" ");
      if (queued) chatEl.append(`  ${queued}`);
      chatEl.hidden = !agents.length && !chatText && !queued;
      set(".ws-badge", unread ? `●${unread}` : "");
      set(".ws-index", i < 9 ? String(i + 1) : "");
      set(".ws-cwd", active?.cwd ? tailPath(shortenHome(active.cwd, home)) : "");
      row.querySelector<HTMLElement>(".ws-cwd")!.title = active?.cwd ?? "";
      renderPorts(row.querySelector<HTMLElement>(".ws-meta")!, ws, branch, ports);
      if (show.showUsage) {
        const u = sumUsage(surfaces.map((s) => (s.kind === "terminal" ? s.usage : null)), cfg().usage.prices);
        set(".ws-usage", u.tokens ? `⟡ ${usageLabel(u)}` : "");
        row.querySelector<HTMLElement>(".ws-usage")!.title = usageNote(u);
      } else set(".ws-usage", "");
      set(".ws-notif", latest && show.showNotificationMessage ? latest.lastNotif!.body || latest.lastNotif!.title : "");
      renderMeta(row, ws);
      if (show.chatTree !== "off") {
        row.querySelector(".ws-line1")!.prepend(arrow(ws));
        if (expanded(ws)) {
          chatEl.hidden = true;
          chatEl.after(renderTree(ws, queueBadge));
        }
      }
      const color = colorValue(ws.color);
      row.classList.toggle("colored", !!color);
      if (color) row.style.setProperty("--ws-color", color);
      row.addEventListener("click", () => { if (!suppressClick) selectWorkspace(ws.id); });
      row.addEventListener("pointerdown", (e) => startRowDrag(e, ws.id, row));
      row.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openMenu(ws.id, e.clientX, e.clientY);
      });
      return row;
    }),
  );
  if (heldAt >= 0) list.querySelector(`.ws-row[data-id="${CSS.escape(heldRow!.dataset.id!)}"]`)?.querySelectorAll("button")[heldAt]?.focus();
}

/** "~\AppData\Local\Temp\work\proj one" -> "…\work\proj one": the folder you look for is at the end, not the start. */
export function tailPath(p: string): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  return parts.length > 3 ? `…\\${parts.slice(-2).join("\\")}` : p;
}

/** The collapsed sidebar: one square per workspace (number or first letter, its colour, a dot when it needs you). */
function renderRail() {
  rail.replaceChildren(...workspaces.map((ws, i) => {
    const b = document.createElement("button");
    b.className = "rail-ws" + (ws.id === activeId ? " active" : "");
    b.dataset.id = ws.id;
    const surfaces = allSurfaces(ws.root);
    const need = surfaces.some((s) => s.unread > 0 || s.agent?.state === "waiting");
    const chat = chatName(currentSurface(ws) ?? surfaces[0] ?? { title: "" });
    b.title = chat ? `${ws.name} — ${chat}` : ws.name;
    b.textContent = i < 9 ? String(i + 1) : (ws.name.trim()[0] ?? "?").toUpperCase();
    const color = colorValue(ws.color);
    if (color) b.style.setProperty("--ws-color", color);
    b.classList.toggle("colored", !!color);
    if (need) b.append(Object.assign(document.createElement("span"), { className: "rail-dot" }));
    b.addEventListener("click", () => selectWorkspace(ws.id));
    return b;
  }));
}

/** Drag the sidebar's right edge: width 180–420, saved to sidebar.width; double-click = the default. */
function initEdge(edge: HTMLElement) {
  edge.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || sidebarMode() !== "full") return;
    e.preventDefault();
    edge.setPointerCapture(e.pointerId);
    document.body.classList.add("dragging-edge");
    const move = (ev: PointerEvent) => document.body.style.setProperty("--sidebar-width", `${clampWidth(ev.clientX)}px`);
    const up = (ev: PointerEvent) => {
      edge.removeEventListener("pointermove", move);
      edge.removeEventListener("pointerup", up);
      edge.removeEventListener("pointercancel", up);
      document.body.classList.remove("dragging-edge");
      updateConfig([[["sidebar", "width"], clampWidth(ev.clientX)]]).catch((err) => console.warn("sidebar width not saved", err));
    };
    edge.addEventListener("pointermove", move);
    edge.addEventListener("pointerup", up);
    edge.addEventListener("pointercancel", up);
  });
  edge.addEventListener("dblclick", () => updateConfig([[["sidebar", "width"], 240]]).catch(() => {}));
}

/** `⎇ main  ·  :3000 :5173 +2` — each port opens http://localhost:PORT in the built-in browser. */
function renderPorts(el: HTMLElement, ws: Workspace, branch: string, ports: number[]) {
  el.replaceChildren();
  if (branch) el.append(branch);
  if (branch && ports.length) el.append("  ·  ");
  ports.slice(0, 4).forEach((port, i) => {
    if (i) el.append(" ");
    const a = document.createElement("span");
    a.className = "ws-port";
    a.textContent = `:${port}`;
    a.title = `Open http://localhost:${port}`;
    a.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!cfg().browser.openLocalLinksInApp) return void openUrl(`http://localhost:${port}`);
      selectWorkspace(ws.id);
      openLocalUrl(ws, null, `http://localhost:${port}`);
    });
    el.append(a);
  });
  if (ports.length > 4) el.append(` +${ports.length - 4}`);
  el.hidden = !branch && !ports.length;
}

const LOG_COLORS: Record<string, string> = {
  info: "var(--text-dim)", progress: "var(--accent)", success: "var(--ok)", warning: "var(--warn)", error: "var(--bad)",
};

/** Status pills, progress bar and last log line (set by `mb set-status` / `set-progress` / `log`). */
function renderMeta(row: HTMLElement, ws: Workspace) {
  const pills = row.querySelector<HTMLElement>(".ws-pills")!;
  const sorted = [...ws.status].sort(([ka, a], [kb, b]) => b.priority - a.priority || ka.localeCompare(kb));
  const show = cfg().sidebar;
  pills.hidden = sorted.length === 0 || !show.showStatus;
  pills.replaceChildren(
    ...sorted.map(([key, p]) => {
      const el = document.createElement("span");
      el.className = "ws-pill";
      // shortcut: icon is shown as literal text/emoji, no icon set; upgrade if needed
      el.textContent = (p.icon ? `${p.icon} ` : "") + p.text;
      el.title = key;
      if (key === "dispatch") { // opens the floating Dispatch window (dispatchwin.ts listens)
        el.title = "Show the Dispatch window";
        el.style.cursor = "pointer";
        el.addEventListener("click", (e) => { e.stopPropagation(); document.dispatchEvent(new Event("muxbird-dispatch-window")); });
      }
      el.style.background = `color-mix(in srgb, ${p.color || "var(--accent)"} 20%, transparent)`;
      return el;
    }),
  );
  const prog = row.querySelector<HTMLElement>(".ws-progress")!;
  prog.hidden = !ws.progress || !show.showProgress;
  if (ws.progress) {
    const label = row.querySelector<HTMLElement>(".ws-progress-label")!;
    label.textContent = ws.progress.label ?? "";
    label.hidden = !ws.progress.label;
    row.querySelector<HTMLElement>(".ws-progress-fill")!.style.width = `${ws.progress.value * 100}%`;
  }
  const last = ws.log[ws.log.length - 1];
  const log = row.querySelector<HTMLElement>(".ws-log")!;
  log.hidden = !last || !show.showLog;
  if (last) {
    log.textContent = (last.source ? `[${last.source}] ` : "") + last.text;
    log.style.color = LOG_COLORS[last.level] ?? LOG_COLORS.info;
  }
}

/** Ctrl+Alt+Shift+R: inline rename of the active workspace's row. */
export function renameActiveWorkspace() {
  const nameEl = list.querySelector<HTMLElement>(".ws-row.active .ws-name");
  const id = nameEl?.closest<HTMLElement>(".ws-row")?.dataset.id;
  if (nameEl && id) startRename(id, nameEl);
}

function startRename(id: string, nameEl: HTMLElement) {
  editing = id;
  const input = document.createElement("input");
  input.className = "ws-rename";
  input.value = nameEl.textContent ?? "";
  nameEl.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  // a hidden sidebar (Ctrl+Shift+B, the collapsed rail) cannot take the focus: no blur would ever end this edit and
  // `editing` would freeze the workspace list for good (found in Run 26 by Ctrl+Alt+Shift+R with the sidebar hidden)
  if (document.activeElement !== input) {
    queueMicrotask(() => finish(false));
  }
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    editing = null;
    if (save) renameWorkspace(id, input.value);
    else renderSidebar();
    // back to the terminal, so a keyboard rename (Ctrl+Alt+Shift+R) doesn't leave focus nowhere
    refocusCurrent();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(false));
  input.addEventListener("click", (e) => e.stopPropagation());
}

// --- drag a row to reorder ---------------------------------------------------------------------------------

const dropLine = document.createElement("div");
dropLine.className = "ws-drop";

function startRowDrag(e: PointerEvent, id: string, row: HTMLElement) {
  if (e.button !== 0 || (e.target as HTMLElement).closest("input, .ws-port, .tree, .tree-arrow")) return;
  const startY = e.clientY;
  let moved = false;
  let target = -1; // insert before this row index (rows.length = at the end)
  const move = (ev: PointerEvent) => {
    if (!moved && Math.abs(ev.clientY - startY) < 5) return; // a click, not a drag (yet)
    if (!moved) {
      moved = true;
      dragging = true;
      row.classList.add("drag-source");
      document.body.classList.add("dragging");
      list.appendChild(dropLine);
    }
    const rows = [...list.querySelectorAll<HTMLElement>(".ws-row")];
    target = rows.findIndex((r) => {
      const b = r.getBoundingClientRect();
      return ev.clientY < b.top + b.height / 2;
    });
    if (target < 0) target = rows.length;
    const lr = list.getBoundingClientRect();
    const y = target < rows.length ? rows[target].getBoundingClientRect().top - 3 : rows[rows.length - 1].getBoundingClientRect().bottom - 1;
    dropLine.style.top = `${y - lr.top + list.scrollTop}px`;
  };
  // a drag that ends without a pointerup (Alt+Tab, the pointer lost to a native web page) must not freeze the list
  const end = (commit: boolean) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    window.removeEventListener("blur", cancel);
    if (!moved) return;
    if (!commit) {
      dragging = false;
      dropLine.remove();
      row.classList.remove("drag-source");
      document.body.classList.remove("dragging");
      return renderSidebar();
    }
    suppressClick = true; // the click that ends a drag doesn't select
    setTimeout(() => { suppressClick = false; });
    dragging = false;
    dropLine.remove();
    row.classList.remove("drag-source");
    document.body.classList.remove("dragging");
    const from = workspaces.findIndex((w) => w.id === id);
    moveWorkspaceTo(id, target > from ? target - 1 : target);
    renderSidebar();
  };
  const up = () => end(true);
  const cancel = () => end(false);
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", cancel);
  window.addEventListener("blur", cancel);
}

// --- right-click menu ----------------------------------------------------------------------------------------

const menu = document.createElement("div");
menu.className = "ctx-menu";
menu.hidden = true;
document.body.appendChild(menu);

function menuItem(label: string, run: () => void, swatch?: string | null): HTMLElement {
  const el = document.createElement("div");
  el.className = "ctx-item";
  if (swatch !== undefined) {
    const s = document.createElement("span");
    s.className = "ctx-swatch";
    if (swatch) s.style.background = swatch;
    el.append(s);
  }
  el.append(label);
  el.addEventListener("click", (e) => {
    e.stopPropagation();
    closeMenu();
    run();
  });
  return el;
}

function openMenu(id: string, x: number, y: number) {
  const ws = workspaces.find((w) => w.id === id);
  if (!ws) return;
  const colors = document.createElement("div");
  colors.className = "ctx-menu ctx-submenu";
  colors.append(
    ...Object.entries(WS_COLORS).map(([name, hex]) => menuItem(name + (ws.color === name ? "  ✓" : ""), () => setWorkspaceColor(id, name), hex)),
    menuItem("None" + (!ws.color ? "  ✓" : ""), () => setWorkspaceColor(id, null), null),
  );
  const colorRow = document.createElement("div");
  colorRow.className = "ctx-item ctx-sub";
  colorRow.append("Color", colors);
  const sep = document.createElement("div");
  sep.className = "ctx-sep";
  menu.replaceChildren(
    menuItem("Rename", () => {
      const nameEl = list.querySelector<HTMLElement>(`.ws-row[data-id="${id}"] .ws-name`);
      if (nameEl) startRename(id, nameEl);
    }),
    colorRow,
    menuItem("Move up", () => moveWorkspace(id, "up")),
    menuItem("Move down", () => moveWorkspace(id, "down")),
    sep,
    menuItem("Close workspace", () => closeWorkspace(id)),
  );
  menu.hidden = false;
  // keep it (and the color submenu) inside the window
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, innerWidth - r.width - 4)}px`;
  menu.style.top = `${Math.min(y, innerHeight - r.height - 4)}px`;
  colors.classList.toggle("up", y + 17 * 26 > innerHeight);
  setOverlay("menu", true); // the color submenu can reach over a browser pane
}

function closeMenu() {
  if (menu.hidden) return;
  menu.hidden = true;
  setOverlay("menu", false);
}

document.addEventListener("mousedown", (e) => { if (!menu.hidden && !menu.contains(e.target as Node)) closeMenu(); }, true);
document.addEventListener("keydown", (e) => {
  if (!menu.hidden && e.key === "Escape") {
    e.stopPropagation();
    closeMenu();
    refocusCurrent();
  }
}, true);
