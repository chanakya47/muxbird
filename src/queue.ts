// A chat's queue of prompts and the rules for sending the next one. Pure: src/queue.test.ts.
// The one rule that matters: a prompt is sent only when the agent's OWN HOOK says it is done or idle. A question or
// permission prompt pauses the queue; Muxbird never answers it.
import type { Agent } from "./agents.ts";

export type ItemStatus = "waiting" | "sent" | "done" | "failed";
export type Item = { id: string; text: string; status: ItemStatus };
export type Queue = {
  items: Item[];
  paused: null | "user" | "needs-you" | "restart" | "stuck";
  startAt: number | null; // ms
  sentAt: number; // when the current item went out
  sawWorking: boolean;
  typedOk?: number; // typing before this time doesn't hold the queue (the user answered, or pressed Continue)
  held?: boolean; // ready to send, but there is unsent typing in the terminal
  quietSince?: number; // the hooks say "working" but the agent has visibly stopped (a question on screen)
};

export const newQueue = (): Queue => ({ items: [], paused: null, startAt: null, sentAt: 0, sawWorking: false });

/** Agents whose hooks report "finished" and "asking you" as different things. (Codex and Aider only ring a terminal
 *  notification, which is both: sending after it could answer a permission question.) */
const QUEUEABLE: Record<string, true> = { claude: true, gemini: true, agy: true, hermes: true };

/** Why this chat can't have a queue, or null if it can. */
export function whyNoQueue(agent: Agent | null): string | null {
  if (!agent) return "No agent is running in this tab.";
  if (!QUEUEABLE[agent.kind]) return "This agent has no hook that tells “finished” apart from “asking you”, so Muxbird won't send to it on its own.";
  if (!agent.hook) return "Turn on this agent's hooks first (Settings → Agents), then start it again.";
  return null;
}

/** Control characters would end a bracketed paste or press keys; newlines and tabs stay. */
export const cleanPrompt = (text: string) => text.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "").replace(/\s+$/, "");

export const pendingCount = (q: Queue | undefined) => q?.items.filter((i) => i.status === "waiting" || i.status === "sent").length ?? 0;

export type Step = { send?: Item; notify?: string; late?: boolean };
const STUCK_AFTER = 90_000;
const LATE_AFTER = 90_000;

/** One tick. Changes `q` and says what to do now. `typedAt` = the user's last keystroke in that terminal. */
export function step(q: Queue, agent: Agent | null, typedAt: number, now: number): Step {
  const out: Step = {};
  const current = q.items.find((i) => i.status === "sent");
  // SAFETY: only the hooks' own record can say "finished". A title or quiet output looks identical while a question
  // is on screen, and sending then would answer it.
  const hk = agent?.hook;
  const finished = !!hk && (hk.state === "done" || hk.state === "idle") && !whyNoQueue(agent) && agent!.state !== "waiting" && agent!.state !== "working";
  // hooks say working, but the agent isn't: for more than a moment, that is it asking something
  const quiet = hk?.state === "working" && agent!.state !== "working";
  q.quietSince = quiet ? q.quietSince ?? now : undefined;
  const asking = agent?.state === "waiting" || (quiet && now - q.quietSince! >= 5000);

  if (current) {
    if (!agent) {
      current.status = "failed";
      q.paused = "stuck";
      return { notify: "the agent is gone" };
    }
    if (hk?.state === "working" || agent.state === "working") q.sawWorking = true;
    if (asking && (agent.since > q.sentAt || quiet)) {
      q.sawWorking = true;
      if (!q.paused) {
        q.paused = "needs-you";
        out.notify = "needs you";
      }
    } else if (finished && hk!.since > q.sentAt) {
      current.status = "done";
      q.sawWorking = false;
      if (q.paused === "needs-you") {
        q.paused = null; // the user answered and the agent finished
        q.typedOk = now;
      }
    } else if (!q.sawWorking && now - q.sentAt > STUCK_AFTER) {
      current.status = "failed";
      q.paused = "stuck";
      return { notify: "the agent didn't start on the prompt" };
    }
    return out;
  }

  const next = q.items.find((i) => i.status === "waiting");
  if (!next) return out;
  if (asking) {
    if (!q.paused) {
      q.paused = "needs-you";
      out.notify = "needs you";
    }
    return out;
  }
  if (q.paused === "needs-you" && finished) {
    q.paused = null;
    q.typedOk = now;
  }
  if (q.paused) return out;
  if (q.startAt !== null) {
    if (now < q.startAt) return out;
    out.late = now - q.startAt > LATE_AFTER; // the PC slept, or the app was busy
    q.startAt = null;
  }
  // never on top of the user's own text: anything typed after the last prompt went in may still be in the box
  q.held = finished && typedAt > Math.max(hk!.promptAt ?? hk!.since, q.typedOk ?? 0);
  if (!finished || q.held) return out;
  next.status = "sent";
  q.sentAt = now;
  q.sawWorking = false;
  return { ...out, send: next };
}

/** The next time "HH:MM" comes round: today, or tomorrow if it has passed (or `tomorrow` is asked for). */
export function startTime(hhmm: string, now: number, tomorrow = false): number | null {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(hhmm.trim());
  if (!m) return null;
  const d = new Date(now);
  const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() + (tomorrow ? 1 : 0), Number(m[1]), Number(m[2]));
  if (!tomorrow && at.getTime() <= now) at.setDate(at.getDate() + 1);
  return at.getTime();
}

/** From the session file: whatever was in progress is "failed" (it may or may not have run), and the queue is paused. */
export function restoreQueue(x: unknown): Queue | undefined {
  const o = x as { items?: unknown; startAt?: unknown } | null;
  if (!o || !Array.isArray(o.items)) return undefined;
  const items: Item[] = o.items.slice(0, 100).flatMap((i: any) => {
    if (!i || typeof i.text !== "string" || !cleanPrompt(i.text)) return [];
    const status: ItemStatus = i.status === "done" || i.status === "waiting" ? i.status : "failed";
    return [{ id: typeof i.id === "string" ? i.id : String(Math.random()).slice(2), text: cleanPrompt(i.text).slice(0, 20_000), status }];
  });
  if (!items.length) return undefined;
  return { ...newQueue(), items, paused: items.some((i) => i.status === "waiting") ? "restart" : null, startAt: typeof o.startAt === "number" ? o.startAt : null };
}
