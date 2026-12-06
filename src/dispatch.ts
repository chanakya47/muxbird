// Dispatch (1.9.0): one goal, several agents. A keyboard-first dialog (goal → parts → assign), the start (workspace, panes,
// agents, task paste), the watcher that drives the board, and the board itself. The agents' own prompts are never answered.
import { invoke } from "@tauri-apps/api/core";
import "./dispatch.css";
import { allPanes, allSurfaces, type TerminalSurface } from "./panes";
import { cfg } from "./configmodel";
import {
  activeWorkspace, createWorkspace, currentSurface, equalizeWorkspace, focusSurface, locateSurface, newTab, notify, renameSurface, setAgentDoneHook,
  setStatus, clearStatus, splitAt, whenReady, workspaces, type Workspace,
} from "./workspaces";
import { applyLayout } from "./layouts";
import { LAYOUTS } from "./layoutspec";
import { createOverlay, button, h } from "./overlay";
import { logError } from "./log";
import { send as pasteAndEnter } from "./queuerunner";
import { record } from "./activity";
import { countdown, currentWindow } from "./usagehist";
import {
  DISPATCH_AGENTS, FINAL_STATES, MAX_PARTS, allFinished, chefText, chefTarget, effectiveAgent, dispatchTiles, launchCommand, nextPartState, parseGoalBox, parsePlan, pill,
  planDispatches, summarize, taskText, validModel, type DispatchJson, type Mode, type PartJson, type PartState,
} from "./dispatchmodel";

export type DispatchSpec = {
  goal: string; parts: { title: string; instruction: string; agent: string; model: string }[]; mode: Mode;
  layout: string; newWorkspace: boolean; chef?: { agent: string; model: string }; cwd: string;
};

type Live = { d: DispatchJson; wsId: string; surfaces: string[]; chefSurface?: string; sawReady: Map<string, number>; restored?: boolean };
const live: Live[] = [];
const START_TIMEOUT = 60_000, LATE_LIMIT = 10 * 60_000;
let onChange = () => {};
export const onDispatchChange = (fn: () => void) => { onChange = fn; };

const terminalOf = (id: string | undefined): TerminalSurface | null => {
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
  const slug = await invoke<string>("dispatch_slug", { goal: spec.goal });
  const titles = spec.parts.map((p) => p.title.trim());
  let folders: string[] = titles.map(() => spec.cwd);
  let files: string[] = [];
  let branches: string[] = [], root = "", base = "";
  if (spec.mode === "code") { // reuses mb spawn's refusals: not a git repo, uncommitted changes, existing branch
    if (!(await invoke<boolean>("git_available"))) throw new Error("git isn't installed (or not on PATH)");
    const plan = await invoke<{ root: string; base: string; worktrees: { path: string; branch: string }[] }>("spawn_prepare", { cwd: spec.cwd, n, prefix: `dispatch-${slug.slice(0, 20).replace(/-$/, "")}`, base: null });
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
    id: crypto.randomUUID(), goal: spec.goal.trim(), slug, mode: spec.mode, workspace: workspaces.indexOf(ws), announced: false,
    parts: spec.parts.map((p, i): PartJson => ({
      title: titles[i], agent: p.agent, model: p.model, state: initialState(p.agent, claudeHooked), sent: false, sentAt: 0, startedAt: now, endedAt: 0, surface: 0,
      ...(spec.mode === "nocode" ? { file: files[i] } : { branch: branches[i], root, base }),
    })),
    instructions: spec.parts.map((p) => p.instruction),
    ...(spec.chef ? { chef: { agent: spec.chef.agent, model: spec.chef.model } } : {}),
  };
  const lv: Live = { d, wsId: ws.id, surfaces: sfs.map((s) => s.id), sawReady: new Map() };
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

const jobsOf = (lv: Live): PartJson[] => [...lv.d.parts, ...(lv.d.chef?.part ? [lv.d.chef.part] : [])];

function taskFor(lv: Live, i: number): string {
  const { d } = lv;
  if (i >= d.parts.length) return chefText(d.goal, d.mode, d.parts.map((x) => ({ title: x.title, where: resultWhere(x), ok: x.state === "done" })), d.slug);
  const p = d.parts[i];
  return taskText(d.goal, { title: p.title, instruction: d.instructions?.[i] ?? "" }, d.parts.filter((_, j) => j !== i).map((x) => x.title), d.mode, p.file ?? "");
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

const resultWhere = (p: PartJson) => p.file ?? p.branch ?? "";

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
      if (!s || s.exited) { if (!FINAL_STATES.includes(p.state) && !p.sent) { p.state = "failed"; p.endedAt = now; onChange(); } return; }
      if (!p.sent) {
        const key = `${isChef ? "chef" : i}`;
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
    const lv: Live = { d, wsId: ws.id, surfaces: d.parts.map((p) => order[p.surface] ?? ""), sawReady: new Map() };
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

export async function openDispatch() {
  installed = await invoke<string[]>("agents_on_path", { names: DISPATCH_AGENTS.map((a) => a.id) }).catch(() => []);
  step = 1; note = ""; planning = false;
  draft = { ...draft, goal: "", parts: [], mode: "", box: "" };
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

function modelPicker(agent: string, value: string, set: (v: string) => void, label: string): HTMLElement {
  const meta = DISPATCH_AGENTS.find((a) => a.id === agent);
  const wrap = el("span", "dp-modelwrap");
  const input = el("input", "dp-modelin");
  input.value = value;
  input.placeholder = meta?.models.length ? "default" : agent === "agy" || agent === "opencode" ? "(its default)" : "default";
  input.disabled = agent === "agy" || agent === "opencode";
  const id = `dpm-${Math.random().toString(36).slice(2)}`;
  input.setAttribute("list", id);
  input.setAttribute("aria-label", label);
  const dl = document.createElement("datalist");
  dl.id = id;
  for (const m of meta?.models ?? []) dl.append(new Option(m, m));
  input.addEventListener("input", () => set(input.value.trim()));
  wrap.append(input, dl);
  return wrap;
}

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
      modelPicker(p.agent, p.model, (v) => { p.model = v; }, `${p.title}: model`));
    rows.append(row);
    void i;
  });
  box.append(rows);
  // code or no code: required, no default
  const mode = el("div", "dp-mode");
  mode.append(el("b", "", "Does this change code? "));
  for (const [v, t] of [["code", "Code: each part gets its own git worktree + branch"], ["nocode", "No code: all share this folder; each writes dispatch/<goal>/<part>.md"]] as const) {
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
  if (draft.chef) opts.append(agentPicker(draft.chefAgent, (v) => { draft.chefAgent = v; draft.chefModel = ""; render(); }, "Head chef agent"), modelPicker(draft.chefAgent, draft.chefModel, (v) => { draft.chefModel = v; }, "Head chef model"));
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
  if (draft.parts.some((p) => p.agent !== "claude")) warn.append(el("div", "set-dim", "Other agents are started for you but never pasted into automatically (a trust or login prompt could take it): click \"Send task\" on the board when each shows its prompt."));
  if (draft.parts.some((p) => p.agent === "claude")) void claudeWindow().then((t) => { if (t && warn.isConnected) warn.append(el("div", "", t)); });
  const foot = el("div", "dp-foot");
  const go = button("Start", async () => {
    if (!draft.mode) { note = "Choose Code or No code first."; return render(); }
    go.disabled = true; note = "starting…"; box.querySelector(".dp-note")!.textContent = note;
    try {
      const ws = activeWorkspace();
      const cur = ws ? currentSurface(ws) : undefined;
      const cwd = cur?.kind === "terminal" ? cur.cwd : cur?.kind === "diff" ? cur.root : cfg().app.defaultWorkspacePath ?? "";
      savePicks();
      await startDispatch({ goal: draft.goal, parts: draft.parts, mode: draft.mode, layout: draft.layout, newWorkspace: draft.newWorkspace, cwd: cwd ?? "", ...(draft.chef ? { chef: { agent: draft.chefAgent, model: draft.chefModel } } : {}) });
      panel.close(false);
    } catch (e) { note = String(e instanceof Error ? e.message : e); go.disabled = false; box.querySelector(".dp-note")!.textContent = note; box.querySelector(".dp-note")!.classList.add("error"); }
  });
  foot.append(button("◂ Back", () => { step = 2; render(); }), go);
  box.append(el("div", "dp-note", note), foot);
  box.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type !== "radio" && e.target.type !== "checkbox") { e.preventDefault(); go.click(); } });
  return box;
}

/** "Your current Claude 5-hour window has used N tokens" from the usage reader, if it can be had quickly. */
async function claudeWindow(): Promise<string> {
  try {
    const hist = await invoke<{ rows: Parameters<typeof currentWindow>[0] }>("usage_history");
    const w = currentWindow(hist.rows.filter((r) => r.kind === "claude"), Date.now());
    if (!w) return "";
    const tokens = w.rows.reduce((n, r) => n + r.input + r.output + r.cacheWrite + r.cacheWrite1h + r.cacheRead, 0);
    return `Claude's current 5-hour window: ${tokens.toLocaleString()} tokens used so far, resets in ${countdown(w.end - Date.now())}.`;
  } catch { return ""; }
}

// --- the board ----------------------------------------------------------------------------------------------------

const board = createOverlay("dispatch-board", "dispatchpanel", () => clearInterval(boardTimer));
let boardTimer: number | undefined;
const LABEL: Record<PartState, string> = { starting: "starting", ready: "ready to send", working: "working", waiting: "waiting for you", probably: "probably done", done: "done", noresult: "finished without a result", failed: "didn't start" };

/** "Mark done" on a probably-done part: the user confirms; the result file / commit decides done vs without a result. */
async function markDone(lv: Live, i: number) {
  const p = jobsOf(lv)[i];
  if (!p || p.state !== "probably") return;
  const has = await invoke<boolean>("dispatch_result", { file: p.file ?? null, root: p.root ?? null, branch: p.branch ?? null, base: p.base ?? null }).catch(() => false);
  p.state = has ? "done" : "noresult";
  p.endedAt = Date.now();
  record(has ? "dispatch-part-done" : "dispatch-part-noresult", lv.surfaces[i] ?? lv.chefSurface ?? "", p.title);
  onChange();
}
const mins = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`; };

export function openBoard() {
  board.open();
  drawBoard();
  clearInterval(boardTimer); // opened twice must not leave the first timer running
  boardTimer = window.setInterval(() => { if (!(document.activeElement instanceof HTMLInputElement)) drawBoard(); }, 1000);
}

function drawBoard() {
  const r = board.el;
  r.replaceChildren();
  const top = el("div", "dp-head");
  top.append(el("b", "", "Dispatch board"), button("×", () => board.close(), "set-close"));
  r.append(top);
  if (!live.length) r.append(el("div", "dp-note", "No dispatches yet. Start one with Ctrl+Alt+Shift+Space."));
  for (const lv of live) {
    const { d } = lv;
    const card = el("div", "dp-card");
    card.append(el("div", "dp-cardhead", `${d.goal} — ${pill(d.parts.map((p) => p.state))}${d.chef ? ` · head chef: ${d.chef.part ? LABEL[d.chef.part.state] : "after all parts"}` : ""}`));
    const jobs = [...d.parts.map((p, i) => ({ p, sid: lv.surfaces[i] })), ...(d.chef?.part ? [{ p: d.chef.part, sid: lv.chefSurface ?? "" }] : [])];
    if (jobsOf(lv).some((p) => p.state === "ready")) card.append(button("Send all", () => { sendReady(lv); drawBoard(); }));
    for (const [ji, { p, sid }] of jobs.entries()) {
      const row = el("div", "dp-brow");
      const s = terminalOf(sid);
      const state = s && !FINAL_STATES.includes(p.state) && s.agent?.state === "waiting" && p.sent ? "waiting" : p.state;
      const t = mins((p.endedAt || Date.now()) - p.startedAt);
      row.append(el("span", "dp-name", p.title), el("span", "set-dim", `${p.agent}${p.model ? `:${p.model}` : ""}`), el("span", `dp-state dp-${state}`, LABEL[state]), el("span", "set-dim", t), el("span", "set-dim dp-where", resultWhere(p)));
      const jump = button("Jump", () => { board.close(false); focusSurface(sid); });
      jump.disabled = !s;
      if (p.state === "ready") row.append(button("Send task", () => { sendReady(lv, ji); drawBoard(); }));
      if (p.state === "probably") row.append(button("Mark done", () => { void markDone(lv, ji); }));
      row.append(jump);
      card.append(row);
    }
    if (d.announced) card.append(el("div", "set-dim", `Finished: ${summarize(d.parts.map((p) => p.state))}`));
    r.append(card);
  }
}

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
