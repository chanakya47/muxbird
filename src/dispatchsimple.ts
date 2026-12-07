// The simple Dispatch box (1.10.0): a goal, a few agent chips, Start. A cheap planner call splits the goal (one part per agent) and writes
// a short shared plan; a one-glance preview comes before anything starts. No git words on this path (they live under Customize / Details).
import { invoke } from "@tauri-apps/api/core";
import { createOverlay, button, h } from "./overlay";
import { modelSelect } from "./agentmodels";
import { DISPATCH_AGENTS, MAX_PARTS, assignParts, autoMode, fallbackParts, parseGoalBox, parsePlanned, type Chip, type Mode, type Part } from "./dispatchmodel";
import { claudeWindow, currentCwd, installedAgents, openCustomize, startDispatch } from "./dispatch";

const CHIPS = "muxbird.dispatch.chips"; // the last set of agents
const PLANNERS = ["haiku", "sonnet"]; // cheap first; then no AI (the user's own parts)
let gen = 0; // bumped when the box closes or opens: a planner answer from an older box is ignored (run 23b Q9)
const panel = createOverlay("dispatch-simple", "dispatchpanel", () => { gen++; void invoke("dispatch_plan_cancel").catch(() => {}); });

let installed: string[] = [];
let chips: Chip[] = [];
let box = "", note = "", noteError = false;
let busy = false;
let plan: { goal: string; parts: Part[]; plan: string; mode: Mode; repo: string; editing: boolean; showPlan: boolean } | null = null;

const agentName = (id: string) => DISPATCH_AGENTS.find((a) => a.id === id)?.name ?? id;
const loadChips = (): Chip[] => {
  try {
    const v = JSON.parse(localStorage.getItem(CHIPS) ?? "[]");
    const ok = (Array.isArray(v) ? v : []).filter((c) => c && typeof c.agent === "string" && typeof c.model === "string" && installed.includes(c.agent)).slice(0, MAX_PARTS);
    if (ok.length) return ok;
  } catch { /* corrupt: defaults */ }
  const first = installed.includes("claude") ? { agent: "claude", model: "sonnet" } : { agent: installed[0] ?? "claude", model: "" };
  return [first];
};
const saveChips = () => { try { localStorage.setItem(CHIPS, JSON.stringify(chips)); } catch { /* storage full or blocked */ } };

export async function openDispatch() {
  gen++;
  installed = await installedAgents();
  chips = loadChips();
  note = ""; noteError = false; busy = false; plan = null;
  panel.open();
  draw();
}

function say(t: string, error = false) { note = t; noteError = error; }

function head(title: string) {
  const top = h("div", "dp-head");
  top.append(h("b", "", title), button("×", () => panel.close(), "set-close"));
  return top;
}

function draw() {
  const root = panel.el;
  root.replaceChildren(plan ? previewView() : boxView());
  root.querySelector<HTMLElement>("textarea, .dp-primary")?.focus();
}

// --- the box ------------------------------------------------------------------------------------------------------

function chipRow(): HTMLElement {
  const row = h("div", "dp-chips");
  chips.forEach((c, i) => {
    const chip = h("span", "dp-chip");
    const sel = h("select", "dp-agent");
    sel.setAttribute("aria-label", `Agent ${i + 1}`);
    for (const a of DISPATCH_AGENTS.filter((x) => installed.includes(x.id))) sel.append(new Option(a.name, a.id, false, a.id === c.agent));
    if (!sel.options.length) sel.append(new Option("(no agent found)", ""));
    sel.addEventListener("change", () => { c.agent = sel.value; c.model = ""; saveChips(); draw(); });
    chip.append(sel, modelSelect(c.agent, c.model, (v) => { c.model = v; saveChips(); }, `Agent ${i + 1} model`));
    if (chips.length > 1) chip.append(button("✕", () => { chips.splice(i, 1); saveChips(); draw(); }, "dp-chipx"));
    row.append(chip);
  });
  if (chips.length < MAX_PARTS) {
    const add = button("+", () => {
      const next = DISPATCH_AGENTS.find((a) => installed.includes(a.id) && !chips.some((c) => c.agent === a.id)) ?? DISPATCH_AGENTS.find((a) => installed.includes(a.id));
      if (next) { chips.push({ agent: next.id, model: "" }); saveChips(); draw(); }
    }, "set-btn dp-add");
    add.title = "Add another agent";
    add.setAttribute("aria-label", "Add another agent");
    row.append(add);
  }
  return row;
}

function boxView(): HTMLElement {
  const root = h("div", "dp-body");
  const ta = h("textarea", "dp-goal");
  ta.rows = 4;
  ta.value = box;
  ta.placeholder = "Describe what you want. Muxbird splits it between your agents.";
  ta.setAttribute("aria-label", "What do you want?");
  ta.addEventListener("input", () => { box = ta.value; });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void start(); } });
  const foot = h("div", "dp-foot");
  const link = h("a", "dwin-link", "Customize");
  link.addEventListener("click", () => { const b = box; panel.close(false); void openCustomize(b); });
  const go = button(busy ? "Planning…" : "Start", () => { void start(); }, "set-btn dp-primary");
  go.disabled = busy;
  foot.append(link);
  if (busy) foot.append(button("Cancel", () => { void invoke("dispatch_plan_cancel").catch(() => {}); }));
  foot.append(go);
  root.append(head("Dispatch"), ta, h("div", "set-dim dp-hint", "Pick the agents below; each gets one part. Enter = Start, Shift+Enter = new line."), chipRow(), h("div", `dp-note${noteError ? " error" : ""}`, note), foot);
  return root;
}

/** Start: split the goal (planner), pick code / no code, show the preview. */
async function start() {
  if (busy) return;
  const g0 = parseGoalBox(box);
  // one "part" after a colon is just a longer sentence ("Build a timer: with start and pause"): keep it in the goal
  const g = g0.parts.length === 1 ? { goal: `${g0.goal}: ${g0.parts[0]}`, parts: [] as string[] } : g0;
  if (!g.goal) { say("Type what you want first.", true); return draw(); }
  if (!chips.length || !installed.includes(chips[0].agent)) { say("No agent was found on this PC. Install one (for example Claude Code) first.", true); return draw(); }
  busy = true; say("Planning…"); draw();
  const my = gen, stale = () => my !== gen;
  try {
    const cwd = currentCwd();
    if (!cwd) throw new Error("Open this from a terminal inside the folder the agents should work in.");
    let parts: Part[] | null = null, sharedPlan = "";
    const named = g.parts.length ? g.parts.map((title) => ({ title, instruction: "" })) : null;
    const n = named ? named.length : chips.length;
    if (!named && n === 1) parts = [{ title: g.goal.slice(0, 40), instruction: g.goal }]; // one agent: nothing to split, no AI call
    else if (installed.includes("claude")) {
      let why = "";
      for (const model of PLANNERS) {
        try {
          const got = parsePlanned(await invoke<string>("dispatch_plan", { goal: g.goal, model, n, parts: named?.map((p) => p.title) ?? null }));
          sharedPlan = got.plan;
          parts = named ? named.map((p, i) => ({ title: p.title, instruction: got.parts[i]?.instruction ?? "" })) : got.parts.slice(0, n);
          break;
        } catch (e) { if (stale()) return; why = e instanceof Error ? e.message : String(e); if (why === "cancelled" || /longer than/.test(why)) break; } // a time-out means no connection: a second model would only wait again
      }
      if (stale()) return;
      if (!parts && why === "cancelled") { busy = false; say(""); return draw(); }
      if (!parts) parts = named ?? fallbackParts(box);
      if (!parts) { busy = false; say(`Muxbird couldn't plan this just now (${why || "no answer"}). Write the parts one per line under the goal, then press Start again.`, true); return draw(); }
    } else {
      parts = named ?? fallbackParts(box);
      if (!parts) { busy = false; say("Planning needs Claude Code, which wasn't found. Write the parts one per line under the goal, then press Start again.", true); return draw(); }
    }
    const repo = await invoke<{ state: string }>("git_state", { cwd }).then((r) => r.state).catch(() => "none");
    if (stale()) return;
    plan = { goal: g.goal, parts, plan: sharedPlan, mode: autoMode(repo), repo, editing: false, showPlan: false };
    busy = false; say("");
  } catch (e) { if (stale()) return; busy = false; say(e instanceof Error ? e.message : String(e), true); }
  draw();
}

// --- the preview ------------------------------------------------------------------------------------------------------

function previewView(): HTMLElement {
  const p = plan!;
  const root = h("div", "dp-body");
  root.append(head("Here's the plan"));
  const assigned = assignParts(p.parts, chips);
  const list = h("div", "dp-parts");
  assigned.forEach((a, i) => {
    const row = h("div", "dp-part");
    if (p.editing) {
      const t = h("input", "dp-title");
      t.value = a.title;
      t.setAttribute("aria-label", `Part ${i + 1} name`);
      t.addEventListener("input", () => { p.parts[i].title = t.value; });
      const sel = h("select", "dp-agent");
      sel.setAttribute("aria-label", `Part ${i + 1} agent`);
      for (const x of DISPATCH_AGENTS.filter((x) => installed.includes(x.id))) sel.append(new Option(x.name, x.id, false, x.id === a.agent));
      sel.addEventListener("change", () => { chips[i % chips.length] = { agent: sel.value, model: "" }; saveChips(); draw(); });
      row.append(t, sel, modelSelect(a.agent, a.model, (v) => { chips[i % chips.length].model = v; saveChips(); }, `Part ${i + 1} model`));
    } else row.append(h("span", "dp-name", a.title), h("span", "set-dim", `→ ${agentName(a.agent)}${a.model ? ` · ${a.model}` : ""}`));
    list.append(row);
  });
  root.append(list);
  root.append(h("div", "dp-mode", p.mode === "code" ? "Each agent works on its own copy; you combine them at the end." : "All agents work in this folder."));
  if (p.mode === "nocode" && p.repo !== "ok") root.append(repoOffer(p.repo));
  if (p.plan) {
    const t = h("a", "dwin-link", p.showPlan ? "Hide the shared plan" : "Show the shared plan");
    t.addEventListener("click", () => { p.showPlan = !p.showPlan; draw(); });
    root.append(t);
    if (p.showPlan) root.append(h("pre", "dwin-details", p.plan));
  }
  const warn = h("div", "dp-warn", `This starts ${assigned.length} agent${assigned.length > 1 ? "s" : ""} at once. Each uses its own plan, so expect about ${assigned.length}× the usage of one chat.`);
  root.append(warn);
  if (assigned.some((a) => a.agent === "claude")) void claudeWindow().then((t) => { if (t && warn.isConnected) warn.append(h("div", "", t)); });
  const foot = h("div", "dp-foot");
  const go = button("Go", () => { void goNow(go); }, "set-btn dp-primary");
  foot.append(button("◂ Back", () => { plan = null; say(""); draw(); }), button(p.editing ? "Done editing" : "Edit", () => { p.editing = !p.editing; draw(); }), go);
  root.append(h("div", `dp-note${noteError ? " error" : ""}`, note), foot);
  return root;
}

/** The folder isn't a project Muxbird can give each agent its own copy of: say so, offer to make it one (shows what it runs). */
function repoOffer(repo: string): HTMLElement {
  const row = h("div", "dp-offer");
  const first = repo === "nocommits";
  row.append(h("span", "set-dim", first ? "This project has nothing saved in it yet, so the agents can't each get their own copy. " : "To give each agent its own copy, this folder needs to be a project of its own (nothing outside it is touched). "));
  const b = button(first ? "Save a first version" : "Make this folder a project", async () => {
    b.disabled = true;
    try {
      await invoke("git_make_repo", { cwd: currentCwd() });
      plan!.mode = "code"; plan!.repo = "ok"; say("");
    } catch (e) { say(`Couldn't do that: ${e instanceof Error ? e.message : e}`, true); }
    draw();
  }, "set-btn");
  b.title = first ? "Runs: git add -A, then git commit -m \"First commit\"" : "Runs: git init, git add -A, then git commit -m \"First commit\"";
  row.append(b);
  return row;
}

async function goNow(go: HTMLButtonElement) {
  const p = plan!;
  go.disabled = true; say("Starting…"); noteError = false;
  panel.el.querySelector(".dp-note")!.textContent = note;
  try {
    const parts = assignParts(p.parts.filter((x) => x.title.trim()), chips);
    if (!parts.length) throw new Error("Add a name for at least one part.");
    await startDispatch({ goal: p.goal, parts, mode: p.mode, layout: "auto", newWorkspace: true, cwd: currentCwd(), plan: p.plan });
    box = ""; // started: the next Dispatch begins with an empty box (Run 22: the old goal stayed and got new text appended)
    panel.close(false);
  } catch (e) {
    say(e instanceof Error ? e.message : String(e), true);
    go.disabled = false;
    draw();
  }
}
