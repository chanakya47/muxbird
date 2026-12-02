// Tab bar of a pane: shown when it has 2+ surfaces (and, as a drop target, on every pane while a tab is dragged).
import { tabLabel, type Pane, type Surface } from "./panes";
import { setOverlay } from "./browser";
import {
  closeSurface, locatePane, locateSurface, moveSurfaceTo, newTab, renameSurface, selectTab, refocusCurrent, type Workspace,
} from "./workspaces";
import { loadShells } from "./shells";
import { AGENT_INFO } from "./agents";

let editing: string | null = null; // surface being renamed inline (don't redraw its bar meanwhile)

export function renderTabBar(ws: Workspace, pane: Pane) {
  const bar = pane.el.querySelector<HTMLElement>(".tabbar");
  if (!bar || (editing && pane.surfaces.some((s) => s.id === editing))) return;
  // Rebuild only when something shown changed: replacing a tab mid-click would drop its pointer capture
  // (e.g. pressing a tab in an inactive pane activates the pane first, which re-syncs its bar).
  const sig = JSON.stringify(pane.surfaces.map((s) => [s.id, tabLabel(s), s.id === pane.activeSurfaceId, s.unread > 0, s.kind === "browser" && s.loading, s.agent?.kind, s.agent?.state]));
  if (bar.dataset.sig === sig) return;
  bar.dataset.sig = sig;
  const plus = document.createElement("div");
  plus.className = "tab-new";
  plus.textContent = "+";
  plus.title = "New tab: choose a shell";
  plus.addEventListener("click", (e) => {
    e.stopPropagation();
    openShellMenu(plus, ws, pane);
  });
  bar.replaceChildren(...pane.surfaces.map((s) => makeTab(ws, pane, s)), plus);
}

// --- the "+" menu: a new tab with a chosen shell ---

const menu = document.createElement("div");
menu.className = "shell-menu";
menu.hidden = true;
document.body.appendChild(menu);

function closeShellMenu() {
  if (menu.hidden) return;
  menu.hidden = true;
  setOverlay("shellmenu", false);
}

async function openShellMenu(anchor: HTMLElement, ws: Workspace, pane: Pane) {
  const list = await loadShells();
  menu.replaceChildren(...list.map((sh) => {
    const item = document.createElement("div");
    item.className = "shell-menu-item";
    item.textContent = sh.name;
    item.addEventListener("click", () => {
      closeShellMenu();
      newTab(ws, pane, { shell: sh.id });
    });
    return item;
  }));
  const r = anchor.getBoundingClientRect();
  menu.style.left = `${Math.min(r.left, innerWidth - 220)}px`;
  menu.style.top = `${r.bottom + 2}px`;
  menu.hidden = false;
  setOverlay("shellmenu", true); // the native browser webviews would cover the menu
}

document.addEventListener("mousedown", (e) => {
  if (!menu.hidden && !menu.contains(e.target as Node)) closeShellMenu();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !menu.hidden) closeShellMenu();
});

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
  let ghost: HTMLElement | null = null;
  let target: HTMLElement | null = null;
  const setTarget = (bar: HTMLElement | null) => {
    if (bar === target) return;
    target?.classList.remove("drop");
    target = bar;
    target?.classList.add("drop");
  };
  const move = (e: PointerEvent) => {
    if (!ghost) {
      if (Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) < 5) return;
      ghost = document.createElement("div");
      ghost.className = "tab-ghost";
      ghost.textContent = tabLabel(s);
      document.body.append(ghost);
      document.body.classList.add("tab-dragging"); // every pane shows its bar as a drop target
      setOverlay("tab-drag", true); // bars may sit over browser webviews
    }
    ghost.style.left = `${e.clientX + 8}px`;
    ghost.style.top = `${e.clientY + 8}px`;
    const under = document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null;
    setTarget(under?.closest<HTMLElement>(".ws-container.active .tabbar") ?? null);
  };
  const up = (e: PointerEvent) => {
    tab.removeEventListener("pointermove", move);
    tab.removeEventListener("pointerup", up);
    tab.removeEventListener("lostpointercapture", cancel);
    if (!ghost) return selectTab(ws, pane, s.id); // it was a click
    const bar = target;
    finish();
    if (!bar) return;
    const targetPane = locatePane(bar.closest<HTMLElement>(".pane")!.dataset.paneId!)?.pane;
    if (targetPane) moveSurfaceTo(s.id, targetPane, dropIndex(bar, s.id, e.clientX));
  };
  const finish = () => {
    ghost?.remove();
    ghost = null;
    setTarget(null);
    document.body.classList.remove("tab-dragging");
    setOverlay("tab-drag", false);
  };
  const cancel = () => {
    tab.removeEventListener("pointermove", move);
    tab.removeEventListener("pointerup", up);
    tab.removeEventListener("lostpointercapture", cancel);
    finish();
  };
  tab.addEventListener("pointermove", move);
  tab.addEventListener("pointerup", up);
  tab.addEventListener("lostpointercapture", cancel);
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
