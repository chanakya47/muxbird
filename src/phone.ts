// Phone alerts: which pending alerts go out now. Pure (no DOM, no Tauri), so it runs under node: src/phone.test.ts.
// An alert is queued when an agent starts waiting or a notification arrives; it's sent only once the Muxbird window
// has been in the background for `awayMs`, at most once per surface per RATE_MS, and dropped when it no longer
// applies (the user came back, or the surface no longer needs them).

export type PendingAlert = { surfaceId: string; at: number; title: string; body: string };
export const RATE_MS = 120_000;

/** `blurredAt`: when the window lost focus (null = it has focus now). `relevant`: does the surface still need the
 *  user (an agent waiting or unread)? `lastSent` is updated for what's returned in `send`. */
export function duePhoneAlerts(
  pending: PendingAlert[],
  now: number,
  blurredAt: number | null,
  awayMs: number,
  relevant: (surfaceId: string) => boolean,
  lastSent: Map<string, number>,
): { send: PendingAlert[]; keep: PendingAlert[] } {
  if (blurredAt === null) return { send: [], keep: [] }; // the user is at Muxbird: they'll see it there
  const live = pending.filter((p) => relevant(p.surfaceId));
  if (now - blurredAt < awayMs) return { send: [], keep: live };
  const send: PendingAlert[] = [];
  for (const p of live) {
    const last = lastSent.get(p.surfaceId);
    if (last !== undefined && now - last < RATE_MS) continue; // rate limit: this one is dropped, not delayed
    if (send.some((s) => s.surfaceId === p.surfaceId)) continue;
    send.push(p);
    lastSent.set(p.surfaceId, now);
  }
  return { send, keep: [] };
}

/** Adds an alert, replacing an older one for the same surface (the newest text wins). */
export const queueAlert = (pending: PendingAlert[], a: PendingAlert): PendingAlert[] =>
  [...pending.filter((p) => p.surfaceId !== a.surfaceId), a];

/** A random ntfy topic: "muxbird-" + 16 characters from a-z0-9 (≈82 bits, so nobody guesses it). */
export function newTopic(random: (n: number) => Uint8Array): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  const out: string[] = [];
  while (out.length < 16) {
    for (const b of random(32)) if (b < 252 && out.length < 16) out.push(abc[b % 36]); // 252 = 7×36: no bias
  }
  return "muxbird-" + out.join("");
}

/** The alert's title: "<who> needs you — <workspace> / <chat>". */
export const alertTitle = (who: string, workspace: string, chat: string | null) =>
  `${who} needs you — ${workspace}${chat ? ` / ${chat}` : ""}`;
