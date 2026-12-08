// The title bar (1.11.0): menus on the left, the window title in the middle, window buttons on the right.
// Every menu item runs an action that already exists (actions.ts) or a function behind one; nothing new is built here.
// The menus use the same overlay as the "+" menu, so browser webviews hide behind them and focus returns to the pane.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import { createOverlay, h } from "./overlay";
import { currentBrowser, keyLabel, runAction } from "./actions";
import { THEME_IDS, THEMES } from "./apptheme";
import { cfg } from "./configmodel";
import { updateConfig } from "./config";
import { installedChats, openInNewTab } from "./chattree";
import { LAYOUTS } from "./layoutspec";
import { activePane, activeWorkspace, closePane, currentSurface } from "./workspaces";
import { copySelection, paste } from "./terminal";
import { checkClaudeHooks } from "./hooksnotice";
import { logError } from "./log";
import { icon } from "./icons";

const ISSUES_URL = "https://github.com/Chanakya47/muxbird/issues";

type Item =
  | "-"
  | { label: string; id?: string; run?: () => unknown; sub?: () => Item[] | Promise<Item[]>; on?: () => boolean; check?: boolean };

const termSurface = () => { const ws = activeWorkspace(); const s = ws && currentSurface(ws); return s?.kind === "terminal" && s.handle ? s : null; };
const inTerm = () => !!termSurface();
const inBrowser = () => !!currentBrowser();
const act = (label: string, id: string, on?: () => boolean): Item => ({ label, id, run: () => runAction(id), on });

// Edit: Copy / Paste / Select all have no action of their own; they call the same functions the terminal's keys use.
const MENUS: [string, () => Item[]][] = [
  ["File", () => [
    act("New workspace", "newWorkspace"), act("Open folder…", "openFolder"), "-",
    act("New tab", "newSurface"), act("Close tab", "closeSurface"), act("Close workspace", "closeWorkspace"), "-",
    act("Open settings file", "openSettingsFile"), "-", act("Quit", "quit"),
  ]],
  ["Edit", () => [
    { label: "Copy", on: inTerm, run: () => { const s = termSurface(); if (s?.handle) return copySelection(s.handle.term); } },
    { label: "Paste", on: inTerm, run: () => { const s = termSurface(); if (s?.handle) return paste(s.handle.term); } },
    { label: "Select all", on: inTerm, run: () => termSurface()?.handle?.term.selectAll() },
    "-", act("Find", "find", inTerm), act("Clear terminal", "clearScreen", inTerm),
  ]],
  ["View", () => [
    act("Command palette", "commandPalette"), act("Toggle sidebar", "toggleSidebar"), "-",
    { label: "Zoom in", id: "fontBigger", run: () => runAction(inBrowser() ? "zoomIn" : "fontBigger") },
    { label: "Zoom out", id: "fontSmaller", run: () => runAction(inBrowser() ? "zoomOut" : "fontSmaller") },
    { label: "Reset zoom", id: "fontReset", run: () => runAction(inBrowser() ? "zoomReset" : "fontReset") },
    "-",
    { label: "Theme", sub: () => THEME_IDS.map((id): Item => ({ label: THEMES[id].name, check: cfg().app.theme === id, run: () => updateConfig([[["app", "theme"], id]]) })) },
    "-", act("Usage dashboard", "usageDashboard"), act("Activity log", "activityLog"), act("Chat tree", "expandChats"), act("Keyboard shortcuts", "shortcutSheet"),
  ]],
  ["Panes", () => [
    act("Split right", "splitRight"), act("Split down", "splitDown"),
    { label: "Close pane", run: () => { const ws = activeWorkspace(); const p = ws && activePane(ws); if (ws && p) closePane(ws, p.id); } },
    "-",
    // no "next / previous pane" action exists: the four directional ones are offered instead
    { label: "Focus pane", sub: () => (["Left", "Right", "Up", "Down"] as const).map((d) => act(d, `focusPane${d}`)) },
    { label: "Layouts", sub: () => LAYOUTS.map((l) => act(l.title, `layout.${l.id}`)) },
    act("Maximise pane", "zoomPane"),
  ]],
  ["Agents", () => [
    {
      label: "Start agent",
      sub: async () => {
        const list = await installedChats();
        const ws = activeWorkspace();
        const pane = ws && activePane(ws);
        return list.length && ws ? list.map(([label, cmd]): Item => ({ label, run: () => openInNewTab(ws, cmd, undefined, undefined, pane ?? undefined) })) : [{ label: "No agents found", on: () => false }];
      },
    },
    act("Dispatch", "dispatch"), act("Queues / Scheduler", "chatQueue"), "-",
    act("Stop all agents", "stopAllAgents"),
    { label: "Hooks setup", run: () => checkClaudeHooks() }, // read-only check; offers the Fix button only when needed
  ]],
  ["Browser", () => [
    act("New browser tab", "newBrowserTab"), "-",
    act("Back", "browserBack", inBrowser), act("Forward", "browserForward", inBrowser), act("Reload", "reloadPage", inBrowser),
  ]],
  ["Help", () => [
    act("Keyboard shortcuts", "shortcutSheet"), act("Check for updates", "checkUpdates"), act("Open log folder", "openLogFolder"),
    { label: "Report a bug", run: () => openUrl(ISSUES_URL) }, "-", act("About Muxbird", "about"),
  ]],
];

let bar: HTMLElement;
let titleEl: HTMLElement;
let buttons: HTMLButtonElement[] = [];
let current = -1; // the open menu
let closedAt = 0; // a click on the button of a menu that a mousedown just closed must not reopen it

const menu = createOverlay("menubar", "menubar-menu", () => {
  buttons.forEach((b) => { b.classList.remove("open"); b.setAttribute("aria-expanded", "false"); });
  current = -1;
  closedAt = performance.now();
});

function row(it: Item, after: () => void): HTMLElement {
  if (it === "-") return h("div", "ov-sep");
  const b = h("button", "ov-item mb-item");
  b.type = "button";
  b.setAttribute("role", "menuitem");
  const label = h("span", "mb-label", (it.check ? "✓ " : "") + it.label);
  const keys = it.id ? keyLabel(it.id) : "";
  b.append(label, h("span", "mb-keys", it.sub ? "▸" : keys));
  if (it.on && !it.on()) { b.disabled = true; return b; }
  b.addEventListener("click", async () => {
    if (it.sub) {
      let items: Item[];
      try { items = await it.sub(); } catch (e) { logError("menu", e, "warn"); return; }
      show(items, after, true);
      return;
    }
    menu.close(); // focus goes back to the pane first, then the action runs
    Promise.resolve().then(() => it.run?.()).catch((e) => logError(`menu ${it.label}`, e, "warn"));
  });
  return b;
}

function show(items: Item[], after: () => void, isSub = false) {
  const rows = items.map((it) => row(it, after));
  if (isSub) rows.unshift(backRow(after));
  menu.el.replaceChildren(...rows);
  menu.el.classList.toggle("is-sub", isSub);
  menu.el.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
}
const backRow = (after: () => void) => { const b = h("button", "ov-item ov-back", "‹ Back"); b.type = "button"; b.addEventListener("click", after); return b; };

function openMenu(i: number) {
  if (i < 0 || i >= MENUS.length) return;
  const btn = buttons[i];
  const wasOpen = menu.isOpen();
  current = i;
  buttons.forEach((b, j) => { b.classList.toggle("open", j === i); b.setAttribute("aria-expanded", String(j === i)); });
  const draw = () => show(MENUS[i][1](), draw);
  const r = btn.getBoundingClientRect();
  Object.assign(menu.el.style, { left: `${Math.max(4, Math.min(r.left, innerWidth - 310))}px`, top: `${r.bottom + 2}px`, transform: "none", width: "300px" });
  menu.el.setAttribute("aria-label", MENUS[i][0]);
  if (!wasOpen) menu.open();
  draw();
}

/** Called by main.ts when the window title changes. */
export function setTitleText(text: string) { if (titleEl) titleEl.textContent = text; }

const ICONS = { min: icon("minus", 14), max: icon("square", 12), restore: icon("copy", 12), close: icon("x", 14) };

export function initTitleBar() {
  bar = document.getElementById("titlebar")!;
  const win = getCurrentWindow();
  const left = h("div", "tb-menus");
  left.setAttribute("role", "menubar");
  buttons = MENUS.map(([name], i) => {
    const b = h("button", "tb-menu", name);
    b.type = "button";
    b.tabIndex = -1; // reached with Alt, not with Tab
    b.setAttribute("aria-haspopup", "menu");
    b.setAttribute("aria-expanded", "false");
    b.addEventListener("click", () => { if (current === i) menu.close(); else if (performance.now() - closedAt > 300) openMenu(i); });
    b.addEventListener("mouseenter", () => { if (menu.isOpen() && current !== i) openMenu(i); });
    return b;
  });
  left.append(...buttons);
  titleEl = h("div", "tb-title", document.title);
  titleEl.setAttribute("data-tauri-drag-region", "");
  const right = h("div", "tb-window");
  const wbtn = (cls: string, label: string, html: string, run: () => Promise<unknown>) => {
    const b = h("button", `tb-btn ${cls}`);
    b.type = "button";
    b.tabIndex = -1;
    b.setAttribute("aria-label", label);
    b.title = label;
    b.innerHTML = html; // our own constant SVG, never user text
    b.addEventListener("click", () => { run().catch((e) => logError(`window ${label}`, e, "warn")); });
    return b;
  };
  const maxBtn = wbtn("tb-max", "Maximise", ICONS.max, () => win.toggleMaximize());
  right.append(wbtn("tb-min", "Minimise", ICONS.min, () => win.minimize()), maxBtn, wbtn("tb-close", "Close", ICONS.close, () => win.close()));
  bar.setAttribute("data-tauri-drag-region", "");
  bar.append(left, titleEl, right);

  const syncMax = async () => {
    const m = await win.isMaximized().catch(() => false);
    document.body.classList.toggle("maximized", m);
    maxBtn.innerHTML = m ? ICONS.restore : ICONS.max;
    maxBtn.title = maxBtn.ariaLabel = m ? "Restore" : "Maximise";
  };
  void syncMax();
  win.onResized(() => { void syncMax(); }).catch(() => {});

  // keys inside an open menu: ↑/↓ move, ←/→ change menu (← is "back" in a sub-list), Enter/Space run, Esc closes (overlay)
  document.addEventListener("keydown", (e) => {
    if (!menu.isOpen()) return;
    const items = [...menu.el.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    const sub = menu.el.classList.contains("is-sub");
    if (e.key === "ArrowDown") items[(i + 1) % items.length]?.focus();
    else if (e.key === "ArrowUp") items[(i - 1 + items.length) % items.length]?.focus();
    else if (e.key === "Home") items[0]?.focus();
    else if (e.key === "End") items[items.length - 1]?.focus();
    else if (e.key === "ArrowRight" && !sub && items[i]?.querySelector(".mb-keys")?.textContent === "▸") items[i].click();
    else if (e.key === "ArrowRight" && !sub) openMenu((current + 1) % MENUS.length);
    else if (e.key === "ArrowLeft" && sub) (menu.el.querySelector(".ov-back") as HTMLElement | null)?.click();
    else if (e.key === "ArrowLeft") openMenu((current - 1 + MENUS.length) % MENUS.length);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);

  // Alt pressed and released on its own opens the first menu (as in VS Code); any other key or a click cancels it
  let altOnly = false;
  window.addEventListener("keydown", (e) => { altOnly = e.key === "Alt" ? !e.repeat || altOnly : false; }, true);
  window.addEventListener("keyup", (e) => {
    if (e.key !== "Alt" || !altOnly) return;
    altOnly = false;
    e.preventDefault();
    if (menu.isOpen()) menu.close(); else openMenu(0);
  }, true);
  window.addEventListener("pointerdown", () => { altOnly = false; }, true);
  window.addEventListener("blur", () => { altOnly = false; });
}
