// Dispatch (1.9.0): one goal, several agents. A keyboard-first dialog (goal → parts → assign), the start (workspace, panes,
// agents, task paste), the watcher that drives the board, and the board itself. The agents' own prompts are never answered.
import { invoke } from "@tauri-apps/api/core";
import "./dispatch.css";
import { allPanes, allSurfaces, type TerminalSurface } from "./panes";
import { cfg } from "./configmodel";
import {
  activeWorkspace, createWorkspace, currentSurface, equalizeWorkspace, locateSurface, newTab, notify, renameSurface, setAgentDoneHook,
  setStatus, clearStatus, splitAt, whenReady, workspaces, type Workspace,
} from "./workspaces";
import { applyLayout } from "./layouts";
import { LAYOUTS } from "./layoutspec";
import { createOverlay, button, h } from "./overlay";
import { logError } from "./log";
import { send as pasteAndEnter } from "./queuerunner";
import { record } from "./activity";
import { modelSelect } from "./agentmodels";
import { countdown, currentWindow } from "./usagehist";
import {
  DISPATCH_AGENTS, FINAL_STATES, MAX_PARTS, allFinished, chefText, chefTarget, effectiveAgent, needsAnswer, uniqueSlug, dispatchTiles, launchCommand, nextPartState, parseGoalBox, parsePlan, pill,
  planDispatches, summarize, taskText, validModel, type DispatchJson, type Mode, type PartJson, type PartState,
} from "./dispatchmodel";

export type DispatchSpec = {
  goal: string; parts: { title: string; instruction: string; agent: string; model: string }[]; mode: Mode;
  layout: string; newWorkspace: boolean; chef?: { agent: string; model: string }; cwd: string; plan?: string;
};

export type Live = { d: DispatchJson; wsId: string; surfaces: string[]; chefSurface?: string; sawReady: Map<string, number>; asking: Set<string>; restored?: boolean };
const live: Live[] = [];
export const liveDispatches = (): readonly Live[] => live;
let onStarted: (lv: Live) => void = () => {};
export const onDispatchStarted = (fn: (lv: Live) => void) => { onStarted = fn; };
const START_TIMEOUT = 60_000, LATE_LIMIT = 10 * 60_000;
const listeners: (() => void)[] = [];
const onChange = () => listeners.forEach((f) => { try { f(); } catch (e) { logError("dispatch change", e, "warn"); } });
export const onDispatchChange = (fn: () => void) => { listeners.push(fn); };

export const terminalOf = (id: string | undefined): TerminalSurface | null => {
  const s = id ? locateSurface(id)?.surface : undefined;
  return s && s.kind === "terminal" ? s : null;
};

// --- start --------------------------------------------------------------------------------------------------

export function checkSpec(spec: DispatchSpec) {
  if (!spec.goal.trim()) throw new Error("the goal is empty");
  if (!(spec.parts.length >= 1 && spec.parts.length <= MAX_PARTS)) throw new Error(`a dispatch has 1 to ${MAX_PARTS} parts`);
  for (const p of spec.parts) {
    if (!p.title.trim()) throw new Error("every part needs a name");
    if (!launchCommand(p.agent, p.model)) throw new Error(`"${p.agent} ${p.model}" can't be started (unknown agent or a model name with odd characters)`);
  }
  if (spec.chef && !launchCommand(spec.chef.agent, spec.chef.model)) throw new Error("the head chef's agent or model isn't valid");
  if (!spec.cwd) throw new Error("open this from a terminal inside the folder the agents should work in");
}

/** Is Muxbird's hook installed for this agent? (`mb hooks-status`; false when it can't be told.) */
export async function agentHooked(agent: string): Promise<boolean> {
  try {
    const rows = JSON.parse(await invoke<string>("agent_hooks", { action: "status" })) as { agent: string; installed: boolean }[];
    return rows.some((r) => r.agent === agent && r.installed);
  } catch { return false; }
}

/** Auto-paste only where the ready signal is reliable: Claude with the hooks. All others get a manual "Send task". */
const initialState = (agent: string, hooked: boolean): PartState => (agent === "claude" && hooked ? "starting" : "ready");

export async function startDispatch(spec: DispatchSpec): Promise<string> {
  checkSpec(spec);
  const claudeHooked = await agentHooked("claude");
  const n = spec.parts.length;
  let slug = await invoke<string>("dispatch_slug", { goal: spec.goal });
  const titles = spec.parts.map((p) => p.title.trim());
  let folders: string[] = titles.map(() => spec.cwd);
  let files: string[] = [];
  let branches: string[] = [], root = "", base = "";
  if (spec.mode === "code") { // reuses mb spawn's refusals: not a git repo, uncommitted changes, existing branch
    if (!(await invoke<boolean>("git_available"))) throw new Error("git isn't installed (or not on PATH)");
    const rs = await invoke<{ state: string }>("git_state", { cwd: spec.cwd });
    if (rs.state === "parent") throw new Error("This folder isn't its own project (it sits inside another one, which Muxbird won't touch). Make this folder a project, or choose no code.");
    if (rs.state === "nocommits") throw new Error("This project has nothing saved in it yet. Save a first version first.");
    if (rs.state !== "ok") throw new Error("This folder isn't a project yet. Make it one, or choose no code.");
    // the same goal twice (or one that slugs the same) must not fail with a git message: try goal, goal-2, goal-3 ...
    const first = slug;
    let plan: { root: string; base: string; worktrees: { path: string; branch: string }[] } | null = null;
    for (let k = 1; !plan; k++) {
      slug = uniqueSlug(first, k);
      try { plan = await invoke("spawn_prepare", { cwd: spec.cwd, n, prefix: `dispatch-${slug.slice(0, 20).replace(/-$/, "")}`, base: null }); }
      catch (e) { if (k >= 20 || !/already exists/.test(e instanceof Error ? e.message : String(e))) throw e; }
    }
    folders = plan.worktrees.map((w) => w.path); branches = plan.worktrees.map((w) => w.branch); root = plan.root; base = plan.base;
  } else files = await invoke<string[]>("dispatch_files", { cwd: spec.cwd, slug, parts: titles });

  // the workspace and panes
  const fresh = spec.newWorkspace || !activeWorkspace();
  const ws: Workspace = fresh ? await createWorkspace({ cwd: folders[0], name: spec.goal.slice(0, 40) }) : activeWorkspace()!;
  const panes = [fresh ? allPanes(ws.root)[0] : (await splitAt(ws, ws.activePaneId, "row", false, "terminal", "", folders[0])).pane];
  for (const [i, [from, dir]] of dispatchTiles(n).entries()) panes.push((await splitAt(ws, panes[from].id, dir, false, "terminal", "", folders[i + 1])).pane);
  equalizeWorkspace(ws);
  if (spec.layout !== "auto" && LAYOUTS.some((l) => l.id === spec.layout)) await applyLayout(spec.layout, ws);
  const sfs = panes.map((p) => p.surfaces[0]);
  const now = Date.now();
  const d: DispatchJson = {
    id: crypto.randomUUID(), goal: spec.goal.trim(), ...(spec.plan?.trim() ? { plan: spec.plan.trim() } : {}), slug, mode: spec.mode, workspace: workspaces.indexOf(ws), announced: false,
    parts: spec.parts.map((p, i): PartJson => ({
      title: titles[i], agent: p.agent, model: p.model, state: initialState(p.agent, claudeHooked), sent: false, sentAt: 0, startedAt: now, endedAt: 0, surface: 0,
      ...(spec.mode === "nocode" ? { file: files[i] } : { branch: branches[i], root, base, folder: folders[i] }),
    })),
    instructions: spec.parts.map((p) => p.instruction),
    ...(spec.chef ? { chef: { agent: spec.chef.agent, model: spec.chef.model } } : {}),
  };
  const lv: Live = { d, wsId: ws.id, surfaces: sfs.map((s) => s.id), sawReady: new Map(), asking: new Set() };
  live.push(lv);
  sfs.forEach((s, i) => renameSurface(s.id, titles[i]));
  if (spec.mode === "code") await newTab(ws, panes[0], { kind: "diff", diff: { root, base, prefix: `dispatch-${slug.slice(0, 20).replace(/-$/, "")}`, worktrees: folders.map((path, i) => ({ path, branch: branches[i] })) }, background: true });
  // the agent starts in each pane (typed into its shell); the task follows when the watcher sees it ready
  await Promise.all(sfs.map(async (s, i) => {
    await whenReady(s, 10_000);
    await invoke("pty_write", { id: s.id, data: launchCommand(spec.parts[i].agent, spec.parts[i].model)! + "\r" });
    record("dispatch-part-start", s.id, `${d.parts[i].title} (${spec.parts[i].agent})`);
  }));
  onChange();
  onStarted(lv);
  return d.id;
}

// --- the watcher ----------------------------------------------------------------------------------------------

/** Is the agent in this terminal up and showing its prompt? Claude with hooks: its session-start hook arrived (it comes
 *  after the folder-trust question, which this never answers). Anything else: never (manual "Send task"). */
function ready(s: TerminalSurface, agent: string, seen: Map<string, number>, key: string): boolean {
  const a = s.agent;
  // Only Claude with Muxbird's hooks has a reliable signal. Every other agent: the user clicks "Send task" (a trust-folder,
  // login or update prompt must never receive a paste: that would be answering the agent's prompt).
  const ok = agent === "claude" && !!a && a.kind === agent && a.state !== "waiting" && !!a.sessionId;
  if (!ok) { seen.delete(key); return false; }
  if (!seen.has(key)) seen.set(key, Date.now());
  return Date.now() - seen.get(key)! > 1500;
}

/** The last lines on screen of a terminal pane (what the user would read). */
export function screenOf(s: TerminalSurface): string {
  const buf = s.handle?.term.buffer.active;
  if (!buf) return "";
  const out: string[] = [];
  for (let y = buf.length - 1; y >= 0 && out.length < 40; y--) out.unshift(buf.getLine(y)?.translateToString(true).trimEnd() ?? "");
  return out.join("\n");
}

export const jobsOf = (lv: Live): PartJson[] => [...lv.d.parts, ...(lv.d.chef?.part ? [lv.d.chef.part] : [])];

function taskFor(lv: Live, i: number): string {
  const { d } = lv;
  if (i >= d.parts.length) return chefText(d.goal, d.mode, d.parts.map((x) => ({ title: x.title, where: resultWhere(x), ok: x.state === "done" })), d.slug);
  const p = d.parts[i];
  const who = (x: PartJson) => `${x.title} (${DISPATCH_AGENTS.find((a) => a.id === x.agent)?.name ?? x.agent})`;
  return taskText(d.goal, { title: p.title, instruction: d.instructions?.[i] ?? "" }, d.parts.filter((_, j) => j !== i).map(who), d.mode, p.file ?? "", d.plan ?? "");
}

/** The user's "Send task" click (or "Send all"): only parts that are ready and not sent yet. */
export function sendReady(lv: Live, only?: number) {
  jobsOf(lv).forEach((p, i) => {
    if (only !== undefined && only !== i) return;
    const s = terminalOf(i >= lv.d.parts.length ? lv.chefSurface : lv.surfaces[i]);
    if (s && !s.exited && !p.sent && p.state === "ready") void sendTask(p, s, taskFor(lv, i));
  });
}

async function sendTask(p: PartJson, s: TerminalSurface, text: string) {
  p.sent = true; // before the await: a second tick must not send it again
  p.sentAt = Date.now();
  try {
    await pasteAndEnter(s, text);
    p.state = "working";
    p.sentAt = Date.now();
    record("dispatch-part-sent", s.id, p.title);
  } catch (e) {
    logError("dispatch send", e, "warn");
    p.state = "failed";
    p.endedAt = Date.now();
    record("dispatch-part-failed", s.id, `${p.title}: ${e instanceof Error ? e.message : e}`);
  }
  onChange();
}

/** "Let an agent combine them" / "Combine into one summary": the head chef, started by the user's click (Claude if it's the first part's agent, else that agent). */
export async function requestChef(lv: Live) {
  if (lv.d.chef) return;
  lv.d.chef = { agent: lv.d.parts[0].agent, model: lv.d.parts[0].model };
  await startChef(lv);
}

async function startChef(lv: Live) {
  const { d } = lv;
  if (!d.chef || d.chef.part) return;
  const ws = workspaces.find((w) => w.id === lv.wsId);
  if (!ws) return;
  const part: PartJson = { title: "Head chef", agent: d.chef.agent, model: d.chef.model, state: initialState(d.chef.agent, await agentHooked("claude")), sent: false, sentAt: 0, startedAt: Date.now(), endedAt: 0, surface: 0, ...chefTarget(d.mode, d.slug, d.parts[0]) };
  d.chef.part = part;
  const last = (() => { const a = allPanes(ws.root); return a[a.length - 1]; })();
  const cwd = d.mode === "code" ? d.parts[0].root : undefined;
  const { surface } = await splitAt(ws, last.id, "col", false, "terminal", "", cwd ?? terminalOf(lv.surfaces[0])?.cwd);
  lv.chefSurface = surface.id;
  renameSurface(surface.id, "Head chef");
  await whenReady(surface, 10_000);
  await invoke("pty_write", { id: surface.id, data: launchCommand(d.chef.agent, d.chef.model)! + "\r" });
  record("dispatch-chef-start", surface.id, d.goal);
  onChange();
}

export const resultWhere = (p: PartJson) => p.file ?? p.branch ?? "";

function tick() {
  // a dispatch whose workspace was closed leaves the board (run 20: it stayed forever)
  for (let k = live.length - 1; k >= 0; k--) if (!workspaces.some((w) => w.id === live[k].wsId)) { live.splice(k, 1); onChange(); }
  for (const lv of live) {
    const { d } = lv;
    const now = Date.now();
    const jobs: PartJson[] = [...d.parts, ...(d.chef?.part ? [d.chef.part] : [])];
    jobs.forEach((p, i) => {
      const isChef = i >= d.parts.length;
      const s = terminalOf(isChef ? lv.chefSurface : lv.surfaces[i]);
      if (isChef && !lv.chefSurface) return; // its pane is still being made
      if (!s || s.exited) {
        if (FINAL_STATES.includes(p.state)) return;
        if (!p.sent) { p.state = "failed"; p.endedAt = now; onChange(); return; }
        // task was sent, then the pane closed: "done" if its result exists, else "didn't finish" (run 23b Q1)
        if (closing.has(p)) return;
        closing.add(p);
        void invoke<boolean>("dispatch_result", { file: p.file ?? null, root: p.root ?? null, branch: p.branch ?? null, base: p.base ?? null }).catch(() => false).then((has) => {
          closing.delete(p);
          if (FINAL_STATES.includes(p.state)) return;
          p.state = has ? "done" : "noresult"; p.endedAt = Date.now();
          record(has ? "dispatch-part-done" : "dispatch-part-noresult", s?.id ?? "", p.title);
          onChange();
        });
        return;
      }
      if (!p.sent) {
        const key = `${isChef ? "chef" : i}`;
        const ask = needsAnswer(screenOf(s));
        if (ask !== lv.asking.has(key)) { if (ask) lv.asking.add(key); else lv.asking.delete(key); onChange(); }
        if (ask) { if (p.state === "failed") { p.state = "starting"; p.endedAt = 0; onChange(); } return; } // the user must answer it: no paste, no time-out
        if (p.state === "ready") return; // manual part: waits for the user's Send task, never times out
        if (!lv.restored && ready(s, p.agent, lv.sawReady, key) && now - p.startedAt < LATE_LIMIT && (p.state === "starting" || p.state === "failed")) {
          p.state = "starting";
          void sendTask(p, s, taskFor(lv, i));
        } else if (p.state === "starting" && now - p.startedAt > START_TIMEOUT) {
          p.state = "failed"; // "didn't start"; if its prompt gets answered later the task is still sent (up to 10 min)
          p.endedAt = now;
          record("dispatch-part-failed", s.id, `${p.title}: didn't start`);
          onChange();
        }
        return;
      }
      if (FINAL_STATES.includes(p.state)) return;
      const agent = effectiveAgent(s.agent ?? null, doneSeen.get(s.id), p.sentAt);
      const doneNow = agent?.state === "done" && agent.since > p.sentAt;
      const check = doneNow ? invoke<boolean>("dispatch_result", { file: p.file ?? null, root: p.root ?? null, branch: p.branch ?? null, base: p.base ?? null }).catch(() => false) : Promise.resolve(false);
      void check.then((has) => {
        const next = nextPartState(p.state, true, agent, p.sentAt, has);
        if (next === p.state) return;
        p.state = next;
        if (FINAL_STATES.includes(next)) { doneSeen.delete(s.id); p.endedAt = Date.now(); record(next === "done" ? "dispatch-part-done" : "dispatch-part-noresult", s.id, p.title); }
        onChange();
      });
    });
    // every part has an end: one notification, then the head chef
    if (!d.announced && allFinished(d.parts.map((p) => p.state))) {
      d.announced = true;
      const msg = `Dispatch finished: ${d.goal} (${summarize(d.parts.map((p) => p.state))})`;
      notify(lv.surfaces[0], "Muxbird", msg);
      record("dispatch-finished", lv.surfaces[0], msg);
      void startChef(lv).catch((e) => logError("dispatch chef", e, "warn"));
      onChange();
    }
    const ws = workspaces.find((w) => w.id === lv.wsId);
    if (ws) setStatus(ws, "dispatch", { text: pill(d.parts.map((p) => p.state)), priority: 5 });
  }
}

const closing = new Set<PartJson>(); // parts whose closed pane is being checked for a result
const doneSeen = new Map<string, { state: string; since: number; source: string }>();
export function startDispatchWatcher() {
  setAgentDoneHook((id, a) => { doneSeen.set(id, a); });
  setInterval(() => { try { tick(); } catch (e) { logError("dispatch tick", e, "warn"); } }, 1000);
}

// --- saved with the session -----------------------------------------------------------------------------------

export function dispatchesJson(): DispatchJson[] {
  return live.flatMap((lv) => {
    const ws = workspaces.find((w) => w.id === lv.wsId);
    if (!ws) return [];
    const order = allSurfaces(ws.root).map((s) => s.id);
    const parts = lv.d.parts.map((p, i) => ({ ...p, surface: Math.max(0, order.indexOf(lv.surfaces[i])) }));
    const chef = lv.d.chef ? { ...lv.d.chef, ...(lv.d.chef.part ? { part: { ...lv.d.chef.part, surface: Math.max(0, order.indexOf(lv.chefSurface ?? "")) } } : {}) } : undefined;
    return [{ ...lv.d, workspace: workspaces.indexOf(ws), parts, ...(chef ? { chef } : {}) }];
  });
}

/** After the startup restore: the saved dispatches find their tabs again. Nothing is re-sent. */
export function attachDispatches(saved: unknown) {
  for (const d of planDispatches(saved, workspaces.length)) {
    const ws = workspaces[d.workspace];
    const order = allSurfaces(ws.root).map((s) => s.id);
    const lv: Live = { d, wsId: ws.id, surfaces: d.parts.map((p) => order[p.surface] ?? ""), sawReady: new Map(), asking: new Set() };
    if (d.chef?.part) lv.chefSurface = order[d.chef.part.surface];
    // a part that never got its task can't be started after a restart (nothing is re-sent automatically)
    for (const p of d.parts) if (!p.sent && !FINAL_STATES.includes(p.state)) { p.state = "failed"; p.endedAt = Date.now(); }
    lv.restored = true; // nothing is re-sent after a restart, even if a resumed Claude fires its session-start hook
    live.push(lv);
  }
}

// --- the dialog -------------------------------------------------------------------------------------------------

type DraftPart = { title: string; instruction: string; agent: string; model: string };
const panel = createOverlay("dispatch", "dispatchpanel", () => { void invoke("dispatch_plan_cancel").catch(() => {}); });
let step: 1 | 2 | 3 = 1;
let draft: { goal: string; parts: DraftPart[]; mode: Mode | ""; layout: string; newWorkspace: boolean; chef: boolean; chefAgent: string; chefModel: string; plannerModel: string; box: string } =
  { goal: "", parts: [], mode: "", layout: "auto", newWorkspace: true, chef: false, chefAgent: "claude", chefModel: "opus", plannerModel: "opus", box: "" };
let installed: string[] = ["claude"];
let note = "", planning = false;
const LAST = "muxbird.dispatch.last"; // the agent + model last used for each part position
const lastPick = (i: number): { agent: string; model: string } => { try { return JSON.parse(localStorage.getItem(LAST) ?? "[]")[i] ?? { agent: "claude", model: "" }; } catch { return { agent: "claude", model: "" }; } };
const savePicks = () => { try { localStorage.setItem(LAST, JSON.stringify(draft.parts.map((p) => ({ agent: p.agent, model: p.model })))); } catch { /* storage full or blocked */ } };

export const installedAgents = () => invoke<string[]>("agents_on_path", { names: DISPATCH_AGENTS.map((a) => a.id) }).catch(() => [] as string[]);

/** The folder the agents should work in: the current terminal's folder (or the Review tab's project, or the default folder). */
export function currentCwd(): string {
  const ws = activeWorkspace();
  const cur = ws ? currentSurface(ws) : undefined;
  return (cur?.kind === "terminal" ? cur.cwd : cur?.kind === "diff" ? cur.root : cfg().app.defaultWorkspacePath ?? "") ?? "";
}

/** The detailed view (parts, per-part models, code / no code, layout, head chef). `box` pre-fills the goal; `mode` the code choice. */
export async function openCustomize(box = "", mode: Mode | "" = "") {
  installed = await installedAgents();
  step = 1; note = ""; planning = false;
  draft = { ...draft, goal: "", parts: [], mode, box };
  panel.open();
  render();
}

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => h(tag, cls, text);
const hint = (t: string) => el("div", "set-dim dp-hint", t);

function addPart(title = "", instruction = "") {
  if (draft.parts.length >= MAX_PARTS) return;
  const last = lastPick(draft.parts.length);
  const a = installed.includes(last.agent) ? last : { agent: installed[0] ?? "claude", model: "" };
  draft.parts.push({ title, instruction, agent: a.agent, model: a.model });
}

function head(t: string) {
  const top = el("div", "dp-head");
  top.append(el("b", "", t), el("span", "set-dim", `  step ${step} of 3`), button("×", () => panel.close(), "set-close"));
  return top;
}

function render() {
  const root = panel.el;
  root.replaceChildren();
  root.append(step === 1 ? goalStep() : step === 2 ? partsStep() : assignStep());
  const first = root.querySelector<HTMLElement>("textarea, input");
  first?.focus();
}

function goalStep(): HTMLElement {
  const box = el("div", "dp-body");
  const ta = el("textarea", "dp-goal");
  ta.rows = 5;
  ta.value = draft.box;
  ta.placeholder = "What should the agents do?  e.g.  Study for the exam: maths, science, history, civics";
  ta.setAttribute("aria-label", "Goal");
  const next = () => {
    draft.box = ta.value;
    const g = parseGoalBox(ta.value);
    if (!g.goal) { note = "Type the goal first."; return render(); }
    draft.goal = g.goal;
    draft.parts = [];
    note = "";
    for (const t of g.parts) addPart(t);
    if (!draft.parts.length) addPart();
    step = 2;
    render();
  };
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); next(); } });
  box.append(head("Dispatch: split a goal across agents"), ta,
    hint("Add the parts after a colon (comma or semicolon between them) or one per line. Enter = next, Shift+Enter = new line."),
    el("div", "dp-note", note), el("div", "dp-foot"));
  box.querySelector(".dp-foot")!.append(button("Next ▸", next));
  return box;
}

function partsStep(): HTMLElement {
  const box = el("div", "dp-body");
  box.append(head(`Parts of: ${draft.goal}`));
  const list = el("div", "dp-parts");
  draft.parts.forEach((p, i) => {
    const row = el("div", "dp-part");
    const t = el("input", "dp-title");
    t.value = p.title;
    t.placeholder = `Part ${i + 1}`;
    t.setAttribute("aria-label", `Part ${i + 1} name`);
    t.addEventListener("input", () => { p.title = t.value; });
    t.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); if (i === draft.parts.length - 1 && !e.shiftKey) { step = 3; render(); } } });
    const ins = el("input", "dp-instr");
    ins.value = p.instruction;
    ins.placeholder = "what to do (optional)";
    ins.setAttribute("aria-label", `Part ${i + 1} instruction`);
    ins.addEventListener("input", () => { p.instruction = ins.value; });
    const move = (d: -1 | 1) => { const j = i + d; if (j < 0 || j >= draft.parts.length) return; [draft.parts[i], draft.parts[j]] = [draft.parts[j], draft.parts[i]]; render(); };
    const tools = el("div", "dp-tools");
    tools.append(button("↑", () => move(-1)), button("↓", () => move(1)), button("✕", () => { if (draft.parts.length > 1) { draft.parts.splice(i, 1); render(); } }));
    row.append(t, ins, tools);
    list.append(row);
  });
  box.append(list);
  const tools = el("div", "dp-foot");
  tools.append(button("+ Add part", () => { addPart(); render(); root().querySelectorAll<HTMLInputElement>(".dp-title").item(draft.parts.length - 1)?.focus(); }));
  // "Suggest parts": a hidden one-shot Claude (no tools); it only fills this list
  const model = el("select", "dp-model");
  for (const m of ["opus", "sonnet", "haiku"]) model.append(new Option(m, m, false, m === draft.plannerModel));
  model.addEventListener("change", () => { draft.plannerModel = model.value; });
  model.setAttribute("aria-label", "Planner model");
  const suggest = button(planning ? "Planning…" : "Suggest parts", async () => {
    if (planning) return;
    planning = true; note = "";
    render();
    try {
      const reply = await invoke<string>("dispatch_plan", { goal: draft.goal, model: draft.plannerModel });
      const got = parsePlan(reply);
      draft.parts = [];
      for (const g of got) addPart(g.title, g.instruction);
    } catch (e) { note = `Suggest parts failed: ${e instanceof Error ? e.message : e}. Your own parts are kept.`; }
    planning = false;
    if (panel.isOpen()) render();
  });
  suggest.disabled = planning || !installed.includes("claude");
  if (!installed.includes("claude")) suggest.title = "Needs Claude Code on PATH";
  tools.append(el("span", "set-dim", " planner: Claude "), model, suggest);
  if (planning) tools.append(button("Cancel", () => { void invoke("dispatch_plan_cancel"); }));
  tools.append(button("◂ Back", () => { step = 1; render(); }), button("Next ▸", () => { draft.parts = draft.parts.filter((p) => p.title.trim()); if (!draft.parts.length) { note = "Add at least one part."; addPart(); return render(); } step = 3; note = ""; render(); }));
  box.append(el("div", "dp-note", note), tools, hint(`${draft.parts.length} of ${MAX_PARTS} parts. You can edit everything before Start.`));
  return box;
}
const root = () => panel.el;


function agentPicker(value: string, set: (v: string) => void, label: string): HTMLSelectElement {
  const sel = el("select", "dp-agent");
  sel.setAttribute("aria-label", label);
  for (const a of DISPATCH_AGENTS.filter((x) => installed.includes(x.id))) sel.append(new Option(a.name, a.id, false, a.id === value));
  if (!sel.options.length) sel.append(new Option("(no agent found on PATH)", ""));
  sel.addEventListener("change", () => set(sel.value));
  return sel;
}

function assignStep(): HTMLElement {
  const box = el("div", "dp-body");
  box.append(head(`Who does what: ${draft.goal}`));
  const rows = el("div", "dp-parts");
  draft.parts.forEach((p, i) => {
    const row = el("div", "dp-part");
    row.append(el("span", "dp-name", p.title),
      agentPicker(p.agent, (v) => { p.agent = v; p.model = ""; render(); }, `${p.title}: agent`),
      modelSelect(p.agent, p.model, (v) => { p.model = v; }, `${p.title}: model`));
    rows.append(row);
    void i;
  });
  box.append(rows);
  // code or no code: required, no default
  const mode = el("div", "dp-mode");
  mode.append(el("b", "", "Does this change code? "));
  for (const [v, t] of [["code", "Code: each part gets its own copy (a git worktree + branch)"], ["nocode", "No code: all share this folder; each writes dispatch/<goal>/<part>.md"]] as const) {
    const lab = el("label", "dp-radio");
    const r = el("input");
    r.type = "radio"; r.name = "dp-mode"; r.checked = draft.mode === v;
    r.addEventListener("change", () => { draft.mode = v; note = ""; });
    lab.append(r, document.createTextNode(" " + t));
    mode.append(lab);
  }
  box.append(mode);
  const opts = el("div", "dp-opts");
  const lay = el("select", "dp-layout");
  lay.setAttribute("aria-label", "Layout");
  lay.append(new Option("Layout: auto", "auto", false, draft.layout === "auto"));
  for (const l of LAYOUTS) lay.append(new Option(l.title, l.id, false, draft.layout === l.id));
  lay.addEventListener("change", () => { draft.layout = lay.value; });
  const nw = el("label", "dp-radio"), nwBox = el("input");
  nwBox.type = "checkbox"; nwBox.checked = draft.newWorkspace;
  nwBox.addEventListener("change", () => { draft.newWorkspace = nwBox.checked; });
  nw.append(nwBox, document.createTextNode(" new workspace named after the goal"));
  const chef = el("label", "dp-radio"), chefBox = el("input");
  chefBox.type = "checkbox"; chefBox.checked = draft.chef;
  chefBox.addEventListener("change", () => { draft.chef = chefBox.checked; render(); });
  chef.append(chefBox, document.createTextNode(" head chef: when all parts are done, start"));
  opts.append(lay, nw, chef);
  if (draft.chef) opts.append(agentPicker(draft.chefAgent, (v) => { draft.chefAgent = v; draft.chefModel = ""; render(); }, "Head chef agent"), modelSelect(draft.chefAgent, draft.chefModel, (v) => { draft.chefModel = v; }, "Head chef model"));
  box.append(opts);
  const warn = el("div", "dp-warn", `This starts ${draft.parts.length} agent${draft.parts.length > 1 ? "s" : ""} at once. Each uses its own plan/quota, so expect about ${draft.parts.length}× the usage of one chat.`);
  box.append(warn);
  const needsHooks = draft.parts.some((p) => p.agent === "claude") || (draft.chef && draft.chefAgent === "claude");
  if (needsHooks) void agentHooked("claude").then((ok) => {
    if (ok || !warn.isConnected) return;
    const row = el("div", "set-dim", "Claude's Muxbird hooks aren't installed, so Muxbird can't tell when Claude is ready. Its parts will wait for you to click \"Send task\" on the board. ");
    const b = button("Install Claude hooks", () => {
      b.disabled = true;
      invoke("agent_hooks", { action: "install", agent: "claude" })
        .then(() => { row.textContent = "Claude hooks installed (a backup of its settings was made). Restart any running Claude to pick them up."; })
        .catch((err) => { row.textContent = `Couldn't install the hooks: ${err}`; });
    });
    row.append(b);
    warn.append(row);
  });
  if (draft.parts.some((p) => p.agent !== "claude")) warn.append(el("div", "set-dim", "Other agents are started for you but never pasted into automatically (a trust or login prompt could take it): click \"Send task\" in the Dispatch window when each shows its prompt."));
  if (draft.parts.some((p) => p.agent === "claude")) void claudeWindow().then((t) => { if (t && warn.isConnected) warn.append(el("div", "", t)); });
  const foot = el("div", "dp-foot");
  const go = button("Start", async () => {
    if (!draft.mode) { note = "Choose Code or No code first."; return render(); }
    go.disabled = true; note = "starting…"; box.querySelector(".dp-note")!.textContent = note;
    try {
      savePicks();
      await startDispatch({ goal: draft.goal, parts: draft.parts, mode: draft.mode, layout: draft.layout, newWorkspace: draft.newWorkspace, cwd: currentCwd(), ...(draft.chef ? { chef: { agent: draft.chefAgent, model: draft.chefModel } } : {}) });
      panel.close(false);
    } catch (e) { note = String(e instanceof Error ? e.message : e); go.disabled = false; box.querySelector(".dp-note")!.textContent = note; box.querySelector(".dp-note")!.classList.add("error"); }
  });
  foot.append(button("◂ Back", () => { step = 2; render(); }), go);
  box.append(el("div", "dp-note", note), foot);
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type !== "radio" && e.target.type !== "checkbox") { e.preventDefault(); go.click(); } });
  return box;
}

/** "Your current Claude 5-hour window has used N tokens" from the usage reader, if it can be had quickly. */
export async function claudeWindow(): Promise<string> {
  try {
    const hist = await invoke<{ rows: Parameters<typeof currentWindow>[0] }>("usage_history");
    const w = currentWindow(hist.rows.filter((r) => r.kind === "claude"), Date.now());
    if (!w) return "";
    const tokens = w.rows.reduce((n, r) => n + r.input + r.output + r.cacheWrite + r.cacheWrite1h + r.cacheRead, 0);
    return `Claude's current 5-hour window: ${tokens.toLocaleString()} tokens used so far, resets in ${countdown(w.end - Date.now())}.`;
  } catch { return ""; }
}

// --- the board ----------------------------------------------------------------------------------------------------

export const LABEL: Record<PartState, string> = { starting: "starting", ready: "ready to send", working: "working", waiting: "needs you", probably: "probably done", done: "done", noresult: "finished without a result", failed: "didn't start" };

/** "Mark done" on a probably-done part: the user confirms; the result file / commit decides done vs without a result. */
export async function markDone(lv: Live, i: number) {
  const p = jobsOf(lv)[i];
  if (!p || p.state !== "probably") return;
  const has = await invoke<boolean>("dispatch_result", { file: p.file ?? null, root: p.root ?? null, branch: p.branch ?? null, base: p.base ?? null }).catch(() => false);
  p.state = has ? "done" : "noresult";
  p.endedAt = Date.now();
  record(has ? "dispatch-part-done" : "dispatch-part-noresult", lv.surfaces[i] ?? lv.chefSurface ?? "", p.title);
  onChange();
}
export const mins = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };


// --- CLI -------------------------------------------------------------------------------------------------------------

export const dispatchStatus = () => live.map((lv) => ({
  id: lv.d.id, goal: lv.d.goal, mode: lv.d.mode, finished: lv.d.announced, summary: summarize(lv.d.parts.map((p) => p.state)), pill: pill(lv.d.parts.map((p) => p.state)),
  parts: lv.d.parts.map((p) => ({ title: p.title, agent: p.agent, model: p.model, state: p.state, result: resultWhere(p) })),
  chef: lv.d.chef ? { agent: lv.d.chef.agent, model: lv.d.chef.model, state: lv.d.chef.part?.state ?? "pending" } : null,
}));

/** `mb dispatch "<goal>" --part "title=agent:model" …` */
export function specFromCli(goal: string, parts: string[], code: boolean | null, chef: string | null, layout: string | null, cwd: string): DispatchSpec {
  if (code === null) throw new Error("say --code or --no-code");
  const split = (v: string) => { const [agent, ...m] = v.split(":"); return { agent: agent.trim(), model: m.join(":").trim() }; };
  const ps = parts.map((x) => { const i = x.indexOf("="); if (i < 1) throw new Error(`--part wants "title=agent:model", got "${x}"`); return { title: x.slice(0, i).trim(), instruction: "", ...split(x.slice(i + 1)) }; });
  for (const p of ps) if (!validModel(p.model)) throw new Error(`bad model name "${p.model}"`);
  return { goal, parts: ps, mode: code ? "code" : "nocode", layout: layout ?? "auto", newWorkspace: true, cwd, ...(chef ? { chef: split(chef) } : {}) };
}

export const clearDispatchPill = (ws: Workspace) => clearStatus(ws, "dispatch");
