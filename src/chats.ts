// The sidebar's chat tree: open chats (every tab of a workspace) and past chats not open. Pure: src/chats.test.ts.
import type { Agent, AgentKind } from "./agents.ts";

export type PastChat = { id: string; kind: "claude" | "codex"; title: string; updated: number; cwd: string; attach?: string; state?: string };
export type OpenInput = { id: string; label: string; kind: string; agent: Agent | null; active: boolean };
export type OpenChat = OpenInput & { waiting: string | null };
export const SHOWN_RECENT = 5;

/** "Hide from list": chat ids per folder (lower-cased, backslashes). Muxbird's own data; Claude's files stay. */
export type Hidden = Record<string, string[]>;
export const folderKey = (dir: string) => dir.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
export const isHidden = (hidden: Hidden, c: PastChat) => !!hidden[folderKey(c.cwd)]?.includes(c.id);
export function setHidden(hidden: Hidden, c: PastChat, on: boolean): Hidden {
  const key = folderKey(c.cwd);
  const ids = (hidden[key] ?? []).filter((id) => id !== c.id);
  return { ...hidden, [key]: on ? [...ids, c.id] : ids };
}

/** The command that reopens a past chat, or null for an id that isn't a plain id (it is typed into a shell). */
export function resumeCommand(chat: { id: string; kind: AgentKind | string; attach?: string }): string | null {
  const plain = /^[\w-]{1,100}$/;
  // a chat of Claude's agents view: `attach` joins it where it is, so there is never a second copy of it
  if (chat.attach) return plain.test(chat.attach) ? `claude attach ${chat.attach}` : null;
  if (!plain.test(chat.id)) return null;
  if (chat.kind === "claude") return `claude --resume ${chat.id}`;
  return chat.kind === "codex" ? `codex resume ${chat.id}` : null;
}

export type Job = { id: string; attach: string; name: string; cwd: string; state: string };

/** The agents-view chat an open tab is on: its `claude` command line names it (attach id, session id or chat name),
 *  else the session id its hooks reported; else (kept) the one it already had, while that chat still exists. */
export function matchJob(jobs: Job[], ref: string | undefined, session: string | undefined, kept: string | undefined): Job | undefined {
  const by = (f: (j: Job) => boolean) => jobs.find(f);
  return (ref ? by((j) => j.attach === ref || j.id === ref) ?? by((j) => j.name === ref) : undefined)
    ?? (session ? by((j) => j.id === session) : undefined)
    ?? (kept ? by((j) => j.attach === kept) : undefined);
}

/** Claude's job state → the sidebar's dot. */
export const jobDot = (state: string | undefined) =>
  !state ? "state-none" : state === "working" || state === "done" ? `state-${state}` : /block|wait|need|fail/.test(state) ? "state-waiting" : "state-none";

export const ago = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  return m < 1 ? "<1m" : m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

export function openChats(surfaces: OpenInput[], now: number): OpenChat[] {
  return surfaces.map((s) => ({ ...s, waiting: s.agent?.state === "waiting" ? `waiting ${ago(now - s.agent.since)}` : null }));
}

/** Past chats of the workspace's folders, newest first, without the ones already open in any tab. */
export function recentChats(byCwd: Record<string, PastChat[]>, cwds: string[], openIds: Set<string>): PastChat[] {
  const seen = new Set(openIds);
  const out: PastChat[] = [];
  for (const c of cwds.flatMap((d) => byCwd[d] ?? [])) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
  }
  return out.sort((a, b) => b.updated - a.updated);
}

/** The surface to go to for "next/previous chat" (wraps); null when there is nothing to move between. */
export function stepChat(ids: string[], current: string | undefined, step: 1 | -1): string | null {
  if (ids.length < 2) return null;
  const i = Math.max(0, ids.indexOf(current ?? ""));
  return ids[(i + step + ids.length) % ids.length];
}
