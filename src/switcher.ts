// Ctrl+Tab: a list of recently used tabs across all workspaces. Hold Ctrl and press Tab / Shift+Tab to move, release
// Ctrl to jump; a quick tap jumps to the previous tab; Esc cancels. Arrow keys + Enter and a click work too.
import { allSurfaces, type Surface } from "./panes";
import { AGENT_INFO } from "./agents";
import { openLabel } from "./chattree";
import { createOverlay, h } from "./overlay";
import { workspaces, activeWorkspace, currentSurface, focusSurface, locateSurface } from "./workspaces";
import { ensureMainFocus } from "./browser";
import { order, startIndex, step, touch } from "./mru";

let recent: string[] = [];
let items: Surface[] = [];
let sel = 0;
const box = createOverlay("switcher", "switcher");

/** Called on every change: the current tab becomes the most recently used. */
export function noteCurrent() {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  if (s && recent[0] !== s.id) recent = touch(recent, s.id, (id) => !!locateSurface(id));
}

/** The last ~8 lines on screen (terminal), or the page title / address (browser). */
function previewText(s: Surface): string {
  if (s.kind === "browser") return [s.title, s.url].filter(Boolean).join("\n");
  if (s.kind !== "terminal" || !s.handle) return "";
  const buf = s.handle.term.buffer.active;
  const lines: string[] = [];
  for (let y = buf.length - 1; y >= 0 && lines.length < 8; y--) {
    const t = buf.getLine(y)?.translateToString(true).trimEnd() ?? "";
    if (t || lines.length) lines.unshift(t);
  }
  return lines.join("\n").trim();
}

function paint() {
  const rows = items.map((s, i) => {
    const loc = locateSurface(s.id);
    const row = h("button", "sw-row" + (i === sel ? " sel" : ""));
    const mark = h("span", s.agent ? `tab-agent state-${s.agent.state}` : "tab-agent", s.agent ? AGENT_INFO[s.agent.kind].letter : "");
    mark.hidden = !s.agent;
    row.append(mark, h("span", "sw-name", openLabel(s)), h("span", "sw-ws", loc?.ws.name ?? ""));
    row.addEventListener("click", () => commit(i));
    return row;
  });
  const prev = h("pre", "sw-preview", previewText(items[sel]));
  box.el.replaceChildren(h("div", "ov-title", "Switch tab"), h("div", "sw-list", ""), prev);
  box.el.querySelector(".sw-list")!.append(...rows);
  box.el.querySelector(".sw-row.sel")?.scrollIntoView({ block: "nearest" });
}

/** Ctrl+Tab (dir 1) / Ctrl+Shift+Tab (-1): opens the list, or moves the highlight. */
export function stepSwitcher(dir: 1 | -1) {
  if (!box.isOpen()) {
    noteCurrent();
    const all = workspaces.flatMap((w) => allSurfaces(w.root)).filter((s) => !s.exited);
    const byId = new Map(all.map((s) => [s.id, s]));
    items = order(recent, all.map((s) => s.id)).map((id) => byId.get(id)!);
    if (items.length < 2) return; // nothing to switch to
    sel = startIndex(items.length, dir);
    ensureMainFocus(); // a web page may hold native focus: the Ctrl release must reach us
    box.open();
  } else sel = step(sel, items.length, dir);
  paint();
}

function commit(i = sel) {
  const s = items[i];
  box.close(false);
  if (s && locateSurface(s.id)) focusSurface(s.id);
}

document.addEventListener("keyup", (e) => { if (box.isOpen() && e.key === "Control") commit(); }, true);
document.addEventListener("keydown", (e) => {
  if (!box.isOpen()) return;
  if (e.key === "Tab") stepSwitcher(e.shiftKey ? -1 : 1);
  else if (e.key === "ArrowDown") stepSwitcher(1);
  else if (e.key === "ArrowUp") stepSwitcher(-1);
  else if (e.key === "Enter") commit();
  else return; // Esc: the overlay closes itself
  e.preventDefault();
  e.stopPropagation();
}, true);
