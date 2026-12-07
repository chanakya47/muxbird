// Dispatch (1.9.0): split one goal across agents. The pure parts (no DOM, no Tauri): parsing the goal box, the task text,
// the launch commands, the layout, and the board's state rules. Self-checked by src/dispatchmodel.test.ts.
import { tilePlan } from "./spawncmd.ts"; // .ts: this module also runs under node (self-check)

export const MAX_PARTS = 8;

/** What Dispatch can start: id = Muxbird's agent kind; models = quick picks (anything else can be typed). */
export const DISPATCH_AGENTS: { id: string; name: string; models: string[] }[] = [
  { id: "claude", name: "Claude Code", models: ["opus", "sonnet", "haiku"] }, // aliases `claude --model` accepts; fallback list
  { id: "codex", name: "Codex", models: [] },
  { id: "agy", name: "Antigravity", models: [] },
  { id: "opencode", name: "OpenCode", models: [] },
  { id: "gemini", name: "Gemini CLI", models: [] },
  { id: "qwen", name: "Qwen Code", models: [] },
];

/** A model name goes into a command line: letters, digits and . _ - [ ] only. */
export const validModel = (m: string) => m === "" || /^[A-Za-z0-9._\-[\]/:]{1,60}$/.test(m);

/** The command typed into the new terminal. `model` empty = the agent's default. Null = unknown agent / bad model. */
export function launchCommand(agent: string, model: string): string | null {
  if (!validModel(model) || !DISPATCH_AGENTS.some((a) => a.id === agent)) return null;
  if (!model) return agent;
  if (agent === "claude") return `claude --model ${model}`;
  if (agent === "codex" || agent === "gemini" || agent === "qwen") return `${agent} -m ${model}`;
  return agent === "opencode" ? `opencode -m ${model}` : `${agent} --model ${model}`; // agy: --model, opencode: -m provider/model (both from their --help)
}

export type Part = { title: string; instruction: string };

const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();

/** The goal box: "Goal: a, b; c" or "Goal\npart\npart". Returns the goal and the parts typed after it (≤ 8). */
export function parseGoalBox(text: string): { goal: string; parts: string[] } {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  while (lines.length && !lines[0]) lines.shift();
  if (!lines.length) return { goal: "", parts: [] };
  const first = lines[0];
  const colon = first.indexOf(":");
  let goal = first;
  let rest: string[] = lines.slice(1);
  if (colon > 0 && colon < first.length - 1) {
    goal = first.slice(0, colon);
    rest = [first.slice(colon + 1), ...rest];
  } else if (colon > 0) goal = first.slice(0, colon); // "Goal:" and nothing after it
  const parts = rest.flatMap((l) => l.split(/[,;]/)).map(clean).filter(Boolean);
  return { goal: clean(goal), parts: parts.slice(0, MAX_PARTS) };
}

/** What the planner returned → parts. Accepts the CLI's JSON envelope ({"result": "..."}), a fenced block, or a bare array. */
export function parsePlan(reply: string): Part[] {
  let text = reply.trim();
  try {
    const env = JSON.parse(text);
    if (env && typeof env === "object" && !Array.isArray(env) && typeof env.result === "string") text = env.result.trim();
  } catch { /* not an envelope */ }
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fence) text = fence[1].trim();
  const a = text.indexOf("["), b = text.lastIndexOf("]");
  if (a < 0 || b <= a) throw new Error("the planner's reply had no list of parts");
  const arr: unknown = JSON.parse(text.slice(a, b + 1));
  if (!Array.isArray(arr)) throw new Error("the planner's reply was not a list");
  const parts = arr.flatMap((x) => {
    const o = x && typeof x === "object" ? (x as Record<string, unknown>) : {};
    const title = typeof o.title === "string" ? clean(o.title).slice(0, 60) : "";
    const instruction = typeof o.instruction === "string" ? o.instruction.replace(/\u0000/g, "").trim().slice(0, 2000) : "";
    return title ? [{ title, instruction }] : [];
  }).slice(0, MAX_PARTS);
  if (!parts.length) throw new Error("the planner's reply had no usable parts");
  return parts;
}

export type Mode = "code" | "nocode";

const isRec = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);

/** The simple box's planner reply: {"plan": "...", "parts": [...]} (or just the array, as the detailed view's Suggest parts returns). */
export function parsePlanned(reply: string): { plan: string; parts: Part[] } {
  let text = reply.trim();
  try {
    const env = JSON.parse(text);
    if (isRec(env) && typeof env.result === "string") text = env.result.trim();
  } catch { /* not an envelope */ }
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  if (fence) text = fence[1].trim();
  const a = text.indexOf("{"), b = text.lastIndexOf("}");
  if (a >= 0 && b > a) {
    try {
      const o: unknown = JSON.parse(text.slice(a, b + 1));
      if (isRec(o) && Array.isArray(o.parts)) return { plan: typeof o.plan === "string" ? o.plan.replace(/\u0000/g, "").trim().slice(0, 4000) : "", parts: parsePlan(JSON.stringify(o.parts)) };
    } catch { /* fall through to a bare array */ }
  }
  return { plan: "", parts: parsePlan(text) };
}

/** Code only when the workspace folder ITSELF is a git project with a commit (never a parent repo). */
export const autoMode = (repoState: string): Mode => (repoState === "ok" ? "code" : "nocode");

export type Chip = { agent: string; model: string };

/** One part per agent chip (the planner makes exactly that many). Parts the user already named win: chips are reused in order. */
export function assignParts(parts: Part[], chips: Chip[]): { title: string; instruction: string; agent: string; model: string }[] {
  if (!chips.length) return [];
  return parts.slice(0, MAX_PARTS).map((p, i) => ({ ...p, ...chips[i % chips.length] }));
}

/** No planner (offline, quota, bad reply): the goal's own comma/line parts, or null = ask the user for one part per line. */
export function fallbackParts(box: string): Part[] | null {
  const g = parseGoalBox(box);
  return g.parts.length ? g.parts.map((title) => ({ title, instruction: "" })) : null;
}

/** What the combine stopped on, in plain words: which parts changed the same file(s). */
export function conflictMessage(files: string[], touched: { title: string; files: string[] }[]): string {
  if (!files.length) return "Muxbird couldn't combine these parts.";
  const who = (f: string) => touched.filter((t) => t.files.includes(f)).map((t) => t.title);
  const shown = files.slice(0, 3).map((f) => { const w = who(f); return w.length > 1 ? `${f} (changed by ${w.join(" and ")})` : f; });
  return `These parts changed the same file, so Muxbird stopped: ${shown.join(", ")}${files.length > 3 ? ` and ${files.length - 3} more` : ""}. Nothing was overwritten.`;
}

/** The text pasted into an agent. `target` = the result file (no code) or empty (code: commit on its branch). */
export function taskText(goal: string, part: Part, others: string[], mode: Mode, target: string, plan = ""): string {
  const lines = [`Shared goal: ${goal}`];
  if (plan.trim()) lines.push(`Shared plan (all agents use these names):\n${plan.trim()}`);
  lines.push(`Your part: ${part.title}`);
  if (part.instruction.trim()) lines.push(part.instruction.trim());
  lines.push(`Work only on your part.${others.length ? ` Other agents handle: ${others.join(", ")}.` : ""}`);
  lines.push(mode === "nocode" ? `Write your final result to ${target}` : "Commit your work on your branch when done.");
  return lines.join("\n");
}

/** What the head chef is told when every part is finished. */
export function chefText(goal: string, mode: Mode, items: { title: string; where: string; ok: boolean }[], slug: string): string {
  const list = items.map((i) => `- ${i.title}: ${i.where}${i.ok ? "" : " (finished without a result)"}`).join("\n");
  const last = mode === "nocode" ? `Combine these into one final result in dispatch/${slug}/FINAL.md` : `Merge these branches into a new branch dispatch/${slug}/final and resolve conflicts carefully; do not push`;
  return `Shared goal: ${goal}\nThe parts are finished:\n${list}\n${last}`;
}

/** How the new workspace is tiled: [pane to split, direction]. 1–2 side by side, 3 = 1+2, 4 = 2×2, 5–6 = 3×2, 7–8 = 4×2. */
export function dispatchTiles(n: number): [number, "row" | "col"][] {
  return n === 3 ? [[0, "row"], [1, "col"]] : tilePlan(n);
}

/** Where the head chef's result lands, so the board can tell "done" from "finished without a result" (run 20: it was always the latter). */
export function chefTarget(mode: Mode, slug: string, first: { file?: string; root?: string; base?: string }): { file?: string; root?: string; base?: string; branch?: string } {
  if (mode === "nocode") return first.file ? { file: first.file.replace(/[^\\/]*$/, "FINAL.md") } : {};
  return { root: first.root, base: first.base, branch: `dispatch/${slug}/final` };
}

// --- the board ---------------------------------------------------------------------------------------------

/** "ready" = the agent is started but nothing is pasted for the user (no reliable ready signal): the user clicks Send task.
 *  "probably" = the agent went quiet without its own hook saying it stopped: probably done, never counted as done. */
export type PartState = "starting" | "ready" | "working" | "waiting" | "probably" | "done" | "noresult" | "failed";
export const FINAL_STATES: PartState[] = ["done", "noresult", "failed"];

/** The live state of a part from the agent's own state. `sent` = the task has been pasted. A weaker source never marks "done". */
export function nextPartState(cur: PartState, sent: boolean, agent: { state: string; since: number; source: string } | null, sentAt: number, hasResult: boolean): PartState {
  if (FINAL_STATES.includes(cur)) return cur;
  if (!sent) return cur === "ready" ? "ready" : "starting";
  if (!agent) return cur === "waiting" ? "working" : cur;
  if (agent.state === "waiting") return "waiting";
  if (agent.state === "done" && agent.since > sentAt) return agent.source !== "hook" ? "probably" : hasResult ? "done" : "noresult"; // the agent stopped after our task went in
  return "working";
}

/** Is the agent asking the user a folder-trust / login question? (Run 22: Claude and Codex always ask in a fresh worktree; the part must
 *  say "needs you", never "ready" or "didn't start", and nothing may be pasted into the question.) Looks at the last lines of the screen. */
export function needsAnswer(screen: string): boolean {
  const tail = screen.split("\n").slice(-30).join("\n");
  return /quick safety check|trust this folder|do you trust|trust and continue|yes, i trust|sign in to|log ?in to continue|press enter to (log|sign)/i.test(tail);
}

type AgentView = { state: string; since: number; source: string };
/** A Stop hook's "done" can last under 100 ms before a title update replaces it (Claude's prompt suggestion), so a polling
 *  watcher misses it: the first "done" after the task went in is remembered and wins unless the agent is waiting on a prompt. */
export function effectiveAgent(cur: AgentView | null, latched: AgentView | undefined, sentAt: number): AgentView | null {
  if (!latched || latched.since <= sentAt || cur?.state === "waiting") return cur;
  return cur?.state === "done" ? cur : latched;
}

export const summarize = (states: PartState[]) => {
  const done = states.filter((s) => s === "done").length, none = states.filter((s) => s === "noresult").length, bad = states.filter((s) => s === "failed").length;
  return `${done} done${none ? `, ${none} without result` : ""}${bad ? `, ${bad} didn't start` : ""}`;
};

/** Everything has an end state. */
export const allFinished = (states: PartState[]) => states.length > 0 && states.every((s) => FINAL_STATES.includes(s));

/** Only parts that are really done count (3 parts that all failed is "0/3 done", not "3/3"). */
export const pill = (states: PartState[]) => `⇶ ${states.filter((s) => s === "done").length}/${states.length} done`;

// --- what the session keeps of a dispatch --------------------------------------------------------------------

export type PartJson = {
  title: string; agent: string; model: string; state: PartState; sent: boolean; sentAt: number; startedAt: number; endedAt: number;
  file?: string; branch?: string; root?: string; base?: string; folder?: string; surface: number; // surface = index in the workspace's surfaces
};
export type DispatchJson = { id: string; goal: string; plan?: string; slug: string; mode: Mode; workspace: number; parts: PartJson[]; instructions?: string[]; chef?: { agent: string; model: string; part?: PartJson }; announced: boolean };

const isObj = (x: unknown): x is Record<string, any> => typeof x === "object" && x !== null && !Array.isArray(x);
const sNum = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
const sStr = (x: unknown, d = "") => (typeof x === "string" ? x.slice(0, 2000) : d);

function planPart(p: Record<string, any>): PartJson {
  return {
    title: sStr(p.title, "part"), agent: sStr(p.agent), model: validModel(sStr(p.model)) ? sStr(p.model) : "",
    state: (["starting", "ready", "working", "waiting", "probably", "done", "noresult", "failed"] as string[]).includes(p.state) ? p.state : "failed",
    sent: p.sent === true, sentAt: sNum(p.sentAt), startedAt: sNum(p.startedAt), endedAt: sNum(p.endedAt), surface: Math.max(0, Math.trunc(sNum(p.surface))),
    ...(typeof p.file === "string" ? { file: p.file } : {}), ...(typeof p.branch === "string" ? { branch: p.branch } : {}),
    ...(typeof p.root === "string" ? { root: p.root } : {}), ...(typeof p.base === "string" ? { base: p.base } : {}), ...(typeof p.folder === "string" ? { folder: p.folder } : {}),
  };
}

/** Bad or foreign data is dropped, never thrown on. */
export function planDispatches(x: unknown, workspaces: number): DispatchJson[] {
  if (!Array.isArray(x)) return [];
  return x.filter(isObj).slice(0, 20).flatMap((d) => {
    const parts = (Array.isArray(d.parts) ? d.parts : []).filter(isObj).slice(0, MAX_PARTS).map(planPart);
    const ws = Math.trunc(sNum(d.workspace));
    if (!parts.length || ws < 0 || ws >= workspaces) return [];
    const chef = isObj(d.chef) && validModel(sStr(d.chef.model)) ? { agent: sStr(d.chef.agent), model: sStr(d.chef.model), ...(isObj(d.chef.part) ? { part: planPart(d.chef.part) } : {}) } : undefined;
    const instructions = Array.isArray(d.instructions) ? d.instructions.slice(0, MAX_PARTS).map((x: unknown) => sStr(x)) : undefined;
    return [{ id: sStr(d.id, "d"), goal: sStr(d.goal), ...(typeof d.plan === "string" ? { plan: d.plan.slice(0, 4000) } : {}), slug: sStr(d.slug, "goal"), mode: d.mode === "code" ? "code" : "nocode", workspace: ws, parts, ...(instructions ? { instructions } : {}), ...(chef ? { chef } : {}), announced: d.announced === true } satisfies DispatchJson];
  });
}

/** The page to open after combining: the first index.html among the changed files (it may sit in a sub-folder the plan chose). */
export const findPage = (files: string[]): string | undefined => files.find((f) => /(^|\/)index\.html$/i.test(f));

/** The k-th try of a dispatch name: the slug itself, then "...-2", "...-3" (kept inside the 20 characters the branch prefix allows). */
export const uniqueSlug = (slug: string, k: number): string => (k <= 1 ? slug : `${slug.slice(0, 20 - String(k).length - 1).replace(/-$/, "")}-${k}`);

/** file:///C:/My%20App/index.html for the built-in browser. Each name is encoded on its own: encodeURI left `#` and `?`
 *  alone, so a folder called "C# stuff" cut the address short (Run 23). The drive's colon stays. */
export const fileUrl = (path: string) =>
  "file:///" + path.replace(/\\/g, "/").split("/").map((p, i) => (i === 0 && /^[A-Za-z]:$/.test(p) ? p : encodeURIComponent(p))).join("/");
