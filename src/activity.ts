// Agent activity log (1.9.0): what Muxbird itself saw agents do, one JSON line per event in
// %LOCALAPPDATA%\Muxbird-data\activity\<date>.jsonl. Only Muxbird's own records: state changes, dispatch and queue events and
// the first line of a question a notification carried. Nothing from inside an agent's screen, nothing sent anywhere.
// No imports from the UI: workspaces.ts calls record(), the panel (activitypanel.ts) reads.
import { invoke } from "@tauri-apps/api/core";

export type ActivityEvent = {
  t: number; kind: string; surface: string; ws: string; chat: string; agent: string; text?: string; tokens?: number;
};
export const KIND_LABEL: Record<string, string> = {
  started: "started", working: "working", waiting: "waiting for you", done: "done", closed: "closed",
  "dispatch-part-start": "dispatch part started", "dispatch-part-sent": "dispatch task sent", "dispatch-part-done": "dispatch part finished",
  "dispatch-part-noresult": "dispatch part finished without a result", "dispatch-part-failed": "dispatch part didn't start",
  "dispatch-finished": "dispatch finished", "dispatch-chef-start": "head chef started", "queue-sent": "queue item sent",
};

/** What the log needs to know about a tab; set once by the app (so this file never imports the UI). */
export type Who = { ws: string; chat: string; agent: string; tokens?: number } | null;
let who: (surfaceId: string) => Who = () => null;
export const setActivityResolver = (fn: (surfaceId: string) => Who) => { who = fn; };

/** Local calendar day, "2026-12-06". */
export const dayOf = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

/** The first line of a question, short; never more than the notification already carried. */
export const firstLine = (s: string, max = 160) => (s.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().slice(0, max);

/** Pure: one event. */
export function makeEvent(kind: string, surface: string, w: Who, text: string | undefined, t = Date.now()): ActivityEvent {
  const e: ActivityEvent = { t, kind, surface, ws: w?.ws ?? "", chat: w?.chat ?? "", agent: w?.agent ?? "" };
  if (text) e.text = firstLine(text);
  if (w?.tokens) e.tokens = w.tokens;
  return e;
}

/** Pure: parse the file's lines; bad lines are skipped (a half-written last line is normal). */
export function parseEvents(lines: string[]): ActivityEvent[] {
  return lines.flatMap((l) => {
    try {
      const o = JSON.parse(l);
      return o && typeof o.t === "number" && typeof o.kind === "string"
        ? [{ t: o.t, kind: o.kind, surface: String(o.surface ?? ""), ws: String(o.ws ?? ""), chat: String(o.chat ?? ""), agent: String(o.agent ?? ""), ...(typeof o.text === "string" ? { text: o.text.slice(0, 300) } : {}), ...(typeof o.tokens === "number" ? { tokens: o.tokens } : {}) }]
        : [];
    } catch { return []; }
  }).sort((a, b) => a.t - b.t);
}

let failedOnce = false;
/** Appends one event. Never throws, never blocks the UI: a log that can't be written is dropped (once noted in the console). */
export function record(kind: string, surfaceId: string, text?: string) {
  try {
    const e = makeEvent(kind, surfaceId, who(surfaceId), text);
    invoke("activity_append", { day: dayOf(e.t), line: JSON.stringify(e) }).catch((err) => { if (!failedOnce) { failedOnce = true; console.warn("activity log:", err); } });
  } catch (err) { console.warn("activity log:", err); }
}

export async function readDay(day: string): Promise<ActivityEvent[]> {
  return parseEvents(await invoke<string[]>("activity_read", { day }).catch(() => []));
}
export const listDays = (keep: number) => invoke<string[]>("activity_days", { keep }).catch(() => [] as string[]);
