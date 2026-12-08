// Coding agents running in terminals: which ones Muxbird knows (BUILD_LOG 12.1), their state and how to resume
// them. Pure (no DOM, no Tauri): covered by src/agents.test.ts.

export const AGENT_KINDS = ["claude", "codex", "gemini", "qwen", "aider", "copilot", "cursor", "opencode", "amp", "goose", "agy", "hermes"] as const;
export type AgentKind = (typeof AGENT_KINDS)[number];
export type AgentState = "working" | "waiting" | "done" | "idle";
/** Where the state came from, best first: the agent's own hook, a terminal notification (OSC 9/777/99), Claude's
 *  spinner title, output activity, or just "the process is there". */
export type StateSource = "hook" | "osc" | "title" | "activity" | "process";
export type Agent = {
  kind: AgentKind; state: AgentState; since: number; source: StateSource; sessionId?: string; cwd?: string;
  hook?: { state: AgentState; since: number; promptAt?: number }; // what the agent's own hooks last said; titles and output never change it
};

/** Name, one-letter mark (tab label) and resume command per agent; null = no documented way to resume. */
export const AGENT_INFO: Record<AgentKind, { name: string; letter: string; resume: (sessionId?: string) => string | null }> = {
  claude: { name: "Claude Code", letter: "C", resume: (id) => (id ? `claude --resume ${id}` : "claude --continue") },
  codex: { name: "Codex", letter: "X", resume: () => "codex resume --last" }, // the latest session of this folder
  gemini: { name: "Gemini CLI", letter: "G", resume: () => "gemini --resume latest" },
  qwen: { name: "Qwen Code", letter: "Q", resume: () => "qwen --continue" },
  aider: { name: "Aider", letter: "A", resume: () => "aider --restore-chat-history" },
  copilot: { name: "Copilot CLI", letter: "P", resume: () => "copilot --continue" },
  cursor: { name: "Cursor CLI", letter: "U", resume: () => "cursor-agent --continue" },
  opencode: { name: "OpenCode", letter: "O", resume: () => null },
  amp: { name: "Amp", letter: "M", resume: () => null }, // needs a thread id Muxbird can't know
  goose: { name: "Goose", letter: "S", resume: () => "goose session -r" },
  agy: { name: "Antigravity CLI", letter: "Y", resume: (id) => (id ? `agy --conversation ${id}` : "agy --continue") },
  hermes: { name: "Hermes Agent", letter: "H", resume: (id) => (id ? `hermes --resume ${id}` : "hermes --continue") },
};

export const isAgentKind = (k: unknown): k is AgentKind => typeof k === "string" && (AGENT_KINDS as readonly string[]).includes(k);

const RANK: Record<StateSource, number> = { hook: 4, osc: 3, title: 2, activity: 1, process: 0 };

export type AgentEvent =
  | { type: "process"; kind: AgentKind | null } // the process tree poll (null = no agent under that shell any more)
  | { type: "hook"; kind: AgentKind; event: string; sessionId?: string; cwd?: string }
  | { type: "osc" } // a terminal notification from the agent
  | { type: "title"; working: boolean } // Claude's title: a spinner glyph = working, ✳ = not
  | { type: "activity"; working: boolean }; // output in the last 3 s / quiet again

/** The agent after an event. A weaker source may always say "working" (the agent is visibly busy), but can't turn
 *  a stronger source's waiting/done back into something else. */
export function nextAgent(a: Agent | null, e: AgentEvent, now: number): Agent | null {
  const set = (state: AgentState, source: StateSource, base: Agent): Agent =>
    base.state === state && base.source === source && base.hook === a?.hook ? base : { ...base, state, source, since: base.state === state ? base.since : now };
  switch (e.type) {
    case "process":
      if (!e.kind) return null; // gone: quit normally or crashed, nothing to resume
      return a && a.kind === e.kind ? a : { kind: e.kind, state: "idle", since: now, source: "process" };
    case "hook": {
      const base: Agent = a && a.kind === e.kind ? a : { kind: e.kind, state: "idle", since: now, source: "process" };
      const withId = { ...base, sessionId: e.sessionId ?? base.sessionId, cwd: e.cwd ?? base.cwd };
      if (e.event === "session-end") return null;
      const state: AgentState | null =
        e.event === "prompt" || e.event === "working" ? "working" : e.event === "notification" || e.event === "waiting" ? "waiting"
        : e.event === "stop" ? "done" : e.event === "session-start" ? "idle" : null;
      if (!state) return withId;
      const promptAt = state === "working" ? now : base.hook?.promptAt; // when the last prompt went in
      const hook = base.hook?.state === state ? base.hook : { state, since: now, ...(promptAt === undefined ? {} : { promptAt }) };
      return set(state, "hook", { ...withId, hook });
    }
    case "osc":
      return a ? set("waiting", "osc", a) : null;
    case "title":
    case "activity": {
      if (!a) return null;
      if (e.working) return set("working", e.type, a);
      // quiet / not spinning: only ends a "working" that a source this weak (or weaker) had set
      if (a.state !== "working" || RANK[a.source] > RANK[e.type]) return a;
      return set(a.kind === "claude" && e.type === "title" ? "idle" : "done", e.type, a);
    }
  }
}

/** Sort order in the navigator and for Ctrl+Shift+U: waiting first, then working, done, idle. */
export const STATE_ORDER: Record<AgentState, number> = { waiting: 0, working: 1, done: 2, idle: 3 };

/** "3m", "1h 5m", "40s" for "waiting for …". */
export function since(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** Claude's title glyph: ✳ = idle; another glyph (the spinner) = working; null = not a Claude-style title. */
export function titleWorking(title: string): boolean | null {
  const m = /^([✳✻✶✽✢·◐-◓⠀-⣿*])\s/.exec(title);
  return m ? m[1] !== "✳" : null;
}

type HookCand = { id: string; kind: string; exited: boolean; cwd: string; agent?: { kind: string; sessionId?: string; cwd?: string } | null; job?: { session?: string } };
const norm = (p?: string) => (p ?? "").replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
const near = (a: string, b: string) => !!a && !!b && (a === b || a.startsWith(b + "\\") || b.startsWith(a + "\\"));

/** The terminal a hook really belongs to. `mb` knows only MUXBIRD_SURFACE_ID, but a chat run by Claude's background
 *  service (agents view / `claude attach`) inherits that of the terminal which STARTED the service, so hooks of
 *  several workspaces arrive with one workspace's id. The hook's own session id and folder say where it belongs:
 *  1. the terminal already running that session; 2. else the caller, if the hook's folder fits it;
 *  3. else the one other terminal of the same agent whose folder fits; 4. else the caller. */
export function hookSurface<T extends HookCand>(all: T[], callerId: string, hook: { kind?: string; sessionId?: string; cwd?: string }): T | undefined {
  const live = all.filter((s) => s.kind === "terminal" && !s.exited);
  const caller = live.find((s) => s.id === callerId);
  const sid = hook.sessionId;
  if (sid) {
    const has = (s: T) => s.agent?.sessionId === sid || s.job?.session === sid;
    if (caller && has(caller)) return caller;
    const own = live.find(has);
    if (own) return own;
  }
  const c = norm(hook.cwd);
  if (!c || !caller) return caller;
  const fits = (s: T) => near(c, norm(s.agent?.cwd)) || near(c, norm(s.cwd));
  if (fits(caller)) return caller;
  const others = live.filter((s) => s !== caller && s.agent?.kind === hook.kind && fits(s));
  return others.length === 1 ? others[0] : caller;
}
