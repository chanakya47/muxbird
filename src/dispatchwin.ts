// Dispatch window (1.10.0): a small floating window that appears when a dispatch starts. One line per part (state, time, click =
// jump to its pane), "Send task" where an agent isn't auto-sent, and, when parts are done, "Combine selected". It is plain HTML
// that takes no focus unless an input is clicked, so typing in the terminals is never interrupted. It replaces the old board.
import { invoke } from "@tauri-apps/api/core";
import { setOverlay } from "./browser";
import { activePane, activeWorkspace, focusSurface, newTab, workspaces } from "./workspaces";
import { allSurfaces } from "./panes";
import { button, h } from "./overlay";
import { logError } from "./log";
import { record } from "./activity";
import { FINAL_STATES, conflictMessage, findPage, summarize, type PartJson } from "./dispatchmodel";
import { DISPATCH_AGENTS } from "./dispatchmodel";
import { LABEL, jobsOf, liveDispatches, markDone, mins, onDispatchChange, onDispatchStarted, requestChef, sendReady, terminalOf, type Live } from "./dispatch";

const POS = "muxbird.dispatchwin"; // {x, y, min}: where it was left (survives a restart)
type Pos = { x: number; y: number; min: boolean };
const loadPos = (): Pos => { try { const p = JSON.parse(localStorage.getItem(POS) ?? "null"); if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) return { x: p.x, y: p.y, min: p.min === true }; } catch { /* corrupt */ } return { x: -1, y: -1, min: false }; };
let pos = loadPos();
const savePos = () => { try { localStorage.setItem(POS, JSON.stringify(pos)); } catch { /* storage full or blocked */ } };

type Combine = { busy: boolean; kind: "idle" | "ok" | "conflict" | "error" | "info"; msg: string; files: string[]; root: string; opened?: boolean; page?: string };
const combos = new Map<string, Combine>();
const picked = new Map<string, Set<number>>(); // dispatch id → ticked parts
let win: HTMLElement | null = null;
let shown = false, details = new Set<string>();

type MergeResult = { commands: string[]; done: boolean; output: string; conflicts: string[] };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// --- show / hide -------------------------------------------------------------------------------------------------

export function showDispatchWindow(minimised?: boolean) {
  if (!win) build();
  if (minimised !== undefined) pos.min = minimised;
  else pos.min = false;
  shown = true;
  savePos();
  win!.hidden = false;
  draw();
}

export function hideDispatchWindow() {
  shown = false;
  if (win) win.hidden = true;
  winOverlay(false);
}

export const toggleDispatchWindow = () => (shown && !pos.min ? hideDispatchWindow() : showDispatchWindow(false));

function build() {
  win = h("div", "dwin");
  win.setAttribute("role", "region");
  win.setAttribute("aria-label", "Dispatch status");
  // never take focus from the terminal: clicks still work, only the focus change is cancelled (inputs keep theirs)
  win.addEventListener("mousedown", (e) => { if (!(e.target as HTMLElement).closest("input, textarea, select")) e.preventDefault(); });
  document.body.appendChild(win);
  window.addEventListener("resize", place);
}

/** Keeps it on screen (a smaller window or a removed monitor must not strand it). */
function place() {
  if (!win) return;
  const w = win.offsetWidth || 320, hgt = win.offsetHeight || 60;
  if (pos.x < 0 || pos.y < 0) { win.style.left = `${Math.max(8, window.innerWidth - w - 16)}px`; win.style.top = `${Math.max(8, window.innerHeight - hgt - 36)}px`; return; }
  win.style.left = `${Math.min(Math.max(0, pos.x), Math.max(0, window.innerWidth - 80))}px`;
  win.style.top = `${Math.min(Math.max(0, pos.y), Math.max(0, window.innerHeight - 40))}px`;
}

function dragStart(e: MouseEvent) {
  if (!win || (e.target as HTMLElement).closest("button")) return;
  const r = win.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
  const move = (m: MouseEvent) => { pos.x = Math.round(m.clientX - dx); pos.y = Math.round(m.clientY - dy); place(); };
  const up = () => { document.removeEventListener("mousemove", move, true); document.removeEventListener("mouseup", up, true); savePos(); };
  document.addEventListener("mousemove", move, true);
  document.addEventListener("mouseup", up, true);
}

// --- drawing -----------------------------------------------------------------------------------------------------

let overlayOn = false, lastSig = "";
const winOverlay = (on: boolean) => { if (on !== overlayOn) { overlayOn = on; setOverlay("dispatch-win", on); } }; // only on a change: it re-lays-out the browser views

/** What the window shows apart from the clocks: if it didn't change, only the clocks are updated (a click is never lost to a redraw). */
const signature = () => JSON.stringify([pos.min, liveDispatches().map((lv) => {
  const st = combos.get(lv.d.id);
  return [lv.d.id, lv.d.announced, !!lv.d.chef, jobsOf(lv).map((p, i) => [p.state, p.sent, terminalOf(i >= lv.d.parts.length ? lv.chefSurface : lv.surfaces[i])?.agent?.state === "waiting", lv.asking.has(i >= lv.d.parts.length ? "chef" : String(i))]), [...(picked.get(lv.d.id) ?? [])], st?.kind, st?.busy, st?.msg, details.has(lv.d.id)];
})]);

function draw() {
  if (!win || !shown) return;
  const all = liveDispatches();
  if (!all.length) { win.replaceChildren(); win.hidden = true; winOverlay(false); lastSig = ""; return; }
  const sig = signature();
  if (sig === lastSig && !win.hidden) {
    win.querySelectorAll<HTMLElement>(".dwin-time").forEach((t) => { t.textContent = mins((Number(t.dataset.e) || Date.now()) - Number(t.dataset.s)); });
    return;
  }
  lastSig = sig;
  win.hidden = false;
  win.classList.toggle("dwin-min", pos.min);
  win.replaceChildren();
  const states = all.flatMap((lv) => lv.d.parts.map((p) => p.state));
  const done = states.filter((s) => s === "done").length;
  winOverlay(!pos.min); // a native browser view draws above HTML: it hides while the full window is up
  if (pos.min) {
    const b = button(`⇶ ${done}/${states.length}`, () => showDispatchWindow(false), "dwin-pill");
    b.title = "Show the Dispatch window";
    win.append(b);
    place();
    return;
  }
  const top = h("div", "dwin-head");
  top.addEventListener("mousedown", dragStart);
  top.append(h("b", "", "Dispatch"), h("span", "set-dim", ` ${done}/${states.length} done`), button("–", () => showDispatchWindow(true), "dwin-x"), button("×", hideDispatchWindow, "dwin-x"));
  top.children[2].setAttribute("title", "Minimise");
  top.children[3].setAttribute("title", "Close (reopen from the palette or the pill in the sidebar)");
  win.append(top);
  for (const lv of [...all].reverse()) win.append(card(lv)); // newest first: it is the one the user is waiting for
  place();
}

function timeSpan(p: PartJson): HTMLElement {
  const t = h("span", "set-dim dwin-time", mins((p.endedAt || Date.now()) - p.startedAt));
  t.dataset.s = String(p.startedAt); t.dataset.e = String(p.endedAt);
  return t;
}

function card(lv: Live): HTMLElement {
  const { d } = lv;
  const c = h("div", "dwin-card");
  c.append(h("div", "dwin-goal", d.goal));
  const jobs = [...d.parts.map((p, i) => ({ p, sid: lv.surfaces[i], i })), ...(d.chef?.part ? [{ p: d.chef.part, sid: lv.chefSurface ?? "", i: d.parts.length }] : [])];
  const sel = picked.get(d.id) ?? new Set<number>();
  picked.set(d.id, sel);
  for (const { p, sid, i } of jobs) {
    const row = h("div", "dwin-row");
    const s = terminalOf(sid);
    const asking = !p.sent && lv.asking.has(i >= d.parts.length ? "chef" : String(i));
    const state = asking || (s && !FINAL_STATES.includes(p.state) && s.agent?.state === "waiting" && p.sent) ? "waiting" : p.state;
    if (d.mode === "code" && i < d.parts.length && state === "done") {
      const cb = h("input");
      cb.type = "checkbox"; cb.checked = sel.has(i); cb.setAttribute("aria-label", `Combine ${p.title}`);
      cb.addEventListener("change", () => { if (cb.checked) sel.add(i); else sel.delete(i); draw(); });
      row.append(cb);
    }
    const line = h("span", "dwin-line");
    line.append(h("span", "dwin-name", p.title), h("span", "set-dim", p.agent + (p.model ? `: ${p.model}` : "")), h("span", `dp-state dp-${state}`, LABEL[state]), timeSpan(p));
    line.title = "Jump to this pane";
    line.addEventListener("click", () => { if (s) focusSurface(sid); });
    row.append(line);
    if (p.state === "ready" && !asking) row.append(button("▶ Send task", () => { sendReady(lv, i); draw(); }, "set-btn dwin-btn"));
    if (p.state === "probably") row.append(button("Mark done", () => { void markDone(lv, i); }, "set-btn dwin-btn"));
    if (d.mode === "nocode" && state === "done" && p.file) row.append(button("Open", () => { void openPath(p.file!); }, "set-btn dwin-btn"));
    c.append(row);
  }
  // code mode: the Combine button is there as soon as one part is done (the tick box would lead nowhere otherwise)
  if (d.announced || (d.mode === "code" && d.parts.some((p) => p.state === "done"))) c.append(finish(lv, sel));
  return c;
}

/** Everything is finished: combine (code) or the optional summary (no code). */
function finish(lv: Live, sel: Set<number>): HTMLElement {
  const { d } = lv;
  const box = h("div", "dwin-fin");
  box.append(h("div", "set-dim", d.announced ? `Finished: ${summarize(d.parts.map((p) => p.state))}` : "Some parts are still going. You can combine the finished ones now."));
  const doneIdx = d.parts.flatMap((p, i) => (p.state === "done" ? [i] : []));
  if (d.mode === "code") {
    const st = combos.get(d.id);
    box.append(h("div", "set-dim", "Each agent worked on its own copy. Tick the parts you want, then combine them into your project."));
    const bar = h("div", "dwin-bar");
    const go = button(st?.busy ? "Combining…" : "Combine selected", () => { void combine(lv); }, "set-btn dwin-btn");
    go.disabled = !!st?.busy || ![...sel].some((i) => doneIdx.includes(i));
    bar.append(go, button("Select all", () => { doneIdx.forEach((i) => sel.add(i)); draw(); }, "set-btn dwin-btn"));
    if (d.parts.some((p) => p.folder)) bar.append(button("Review changes", () => reviewChanges(lv), "set-btn dwin-btn"));
    box.append(bar);
    if (st && st.kind !== "idle") {
      const m = h("div", `dwin-msg dwin-${st.kind}`, st.msg);
      box.append(m);
      const acts = h("div", "dwin-bar");
      if (st.kind === "conflict") {
        for (const f of st.files.slice(0, 3)) acts.append(button(`Open ${f}`, () => { void openPath(`${st.root}\\${f.replace(/\//g, "\\")}`); }, "set-btn dwin-btn"));
        acts.append(button("Undo this combine", () => { void undo(lv); }, "set-btn dwin-btn"));
      }
      if (st.kind === "ok") acts.append(button("Open result", () => { void openResult(lv); }, "set-btn dwin-btn"));
      box.append(acts);
    }
    const dt = h("a", "dwin-link", details.has(d.id) ? "Hide details" : "Details");
    dt.addEventListener("click", () => { if (details.has(d.id)) details.delete(d.id); else details.add(d.id); draw(); });
    box.append(dt);
    if (details.has(d.id)) box.append(h("pre", "dwin-details", [...sel].sort().flatMap((i) => (d.parts[i] ? [`git merge --no-ff ${d.parts[i].branch}   (${d.parts[i].title})`] : [])).join("\n") || "Tick parts to see the commands."));
  } else if (!d.chef) {
    box.append(button("Combine into one summary", () => { void requestChef(lv).catch((e) => logError("dispatch chef", e, "warn")); }, "set-btn dwin-btn"));
  } else if (d.chef.part?.state === "done") {
    box.append(button("Open the summary", () => { const f = d.chef!.part!.file; if (f) void openPath(f); }, "set-btn dwin-btn"));
  }
  if (d.mode === "code" && !d.chef && d.announced) box.append(button("Let an agent combine them", () => { void requestChef(lv).catch((e) => logError("dispatch chef", e, "warn")); }, "set-btn dwin-btn"));
  return box;
}

// --- actions -------------------------------------------------------------------------------------------------------

async function openPath(path: string) {
  try { await invoke("open_path", { path }); } catch (e) { logError("dispatch open", e, "warn"); }
}

/** Merges the ticked, done parts in order with `git merge --no-ff`; stops on the first conflict and never resolves it. */
async function combine(lv: Live) {
  const { d } = lv;
  const idx = [...(picked.get(d.id) ?? [])].filter((i) => d.parts[i]?.state === "done").sort((a, b) => a - b);
  if (!idx.length || combos.get(d.id)?.busy) return;
  const root = d.parts[idx[0]].root ?? "";
  const st: Combine = { busy: true, kind: "idle", msg: "", files: [], root };
  combos.set(d.id, st);
  draw();
  try {
    // which files each part changed, taken BEFORE merging (after a merge the base already contains the branch)
    const touched = await Promise.all(idx.map(async (i) => ({ title: d.parts[i].title, files: await invoke<string[]>("git_changed_files", { root, base: d.parts[i].base ?? "", branch: d.parts[i].branch ?? "" }).catch(() => []) })));
    st.page = findPage(touched.flatMap((x) => x.files)); // the page may live in a sub-folder the plan chose
    const merged: string[] = [];
    for (const [k, i] of idx.entries()) {
      const p = d.parts[i];
      const r = await invoke<MergeResult>("spawn_merge", { root: p.root, worktree: p.folder ?? p.root, branch: p.branch, base: p.base, run: true });
      if (!r.done) {
        st.kind = "conflict"; st.files = r.conflicts;
        st.msg = conflictMessage(r.conflicts, touched.slice(0, k + 1));
        record("dispatch-combine-conflict", lv.surfaces[i] ?? "", `${p.title}: ${r.conflicts.join(", ")}`);
        return;
      }
      merged.push(p.title);
    }
    st.kind = "ok"; st.msg = `Combined: ${merged.join(", ")}.`;
    record("dispatch-combined", lv.surfaces[idx[0]] ?? "", merged.join(", "));
  } catch (e) {
    st.kind = "error"; st.msg = errText(e);
    logError("dispatch combine", e, "warn");
  } finally {
    st.busy = false;
    draw();
  }
}

async function undo(lv: Live) {
  const st = combos.get(lv.d.id);
  if (!st) return;
  try {
    await invoke("git_merge_abort", { root: st.root });
    combos.set(lv.d.id, { busy: false, kind: "info", msg: "Undone. The part that stopped was not combined; the ones before it stay combined.", files: [], root: st.root });
  } catch (e) { st.msg = `Couldn't undo: ${errText(e)}`; }
  draw();
}

/** index.html of the project in the built-in browser (the page the agents built); otherwise the folder. */
async function openResult(lv: Live) {
  const root = lv.d.parts.find((p) => p.root)?.root;
  if (!root) return;
  const index = `${root}\\${(combos.get(lv.d.id)?.page ?? "index.html").replace(/\//g, "\\")}`;
  const has = await invoke<boolean>("dispatch_result", { file: index, root: null, branch: null, base: null }).catch(() => false);
  const ws = workspaces.find((w) => w.id === lv.wsId) ?? activeWorkspace();
  const pane = ws && activePane(ws);
  if (has && ws && pane) { await newTab(ws, pane, { kind: "browser", url: `file:///${encodeURI(index.replace(/\\/g, "/"))}` }); showDispatchWindow(true); return; } // minimised: the expanded window hides native browser views (Run 22: the page was blank)
  await openPath(root);
}

/** The Review tab of this dispatch: focus it, or open it again if it was closed (palette: "Review changes"). */
export async function reviewChanges(lv?: Live) {
  const all = liveDispatches().filter((x) => x.d.mode === "code");
  const target = lv ?? [...all].reverse().find((x) => x.wsId === activeWorkspace()?.id) ?? all[all.length - 1];
  const ws = target && workspaces.find((w) => w.id === target.wsId);
  if (!target || !ws) return void (await Promise.resolve());
  const existing = allSurfaces(ws.root).find((s) => s.kind === "diff");
  if (existing) return focusSurface(existing.id);
  const first = target.d.parts[0];
  if (!first.root || !first.base) return;
  const pane = activePane(ws);
  if (!pane) return;
  await newTab(ws, pane, { kind: "diff", diff: { root: first.root, base: first.base, prefix: `dispatch-${target.d.slug.slice(0, 20).replace(/-$/, "")}`, worktrees: target.d.parts.flatMap((p) => (p.folder && p.branch ? [{ path: p.folder, branch: p.branch }] : [])) } });
}

// --- start-up ----------------------------------------------------------------------------------------------------

/** The "▶ Send its task" banner inside the pane of every part that is ready but not sent; removed again as soon as it isn't. */
function syncBanners() {
  const want = new Set<string>();
  for (const lv of liveDispatches()) {
    jobsOf(lv).forEach((p, i) => {
      const sid = i >= lv.d.parts.length ? lv.chefSurface : lv.surfaces[i];
      const s = terminalOf(sid);
      if (!s || !sid || s.exited || p.sent || p.state !== "ready" || lv.asking.has(i >= lv.d.parts.length ? "chef" : String(i))) return;
      want.add(sid);
      if (s.el.querySelector(".dwin-banner")) return;
      const b = h("div", "dwin-banner");
      b.dataset.part = sid;
      b.addEventListener("mousedown", (e) => e.preventDefault()); // no focus change: the terminal keeps the keyboard
      b.append(h("span", "", `${DISPATCH_AGENTS.find((a) => a.id === p.agent)?.name ?? p.agent} is ready. `), button("▶ Send its task", () => { sendReady(lv, i); syncBanners(); }, "set-btn dwin-btn"));
      s.el.append(b);
    });
  }
  document.querySelectorAll<HTMLElement>(".dwin-banner").forEach((b) => { if (!want.has(b.dataset.part ?? "")) b.remove(); });
}

let started = false;
export function initDispatchWindow() {
  if (started) return;
  started = true;
  setInterval(() => { try { syncBanners(); if (shown && !(document.activeElement instanceof HTMLInputElement)) draw(); } catch (e) { logError("dispatch window", e, "warn"); } }, 1000);
  onDispatchStarted(() => showDispatchWindow(false)); // appears automatically when a dispatch starts
  onDispatchChange(() => { syncBanners(); if (shown) draw(); });
  document.addEventListener("muxbird-dispatch-window", () => showDispatchWindow(false)); // the sidebar pill
}

/** After a restart: a dispatch that is still there comes back as the small pill (it never pops over the user's work). */
export function restoreDispatchWindow() { if (liveDispatches().length) showDispatchWindow(true); }
