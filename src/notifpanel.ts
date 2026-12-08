// Notification history + the panel that lists it (Ctrl+Shift+I).
import { tabLabel, type Notif } from "./panes";
import { focusSurface, locateSurface, markAllRead, workspaces, refocusCurrent } from "./workspaces";
import { setOverlay } from "./browser";
import { doAction, emptyState } from "./empty";

export type HistoryItem = Notif & { id: string; read: boolean };

const history: HistoryItem[] = []; // newest first, max 200
let open = false;
let panel: HTMLElement;
let list: HTMLElement;

export const panelOpen = () => open;
export const notificationHistory = () => history;

export function recordNotification(n: Notif) {
  history.unshift({ ...n, id: crypto.randomUUID(), read: false });
  if (history.length > 200) history.length = 200;
  if (open) renderList();
}

/** That surface's unread was cleared. */
export function markSurfaceRead(surfaceId: string) {
  for (const h of history) if (h.surfaceId === surfaceId) h.read = true;
  if (open) renderList();
}

export function markAllHistoryRead() {
  for (const h of history) h.read = true;
  if (open) renderList();
}

/** "Clear all": empties the history and clears unread everywhere. */
export function clearNotifications() {
  history.length = 0;
  markAllRead();
  if (open) renderList();
}

export function initPanel(main: HTMLElement) {
  panel = document.createElement("div");
  panel.className = "notif-panel";
  panel.tabIndex = -1; // focusable, so Esc reaches it instead of a terminal
  panel.hidden = true;
  panel.innerHTML = `
    <div class="np-header">
      <span class="np-title">Notifications</span>
      <button class="np-btn" data-act="read">Mark all read</button>
      <button class="np-btn" data-act="clear">Clear all</button>
      <button class="np-close" data-act="close" title="Close (Esc)">×</button>
    </div>
    <div class="np-list"></div>`;
  list = panel.querySelector(".np-list")!;
  panel.addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "read") markAllRead();
    else if (act === "clear") clearNotifications();
    else if (act === "close") closePanel();
  });
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closePanel();
    }
  });
  // clicking outside closes it
  document.addEventListener("mousedown", (e) => {
    if (open && !panel.contains(e.target as globalThis.Node)) closePanel();
  }, true);
  main.append(panel);
}

export function togglePanel() {
  if (open) closePanel();
  else {
    open = true;
    setOverlay("panel", true); // native browser webviews would draw over the panel
    panel.hidden = false;
    renderList();
    panel.focus();
  }
}

export function closePanel() {
  if (!open) return;
  open = false;
  panel.hidden = true;
  setOverlay("panel", false);
  refocusCurrent();
}

function ago(time: number): string {
  const s = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (s < 60) return s < 5 ? "just now" : `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h}h ago` : `${Math.round(h / 24)}d ago`;
}

function renderList() {
  if (history.length === 0) {
    list.replaceChildren(emptyState("bell", "No notifications. Agents tell you here when they need you.", "Open settings", doAction("openSettings", closePanel)));
    return;
  }
  list.replaceChildren(
    ...history.map((h) => {
      const loc = locateSurface(h.surfaceId);
      const wsName = loc?.ws.name ?? workspaces.find((w) => w.id === h.workspaceId)?.name ?? "(closed)";
      const item = document.createElement("div");
      item.className = "np-item" + (h.read ? "" : " unread");
      item.innerHTML =
        `<div class="np-where"><span class="np-dot"></span><span class="np-ctx"></span><span class="np-time"></span></div>` +
        `<div class="np-ititle"></div><div class="np-body"></div>`;
      item.querySelector(".np-ctx")!.textContent = `${wsName} · ${loc ? tabLabel(loc.surface) : "closed tab"}`;
      item.querySelector(".np-time")!.textContent = ago(h.time);
      const t = item.querySelector<HTMLElement>(".np-ititle")!;
      t.textContent = h.title;
      t.hidden = !h.title;
      item.querySelector(".np-body")!.textContent = h.body;
      item.addEventListener("click", () => {
        closePanel();
        focusSurface(h.surfaceId);
      });
      return item;
    }),
  );
}
