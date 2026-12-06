// The sidebar's three states: full, a slim rail (workspace squares), or hidden. Ctrl+Shift+B and the toggle button
// switch full ⇄ the collapsed state chosen in the config (sidebar.collapsed: "rail" | "hidden").
import { cfg } from "./configmodel";
import { scheduleSync } from "./browser";

export type SidebarMode = "full" | "rail" | "hidden";
export const SIDEBAR_MIN = 180;
export const SIDEBAR_MAX = 420;
export const RAIL_WIDTH = 40;

let mode: SidebarMode = "full";
export const sidebarMode = () => mode;
export const clampWidth = (w: number) => Math.round(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, w)));

export function setSidebar(m: SidebarMode) {
  mode = m;
  document.body.classList.toggle("sidebar-rail", m === "rail");
  document.body.classList.toggle("sidebar-hidden", m === "hidden");
  scheduleSync(); // browser webviews follow the layout; terminals refit once, after the width animation (their debounce)
  document.dispatchEvent(new Event("muxbird-tree")); // saved with the session
}

export const toggleSidebar = () => setSidebar(mode === "full" ? (cfg().sidebar.collapsed === "hidden" ? "hidden" : "rail") : "full");
