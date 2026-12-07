// Find in terminal (Ctrl+Shift+F): a small bar at the top-right of the active terminal surface.
// Enter / Ctrl+Shift+G = next, Shift+Enter / Ctrl+Alt+Shift+G = previous, Esc = close.
import type { ISearchOptions } from "@xterm/addon-search";
import { activeWorkspace, currentSurface } from "./workspaces";
import type { TerminalSurface } from "./panes";
import { cfg } from "./configmodel";

const accent = () => getComputedStyle(document.body).getPropertyValue("--accent").trim() || "#4a9eff";

/** `a` over `b` at `alpha` as #RRGGBB (the search addon doesn't take alpha colors). */
function blend(a: string, b: string, alpha: number): string {
  const rgb = (h: string) => {
    const x = h.replace("#", "");
    const full = x.length === 3 ? [...x].map((c) => c + c).join("") : x.slice(0, 6);
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  };
  const [p, q] = [rgb(a), rgb(b)];
  return "#" + p.map((v, i) => Math.round(v * alpha + q[i] * (1 - alpha)).toString(16).padStart(2, "0")).join("");
}

const bar = document.createElement("div");
bar.className = "find-bar";
bar.innerHTML =
  `<input class="find-input" spellcheck="false" placeholder="Find">` +
  `<span class="find-count"></span>` +
  `<button data-act="prev" title="Previous (Shift+Enter)">↑</button>` +
  `<button data-act="next" title="Next (Enter)">↓</button>` +
  `<button data-act="case" class="find-toggle" title="Match case">Aa</button>` +
  `<button data-act="regex" class="find-toggle" title="Regular expression">.*</button>` +
  `<button data-act="close" title="Close (Esc)">×</button>`;
const input = bar.querySelector<HTMLInputElement>(".find-input")!;
const count = bar.querySelector<HTMLElement>(".find-count")!;
let target: TerminalSurface | null = null;
let caseSensitive = false;
let regex = false;
const listening = new WeakSet<object>();

function options(incremental: boolean): ISearchOptions {
  const bg = cfg().terminal.colors.background;
  return {
    caseSensitive, regex, incremental,
    decorations: {
      matchBackground: blend(accent(), bg, 0.4), activeMatchBackground: accent(),
      matchOverviewRuler: blend(accent(), bg, 0.4), activeMatchColorOverviewRuler: accent(),
    },
  };
}

function current(): TerminalSurface | null {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  return s && s.kind === "terminal" && s.handle ? s : null;
}

function run(dir: 1 | -1, incremental = false) {
  const s = target;
  if (!s?.handle) return;
  const search = s.handle.search;
  if (!listening.has(search)) {
    listening.add(search);
    search.onDidChangeResults(({ resultIndex, resultCount }) => {
      if (target?.handle?.search !== search) return;
      count.textContent = resultCount ? `${resultIndex + 1}/${resultCount}` : input.value ? "0/0" : "";
    });
  }
  if (!input.value) {
    search.clearDecorations();
    count.textContent = "";
    return;
  }
  try {
    if (dir > 0) search.findNext(input.value, options(incremental));
    else search.findPrevious(input.value, options(false));
    count.classList.remove("bad");
  } catch {
    count.textContent = "bad regex";
    count.classList.add("bad");
  }
}

export const findOpen = () => bar.isConnected && !!target;

/** Ctrl+Shift+F: opens (or re-focuses) the bar on the active terminal. */
export function openFind() {
  const s = current();
  if (!s) return;
  if (target !== s) {
    closeFind(false);
    target = s;
    s.el.appendChild(bar);
  }
  input.focus();
  input.select();
  if (input.value) run(1, true);
}

/** Ctrl+Shift+G / Ctrl+Alt+Shift+G: next/previous match (opens the bar if it's closed). */
export function findStep(dir: 1 | -1) {
  if (!findOpen() || target !== current()) return openFind();
  run(dir);
}

export function closeFind(refocus = true) {
  try { target?.handle?.search.clearDecorations(); } catch { /* its terminal was already closed */ }
  const t = target;
  target = null;
  bar.remove();
  count.textContent = "";
  if (refocus) t?.handle?.term.focus();
}

input.addEventListener("input", () => run(1, true));
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter") run(e.shiftKey ? -1 : 1);
  else if (e.key === "Escape") closeFind();
  else return; // other keys type (app shortcuts still reach the window handler)
  e.preventDefault();
  e.stopPropagation();
});
bar.addEventListener("mousedown", (e) => {
  const act = (e.target as HTMLElement).closest<HTMLElement>("button")?.dataset.act;
  if (!act) return;
  e.preventDefault(); // keep focus in the input
  if (act === "next") run(1);
  else if (act === "prev") run(-1);
  else if (act === "close") closeFind();
  else {
    if (act === "case") caseSensitive = !caseSensitive;
    else regex = !regex;
    (e.target as HTMLElement).closest("button")!.classList.toggle("on", act === "case" ? caseSensitive : regex);
    target?.handle?.search.clearDecorations();
    run(1, true);
  }
});
