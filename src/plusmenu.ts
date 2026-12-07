// The "+" menu of a tab bar (like a browser's new-tab button): terminal, shell, browser, agent, split, layout, template.
// Sub-lists replace the content in place; ↑/↓/Enter/Esc, → opens a sub-list, ← / Backspace goes back.
import { createOverlay, button, h } from "./overlay";
import { cfg } from "./configmodel";
import { loadShells } from "./shells";
import { focusAddressBar } from "./browser";
import { installedChats, openInNewTab } from "./chattree";
import { LAYOUTS } from "./layoutspec";
import { applyLayout } from "./layouts";
import { newFromTemplate } from "./templateui";
import { newTab, splitAt, type Workspace } from "./workspaces";
import type { Pane } from "./panes";
import { logError } from "./log";
import { openDispatch } from "./dispatchsimple";

const menu = createOverlay("plusmenu", "plus-menu");
const fail = (what: string) => (e: unknown) => logError(what, e, "warn");

type Item = { label: string; run: () => void; sub?: boolean } | "-";

function show(items: Item[], back?: () => void) {
  const rows = items.map((it) => it === "-" ? h("div", "ov-sep") : button(it.sub ? `${it.label}  ▸` : it.label, it.run, "ov-item"));
  if (back) rows.unshift(button("‹ Back", back, "ov-item ov-back"));
  menu.el.replaceChildren(...rows);
  menu.el.querySelector<HTMLElement>("button")?.focus();
}

export async function openPlusMenu(anchor: HTMLElement, ws: Workspace, pane: Pane) {
  const done = (run: () => unknown) => () => { menu.close(false); Promise.resolve(run()).catch(fail("new tab menu")); };
  const main = (): void => show([
    { label: "New terminal", run: done(() => newTab(ws, pane)) },
    { label: "Shell", sub: true, run: async () => {
      const shells = await loadShells();
      show(shells.map((sh) => ({ label: sh.name, run: done(() => newTab(ws, pane, { shell: sh.id })) })), main);
    } },
    { label: "New browser tab", run: done(async () => { const s = await newTab(ws, pane, { kind: "browser", url: "about:blank" }); if (s.kind === "browser") focusAddressBar(s); }) },
    { label: "New agent", sub: true, run: async () => {
      const list = await installedChats();
      show(list.map(([label, cmd]) => ({ label, run: done(() => openInNewTab(ws, cmd, undefined, undefined, pane)) })), main);
    } },
    { label: "Dispatch…", run: done(() => openDispatch()) },
    "-",
    { label: "Split right", run: done(() => splitAt(ws, pane.id, "row")) },
    { label: "Split down", run: done(() => splitAt(ws, pane.id, "col")) },
    { label: "Layout", sub: true, run: () => show(LAYOUTS.map((l) => ({ label: l.title, run: done(() => applyLayout(l.id, ws)) })), main) },
    { label: "From template", sub: true, run: () => {
      const t = cfg().templates;
      show(t.length ? t.map((x) => ({ label: x.name, run: done(() => newFromTemplate(x.name)) })) : [{ label: "No templates yet", run: () => {} }], main);
    } },
  ]);
  const r = anchor.getBoundingClientRect();
  Object.assign(menu.el.style, { left: `${Math.max(4, Math.min(r.left, innerWidth - 250))}px`, top: `${r.bottom + 2}px`, transform: "none", width: "240px" });
  main();
  menu.open();
  menu.el.querySelector<HTMLElement>("button")?.focus();
}

document.addEventListener("keydown", (e) => {
  if (!menu.isOpen()) return;
  const buttons = [...menu.el.querySelectorAll<HTMLButtonElement>("button")];
  const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (e.key === "ArrowDown") buttons[(i + 1) % buttons.length]?.focus();
  else if (e.key === "ArrowUp") buttons[(i - 1 + buttons.length) % buttons.length]?.focus();
  else if (e.key === "ArrowRight" && buttons[i]?.textContent?.endsWith("▸")) buttons[i].click();
  else if ((e.key === "ArrowLeft" || e.key === "Backspace") && menu.el.querySelector(".ov-back")) (menu.el.querySelector(".ov-back") as HTMLElement).click();
  else return;
  e.preventDefault();
  e.stopPropagation();
}, true);

/** Is the menu open (browser webviews are hidden while it is). */
export const plusMenuOpen = () => menu.isOpen();
