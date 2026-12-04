// The "diff" tab for spawned worktrees (mb spawn): pick a worktree, see what it changed against its base (commits,
// uncommitted and new files), then "Merge this one" (shows the exact git commands first) or "Clean up the others".
// Read-only otherwise. Keys: j/k next/previous file, n/p next/previous hunk, r refresh.
import { invoke } from "@tauri-apps/api/core";
import type { DiffSurface } from "./panes";

type FileStat = { path: string; adds: number; dels: number; untracked: boolean };
type Diff = { files: FileStat[]; patch: string; truncated: boolean; uncommitted: boolean };
type MergeResult = { commands: string[]; done: boolean; output: string; conflicts: string[] };

const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Splits a unified diff into one chunk per file ("diff --git" starts each). Pure. */
export function splitPatch(patch: string): string[][] {
  const out: string[][] = [];
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git") || !out.length) out.push([]);
    out[out.length - 1].push(line);
  }
  return out.filter((c) => c.some((l) => l.trim()));
}

const lineClass = (l: string) =>
  l.startsWith("@@") ? "d-hunk"
    : l.startsWith("+++") || l.startsWith("---") || l.startsWith("diff ") || l.startsWith("index ") || l.startsWith("new file") || l.startsWith("deleted file") || l.startsWith("similarity") || l.startsWith("rename ") ? "d-meta"
    : l.startsWith("+") ? "d-add"
    : l.startsWith("-") ? "d-del"
    : "";

export function buildDiffDom(s: DiffSurface) {
  s.el.classList.add("diff-surface");
  s.el.tabIndex = 0;
  s.el.innerHTML = `<div class="d-head"><select class="d-pick"></select><span class="d-base"></span>
      <button class="set-btn d-refresh" title="Refresh (r)">Refresh</button>
      <button class="set-btn d-merge">Merge this one</button>
      <button class="set-btn d-clean">Clean up the others</button><span class="d-note"></span></div>
    <div class="d-body"><div class="d-files"></div><div class="d-patch"></div></div>`;
  const pick = s.el.querySelector<HTMLSelectElement>(".d-pick")!;
  pick.addEventListener("change", () => { s.selected = Number(pick.value); loadDiff(s); });
  s.el.querySelector(".d-refresh")!.addEventListener("click", () => loadDiff(s));
  s.el.querySelector(".d-merge")!.addEventListener("click", () => merge(s));
  s.el.querySelector(".d-clean")!.addEventListener("click", () => cleanup(s));
  s.el.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement).tagName === "SELECT") return;
    const k = e.key;
    if (k === "j" || k === "k") move(s, ".d-file-chunk", k === "j" ? 1 : -1);
    else if (k === "n" || k === "p") move(s, ".d-hunk", k === "n" ? 1 : -1);
    else if (k === "r") loadDiff(s);
    else return;
    e.preventDefault();
  });
}

function note(s: DiffSurface, text: string, error = false) {
  const n = s.el.querySelector<HTMLElement>(".d-note")!;
  n.textContent = text;
  n.classList.toggle("error", error);
}

/** Scrolls to the next/previous file chunk or hunk below/above the current position. */
function move(s: DiffSurface, sel: string, dir: 1 | -1) {
  const pane = s.el.querySelector<HTMLElement>(".d-patch")!;
  const items = [...pane.querySelectorAll<HTMLElement>(sel)];
  if (!items.length) return;
  const top = pane.scrollTop + 4;
  const target = dir > 0 ? items.find((el) => el.offsetTop > top) : [...items].reverse().find((el) => el.offsetTop < top - 8);
  (target ?? (dir > 0 ? items[items.length - 1] : items[0])).scrollIntoView({ block: "start" });
  mark(s);
}

/** Highlights the file in the list that the patch view currently shows. */
function mark(s: DiffSurface) {
  const pane = s.el.querySelector<HTMLElement>(".d-patch")!;
  const chunks = [...pane.querySelectorAll<HTMLElement>(".d-file-chunk")];
  const cur = [...chunks].reverse().find((el) => el.offsetTop <= pane.scrollTop + 8) ?? chunks[0];
  s.el.querySelectorAll(".d-file").forEach((el, i) => el.classList.toggle("active", chunks[i] === cur));
}

let lastOpenRefresh = new WeakMap<DiffSurface, number>();
/** Called when the Review tab is brought to the front: reload its diff (at most once a second). */
export function refreshDiffOnOpen(s: DiffSurface) {
  const now = Date.now();
  if (!s.worktrees.length || now - (lastOpenRefresh.get(s) ?? 0) < 1000) return;
  lastOpenRefresh.set(s, now);
  void loadDiff(s);
}

export async function loadDiff(s: DiffSurface) {
  const pick = s.el.querySelector<HTMLSelectElement>(".d-pick")!;
  pick.replaceChildren(...s.worktrees.map((w, i) => new Option(`${w.branch}  —  ${w.path}`, String(i))));
  pick.value = String(s.selected);
  s.el.querySelector(".d-base")!.textContent = `vs ${s.base}`;
  const filesEl = s.el.querySelector<HTMLElement>(".d-files")!;
  const patchEl = s.el.querySelector<HTMLElement>(".d-patch")!;
  const w = s.worktrees[s.selected];
  if (!w) {
    filesEl.textContent = "";
    patchEl.innerHTML = `<div class="about-dim d-empty">No worktrees left in this group.</div>`;
    return;
  }
  note(s, "…");
  let d: Diff;
  try {
    d = await invoke<Diff>("spawn_diff", { worktree: w.path, base: s.base });
  } catch (e) {
    note(s, String(e), true);
    return;
  }
  note(s, d.files.length ? `${d.files.length} file(s)${d.uncommitted ? " · not committed yet (Merge commits it first)" : ""}${d.truncated ? " · diff cut at 2 MB" : ""}` : "no changes yet");
  const chunks = splitPatch(d.patch);
  filesEl.innerHTML = d.files.map((f, i) => `<div class="d-file" data-i="${i}"><span class="d-add">+${f.adds}</span> <span class="d-del">−${f.dels}</span> ${esc(f.path)}${f.untracked ? ' <span class="about-dim">(new)</span>' : ""}</div>`).join("");
  patchEl.innerHTML = !d.files.length ? `<div class="about-dim d-empty">No changes against ${esc(s.base)} (nothing done yet, or already merged).</div>` : chunks.map((c) => `<div class="d-file-chunk">${c.map((l) => `<div class="d-line ${lineClass(l)}">${esc(l) || " "}</div>`).join("")}</div>`).join("");
  filesEl.querySelectorAll<HTMLElement>(".d-file").forEach((el) => el.addEventListener("click", () => {
    patchEl.querySelectorAll<HTMLElement>(".d-file-chunk")[Number(el.dataset.i)]?.scrollIntoView({ block: "start" });
    mark(s);
  }));
  patchEl.onscroll = () => mark(s);
  mark(s);
}

async function merge(s: DiffSurface) {
  const w = s.worktrees[s.selected];
  if (!w) return;
  const args = { root: s.root, worktree: w.path, branch: w.branch, base: s.base };
  try {
    const dry = await invoke<MergeResult>("spawn_merge", { ...args, run: false });
    if (!confirm(`Merge ${w.branch} into ${s.base}? These commands will run:\n\n${dry.commands.join("\n")}`)) return;
    note(s, "merging…");
    const r = await invoke<MergeResult>("spawn_merge", { ...args, run: true });
    if (r.done) note(s, `merged ${w.branch} into ${s.base} in ${s.root}`);
    else note(s, `merge stopped: ${r.conflicts.length ? `conflicts in ${r.conflicts.join(", ")}` : r.output.trim().split("\n").pop()} — resolve them in ${s.root} (or undo with: git merge --abort)`, true);
  } catch (e) {
    note(s, String(e), true);
  }
}

async function cleanup(s: DiffSurface) {
  const keep = s.worktrees[s.selected];
  const others = s.worktrees.filter((w) => w !== keep);
  if (!others.length) return note(s, "no other worktrees in this group");
  if (!confirm(`Remove these worktrees and delete their branches? Their changes are lost, and the tabs running in them close.\n\n${others.map((w) => `${w.branch}  ${w.path}`).join("\n")}`)) return;
  try {
    // Windows won't delete a folder a shell is still in: close those tabs first (the agents in them stop too)
    const { closeSurfacesIn } = await import("./workspaces");
    if (closeSurfacesIn(others.map((w) => w.path))) await new Promise((r) => setTimeout(r, 1500));
    const report = await invoke<string[]>("spawn_cleanup", { root: s.root, worktrees: others });
    const gone = new Set(others.filter((w) => report.includes(`removed ${w.path}`)).map((w) => w.path));
    s.worktrees = s.worktrees.filter((w) => !gone.has(w.path));
    s.selected = 0;
    await loadDiff(s);
    note(s, report.join(" · "), report.some((l) => l.startsWith("couldn't")));
  } catch (e) {
    note(s, String(e), true);
  }
}
