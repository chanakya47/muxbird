// Tab bar of a pane: shown on every pane (tabs.alwaysShow), else when it has 2+ surfaces.
import { tabLabel, type Pane, type Surface } from "./panes";
import { setOverlay } from "./browser";
import {
  closeSurface, locatePane, locateSurface, moveSurfaceTo, moveSurfaceToWorkspace, splitWithSurface, newTab, renameSurface, selectTab, refocusCurrent, type Workspace,
} from "./workspaces";
import { openPlusMenu } from "./plusmenu";
import { edgeFor, previewRect, splitFor, zoneOf, type Rect } from "./dropzone";
import { AGENT_INFO } from "./agents";

let editing: string | null = null; // surface being renamed inline (don't redraw its bar meanwhile)
let pressing = false; // a tab is pressed or dragged: rebuilding the bar would drop its pointer capture and cancel the drag

export function renderTabBar(ws: Workspace, pane: Pane) {
  const bar = pane.el.querySelector<HTMLElement>(".tabbar");
  if (!bar || pressing || (editing && pane.surfaces.some((s) => s.id === editing))) return;
  // Rebuild only when something shown changed: replacing a tab mid-click would drop its pointer capture
  // (e.g. pressing a tab in an inactive pane activates the pane first, which re-syncs its bar).
  const sig = JSON.stringify(pane.surfaces.map((s) => [s.id, tabLabel(s), s.id === pane.activeSurfaceId, s.unread > 0, s.kind === "browser" && s.loading, s.agent?.kind, s.agent?.state]));
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;
  const plus = document.createElement("div");
  plus.className = "tab-new";
  plus.textContent = "+";
  plus.title = "New tab, split, layout…";
  plus.addEventListener("click", (e) => {
    e.stopPropagation();
    openPlusMenu(plus, ws, pane);
  });
  // middle-click on the empty part of the bar = a new terminal
  bar.onauxclick = (e) => { if (e.button === 1 && e.target === bar) newTab(ws, pane); };
  bar.onmousedown = (e) => { if (e.button === 1 && e.target === bar) e.preventDefault(); };
  bar.replaceChildren(...pane.surfaces.map((s) => makeTab(ws, pane, s)), plus);
}

function makeTab(ws: Workspace, pane: Pane, s: Surface): HTMLElement {
  const tab = document.createElement("div");
  tab.className = "tab" + (s.id === pane.activeSurfaceId ? " active" : "");
  tab.dataset.surfaceId = s.id;
  tab.innerHTML = `<span class="tab-spin"></span><span class="tab-dot"></span><span class="tab-agent"></span><span class="tab-label"></span><span class="tab-close" title="Close tab">×</span>`;
  const mark = tab.querySelector<HTMLElement>(".tab-agent")!;
  mark.hidden = !s.agent;
  if (s.agent) {
    mark.className = `tab-agent state-${s.agent.state}`;
    mark.textContent = AGENT_INFO[s.agent.kind].letter;
    mark.title = `${AGENT_INFO[s.agent.kind].name}: ${s.agent.state}`;
  }
  tab.querySelector<HTMLElement>(".tab-spin")!.hidden = !(s.kind === "browser" && s.loading);
  tab.querySelector<HTMLElement>(".tab-dot")!.hidden = s.unread === 0;
  const label = tabLabel(s);
  tab.querySelector(".tab-label")!.textContent = label;
  tab.title = label;
  tab.querySelector(".tab-close")!.addEventListener("click", (e) => {
    e.stopPropagation();
    closeSurface(s.id);
  });
  tab.addEventListener("auxclick", (e) => {
    if (e.button === 1) closeSurface(s.id); // middle-click closes
  });
  tab.addEventListener("mousedown", (e) => {
    if (e.button === 1) e.preventDefault(); // no autoscroll cursor
  });
  tab.addEventListener("dblclick", () => startTabRename(s.id));
  tab.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".tab-close")) return;
    dragOrClick(e, tab, ws, pane, s);
  });
  return tab;
}

// --- drag & drop (pointer events; HTML5 DnD would need Tauri's file-drop handling turned off) ---

function dragOrClick(down: PointerEvent, tab: HTMLElement, ws: Workspace, pane: Pane, s: Surface) {
  tab.setPointerCapture(down.pointerId);
  pressing = true;
  let ghost: HTMLElement | null = null;
  let preview: HTMLElement | null = null;
  let drop: Drop | null = null;
  const move = (e: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return;
      ghost = document.createElement("div");
      ghost.className = "tab-ghost";
      ghost.textContent = tabLabel(s);
      preview = document.createElement("div");
      preview.className = "drop-preview";
      preview.hidden = true;
      document.body.append(ghost, preview);
      document.body.classList.add("tab-dragging");
      setOverlay("tab-drag", true); // native browser views draw over HTML: hidden while dragging
      document.addEventListener("keydown", esc, true);
    }
    ghost.style.left = `${e.clientX + 8}px`;
    ghost.style.top = `${e.clientY + 8}px`;
    drop = dropAt(e.clientX, e.clientY, s, pane);
    showPreview(preview!, drop);
  };
  const up = (e: PointerEvent) => {
    detach();
    if (!ghost) return selectTab(ws, pane, s.id); // it was a click
    const d = drop ?? dropAt(e.clientX, e.clientY, s, pane);
    finish();
    if (d) d.run();
    else renderTabBar(ws, pane); // dropped nowhere: catch up with what changed during the drag
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    cancel();
  };
  const detach = () => {
    pressing = false; // before the click's selectTab / the drop's move re-renders the bar
    tab.removeEventListener("pointermove", move);
    tab.removeEventListener("pointerup", up);
    tab.removeEventListener("lostpointercapture", cancel);
    document.removeEventListener("keydown", esc, true);
  };
  const finish = () => {
    ghost?.remove();
    preview?.remove();
    ghost = preview = null;
    drop = null;
    document.body.classList.remove("tab-dragging");
    setOverlay("tab-drag", false);
  };
  const cancel = () => { detach(); finish(); renderTabBar(ws, pane); };
  tab.addEventListener("pointermove", move);
  tab.addEventListener("pointerup", up);
  tab.addEventListener("lostpointercapture", cancel);
}

type Drop = { rect: Rect; label: string; run: () => void };

/** What dropping the dragged tab here would do, or null (nothing / outside): a tab bar = at that position; the outer
 *  edge of the workspace = a split at the root; a pane's edge zones = a split of it, its centre = a tab in it; a
 *  workspace in the sidebar = moved there. */
function dropAt(x: number, y: number, s: Surface, from: Pane): Drop | null {
  const under = document.elementFromPoint(x, y) as HTMLElement | null;
  if (!under) return null;
  const side = under.closest<HTMLElement>("[data-id].ws-row, [data-id].rail-ws");
  if (side?.dataset.id) {
    const id = side.dataset.id;
    const r = side.getBoundingClientRect();
    return { rect: r, label: "move to workspace", run: () => { moveSurfaceToWorkspace(s.id, id); } };
  }
  const area = document.querySelector<HTMLElement>(".ws-container.active")?.getBoundingClientRect();
  if (!area || x < area.left || x > area.right || y < area.top || y > area.bottom) return null;
  const edge = edgeFor(area, x, y, !!under.closest(".tabbar"));
  if (edge) {
    const { dir, first } = splitFor(edge);
    return { rect: previewRect(edge, area, true), label: "snap to the window edge", run: () => { splitWithSurface(s.id, null, dir, first); } };
  }
  const paneEl = under.closest<HTMLElement>(".pane");
  const target = paneEl?.dataset.paneId ? locatePane(paneEl.dataset.paneId)?.pane : undefined;
  if (!paneEl || !target) return null;
  const rect = paneEl.getBoundingClientRect();
  const bar = under.closest<HTMLElement>(".tabbar");
  if (bar) {
    if (target === from && target.surfaces.length === 1) return null;
    return { rect, label: "tab", run: () => moveSurfaceTo(s.id, target, dropIndex(bar, s.id, x)) };
  }
  const zone = zoneOf(rect, x, y);
  if (target === from && from.surfaces.length === 1) return null; // its only tab onto its own pane: nothing
  if (zone === "center") return { rect, label: "tab", run: () => moveSurfaceTo(s.id, target, target.surfaces.length) };
  const { dir, first } = splitFor(zone);
  return { rect: previewRect(zone, rect), label: "split", run: () => { splitWithSurface(s.id, target.id, dir, first); } };
}

function showPreview(el: HTMLElement, d: Drop | null) {
  el.hidden = !d;
  if (!d) return;
  Object.assign(el.style, { left: `${d.rect.left}px`, top: `${d.rect.top}px`, width: `${d.rect.width}px`, height: `${d.rect.height}px` });
  el.dataset.kind = d.label;
}

/** Position in the final tab list: before the first other tab whose middle is right of the pointer. */
function dropIndex(bar: HTMLElement, draggedId: string, x: number): number {
  const others = [...bar.querySelectorAll<HTMLElement>(".tab")].filter((t) => t.dataset.surfaceId !== draggedId);
  const i = others.findIndex((t) => {
    const r = t.getBoundingClientRect();
    return x < r.left + r.width / 2;
  });
  return i < 0 ? others.length : i;
}

// --- rename (Ctrl+Shift+R / double-click) --------------------------------------------------

/** Inline edit in the tab bar; with a single tab (no bar), a small input at the top of the pane. */
export function startTabRename(surfaceId: string) {
  const loc = locateSurface(surfaceId);
  if (!loc) return;
  const { pane, surface } = loc;
  const input = document.createElement("input");
  input.className = "tab-rename";
  input.value = surface.name ?? "";
  input.placeholder = tabLabel({ ...surface, name: null });
  const labelEl = pane.surfaces.length > 1
    ? pane.el.querySelector<HTMLElement>(`.tab[data-surface-id="${surfaceId}"] .tab-label`)
    : null;
  if (labelEl) {
    labelEl.replaceWith(input);
  } else {
    input.classList.add("overlay");
    pane.el.append(input);
    setOverlay("rename", true); // the box sits over the pane, maybe over a browser webview
  }
  editing = surfaceId;
  input.focus();
  input.select();
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    editing = null;
    if (!labelEl) {
      input.remove();
      setOverlay("rename", false);
    }
    if (save) renameSurface(surfaceId, input.value); // empty = clear the name
    else renderTabBar(loc.ws, pane);
    refocusCurrent();
  };
  input.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(false));
  input.addEventListener("pointerdown", (e) => e.stopPropagation()); // don't start a tab drag
  input.addEventListener("click", (e) => e.stopPropagation());
}
