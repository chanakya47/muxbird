// Runs the queues once a second: send (paste + Enter), pause and tell the user, nothing else.
import { invoke } from "@tauri-apps/api/core";
import { allSurfaces, type TerminalSurface } from "./panes";
import { workspaces, locateSurface, notify, refreshSurface } from "./workspaces";
import { cleanPrompt, newQueue, step, pendingCount, type Queue } from "./queue";
import { showNotice, hideNotice } from "./hooksnotice";
import { logError } from "./log";
import { record } from "./activity";

export const terminals = () => workspaces.flatMap((ws) => allSurfaces(ws.root)).filter((s): s is TerminalSurface => s.kind === "terminal");

let changed = () => {};
export const onQueueChange = (fn: () => void) => { changed = fn; };

export function queueOf(s: TerminalSurface): Queue {
  return (s.queue ??= newQueue());
}

/** Call after any edit: redraw the badge and save the session. */
export function touched(s: TerminalSurface) {
  if (s.queue && !s.queue.items.length) s.queue = undefined;
  refreshSurface(s);
  changed();
}

export function addPrompt(s: TerminalSurface, text: string) {
  const clean = cleanPrompt(text);
  if (!clean) throw new Error("the prompt is empty");
  if (clean.length > 20_000) throw new Error("the prompt is too long (20,000 characters at most)");
  const q = queueOf(s);
  if (q.items.length >= 100) throw new Error("the queue is full (100 prompts)");
  q.items.push({ id: crypto.randomUUID(), text: clean, status: "waiting" });
  touched(s);
}

/** Paste as the user would, then Enter (the queue's "send"). */
export async function send(s: TerminalSurface, text: string) {
  if (!s.handle) throw new Error("the terminal is gone");
  const term = s.handle.term;
  // without bracketed paste every line break would press Enter on its own
  if (text.includes("\n") && !term.modes.bracketedPasteMode) throw new Error("this program can't take a multi-line paste");
  term.paste(text);
  await new Promise((r) => setTimeout(r, 400)); // let the agent take the paste before Enter
  if (s.exited) return;
  if (s.agent?.state === "waiting") throw new Error("the agent asked something as the prompt was being pasted"); // no Enter
  await invoke("pty_write", { id: s.id, data: "\r" });
}

function tick() {
  const now = Date.now();
  for (const s of terminals()) {
    const q = s.queue;
    if (!q || s.exited || !s.handle) continue;
    const before = JSON.stringify(q);
    const r = step(q, s.agent, s.typedAt ?? 0, now);
    const loc = locateSurface(s.id);
    if (r.late) showNotice(`A scheduled queue started late (${loc?.ws.name ?? ""}).`, [["OK", hideNotice]]);
    if (r.send) {
      const item = r.send;
      record("queue-sent", s.id);
      send(s, item.text).catch((e) => {
        logError("queue send", e, "warn");
        item.status = "failed";
        q.paused = "stuck";
        notify(s.id, "Muxbird", `Queue paused: ${e instanceof Error ? e.message : e}`);
        touched(s);
      });
    }
    if (r.notify) notify(s.id, "Muxbird", `Queue paused: ${loc?.ws.name ?? "a chat"} ${r.notify}`); // toast + phone alert, as any notification
    if (JSON.stringify(q) !== before) touched(s);
  }
}

export function resumeAll() {
  for (const s of terminals()) if (s.queue?.paused === "restart") { s.queue.paused = null; touched(s); }
}

/** After a restart: queues come back paused. */
export function announcePaused() {
  const n = terminals().filter((s) => s.queue?.paused === "restart").length;
  if (n) showNotice(`${n} queue${n > 1 ? "s" : ""} paused after restart.`, [["Resume", () => { resumeAll(); hideNotice(); }], ["Keep paused", hideNotice]]);
}

export const queueBadge = (surfaceId: string) => {
  const s = terminals().find((t) => t.id === surfaceId);
  const n = pendingCount(s?.queue);
  return n ? `⧗ ${n}${s!.queue!.paused ? " ❚❚" : ""}` : "";
};

export function startQueueRunner() {
  setInterval(tick, 1000);
}
