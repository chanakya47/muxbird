// Command palette (Ctrl+Alt+Shift+P: actions, workspaces, tabs) and workspace switcher (Ctrl+Shift+P: workspaces
// by most recent use). One overlay; browser webviews hide while it's open (they draw above HTML).
import { actions, context, keyLabel, runAction } from "./actions";
import { workspaces, activeId, selectWorkspace, focusSurface, refocusCurrent, lastUsed, newTabInActivePane } from "./workspaces";
import { shellsNow } from "./shells";
import { allSurfaces, tabLabel } from "./panes";
import { ensureMainFocus, setOverlay } from "./browser";
import { fuzzyFilter } from "./fuzzy";
import { openLabel, pastChats, resume } from "./chattree";
import { logError } from "./log";

type Item = { id: string; label: string; hint: string; run(): unknown };
type Mode = "commands" | "workspaces";

const RECENT_KEY = "muxbird.palette.recent";
const recent = (): string[] => {
  try { const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x) => typeof x === "string") : []; } catch { return []; }
};
function remember(id: string) {
  // a full or blocked storage must never stop the command from running
  try { localStorage.setItem(RECENT_KEY, JSON.stringify([id, ...recent().filter((x) => x !== id)].slice(0, 5))); } catch { /* not remembered */ }
}

const root = document.createElement("div");
root.className = "palette";
root.hidden = true;
root.innerHTML = `<input class="palette-input" spellcheck="false" autocomplete="off"><div class="palette-list"></div>`;
document.body.appendChild(root);
const input = root.querySelector<HTMLInputElement>(".palette-input")!;
const list = root.querySelector<HTMLElement>(".palette-list")!;

let mode: Mode = "commands";
let items: Item[] = [];
let shown: Item[] = [];
let sel = 0;

function buildItems(): Item[] {
  const wsItems = (label: (name: string) => string) => workspaces.map((ws, i): Item => ({
    id: `ws:${ws.id}`, label: label(ws.name),
    hint: i < 8 ? keyLabel(`selectWorkspace${i + 1}`) : i === workspaces.length - 1 ? keyLabel("selectLastWorkspace") : "",
    run: () => selectWorkspace(ws.id),
  }));
  if (mode === "workspaces") {
    const order = [...workspaces].sort((a, b) => (lastUsed.get(b.id) ?? 0) - (lastUsed.get(a.id) ?? 0)).map((w) => w.id);
    return wsItems((n) => n).sort((a, b) => order.indexOf(a.id.slice(3)) - order.indexOf(b.id.slice(3)));
  }
  const ctx = context();
  const acts = actions
    .filter((a) => (a.when ?? "always") === "always" || a.when === ctx)
    .filter((a) => a.id !== "commandPalette")
    .map((a): Item => ({ id: `action:${a.id}`, label: a.title, hint: keyLabel(a.id), run: () => runAction(a.id) }));
  const tabs = workspaces.flatMap((ws) => allSurfaces(ws.root).map((s): Item => ({
    id: `tab:${s.id}`, label: `Go to tab: ${tabLabel(s)} — ${ws.name}`, hint: "", run: () => focusSurface(s.id),
  })));
  const shells = shellsNow().map((sh): Item => ({
    id: `shell:${sh.id}`, label: `New tab: ${sh.name}`, hint: "", run: () => { newTabInActivePane(sh.id); },
  }));
  const chats = workspaces.flatMap((ws) => [
    ...allSurfaces(ws.root).filter((s) => s.agent).map((s): Item => ({ id: `chat:${s.id}`, label: `Go to chat: ${openLabel(s)} — ${ws.name}`, hint: "open", run: () => focusSurface(s.id) })),
    ...pastChats(ws).map((c): Item => ({ id: `past:${ws.id}:${c.id}`, label: `Go to chat: ${c.title} — ${ws.name}`, hint: "recent", run: () => resume(ws, c) })),
  ]);
  return [...chats, ...acts, ...shells, ...wsItems((n) => `Go to: ${n}`), ...tabs];
}

function render() {
  const q = input.value;
  if (q.trim()) shown = fuzzyFilter(q, items, (i) => i.label);
  else if (mode === "commands") {
    // the last 5 used first
    const r = recent();
    const top = r.map((id) => items.find((i) => i.id === id)).filter((i): i is Item => !!i);
    shown = [...top, ...items.filter((i) => !top.includes(i))];
  } else shown = items;
  sel = Math.min(sel, Math.max(0, shown.length - 1));
  list.replaceChildren(...shown.map((it, i) => {
    const row = document.createElement("div");
    row.className = "palette-row" + (i === sel ? " selected" : "");
    row.innerHTML = `<span class="palette-label"></span><span class="palette-hint"></span>`;
    row.querySelector(".palette-label")!.textContent = it.label;
    row.querySelector(".palette-hint")!.textContent = it.hint;
    row.addEventListener("mousemove", () => { if (sel !== i) { sel = i; mark(); } });
    row.addEventListener("mousedown", (e) => { e.preventDefault(); sel = i; choose(); });
    return row;
  }));
  if (!shown.length) list.innerHTML = `<div class="palette-empty">No matches</div>`;
  mark();
}

function mark() {
  [...list.children].forEach((r, i) => r.classList.toggle("selected", i === sel));
  list.children[sel]?.scrollIntoView({ block: "nearest" });
}

function choose() {
  const it = shown[sel];
  closePalette(false);
  if (!it) return refocusCurrent();
  if (mode === "commands") remember(it.id);
  // a command that focuses nothing (a layout, a notice, a dialog) must not leave typing going nowhere
  const settle = () => { if (!paletteOpen() && needsRefocus(document.activeElement)) refocusCurrent(); };
  try {
    const r: unknown = it.run();
    if (r && typeof (r as Promise<unknown>).catch === "function") (r as Promise<unknown>).catch((e) => logError(`palette ${it.id}`, e, "warn")).finally(() => setTimeout(settle, 0));
    else setTimeout(settle, 0);
  } catch (e) { logError(`palette ${it.id}`, e, "warn"); setTimeout(settle, 0); }
  setTimeout(settle, 400); // layouts and new tabs finish after the command returns
}

/** Nothing (or only the page body) holds focus: keys would be lost. An overlay or a terminal always holds it itself. */
export const needsRefocus = (a: Element | null) => !a || a === document.body;

export const paletteOpen = () => !root.hidden;

/** The tree's "more…": the palette listing only that workspace's recent chats. */
export function openWorkspaceChats(wsId: string) {
  closePalette(false);
  openPalette("commands");
  items = items.filter((i) => i.id.startsWith(`past:${wsId}:`));
  input.placeholder = "Resume a recent chat…";
  sel = 0;
  render();
}

export function openPalette(m: Mode) {
  if (paletteOpen() && mode === m) return closePalette();
  mode = m;
  items = buildItems();
  input.value = "";
  input.placeholder = m === "commands" ? "Type a command, workspace or tab…" : "Switch to workspace…";
  // the switcher starts on the previous workspace, so Ctrl+Shift+P, Enter flips back
  sel = m === "workspaces" && items.length > 1 && items[0].id === `ws:${activeId}` ? 1 : 0;
  root.hidden = false;
  setOverlay("palette", true);
  ensureMainFocus(); // a web page may hold native focus
  render();
  input.focus();
}

export function closePalette(refocus = true) {
  if (root.hidden) return;
  root.hidden = true;
  setOverlay("palette", false);
  if (refocus) refocusCurrent();
}

input.addEventListener("input", () => { sel = 0; render(); });
input.addEventListener("keydown", (e) => {
  const down = e.key === "ArrowDown" || (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === "KeyN");
  const up = e.key === "ArrowUp" || (e.ctrlKey && !e.shiftKey && !e.altKey && e.code === "KeyP");
  if (down || up) {
    if (shown.length) sel = (sel + (down ? 1 : -1) + shown.length) % shown.length;
    mark();
  } else if (e.key === "Enter") choose();
  else if (e.key === "Escape") closePalette();
  else return; // everything else types into the input (app shortcuts still reach the window handler)
  e.preventDefault();
  e.stopPropagation();
});
// clicking anywhere outside closes it
document.addEventListener("mousedown", (e) => { if (paletteOpen() && !root.contains(e.target as Node)) closePalette(); }, true);
