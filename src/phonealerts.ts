// Phone alerts at runtime: queue (an agent started waiting, or a notification arrived), and every 5 s send what's
// due (src/phone.ts decides). Window focus comes from the native window, not the page: a focused browser pane
// would blur the page although the user is right there.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { cfg } from "./configmodel";
import { duePhoneAlerts, queueAlert, type PendingAlert } from "./phone";
import { logError } from "./log";

let pending: PendingAlert[] = [];
const lastSent = new Map<string, number>();
let blurredAt: number | null = null;

export function queuePhoneAlert(surfaceId: string, title: string, body: string) {
  const p = cfg().notifications.phone;
  if (!p.enabled || !p.topic) return; // off = nothing queued, nothing sent
  pending = queueAlert(pending, { surfaceId, at: Date.now(), title, body });
}

export async function sendPhone(title: string, body: string): Promise<number> {
  const p = cfg().notifications.phone;
  if (!p.topic) throw new Error("no topic yet");
  return invoke<number>("phone_send", { server: p.server, topic: p.topic, title, message: body });
}

/** `relevant(surfaceId)`: the surface still needs the user (agent waiting, or unread). */
export async function startPhoneAlerts(relevant: (surfaceId: string) => boolean) {
  const win = getCurrentWindow();
  blurredAt = (await win.isFocused().catch(() => true)) ? null : Date.now();
  await win.onFocusChanged(({ payload: focused }) => {
    blurredAt = focused ? null : (blurredAt ?? Date.now());
  });
  setInterval(() => {
    const p = cfg().notifications.phone;
    if (!p.enabled || !p.topic) {
      pending = [];
      return;
    }
    const { send, keep } = duePhoneAlerts(pending, Date.now(), blurredAt, p.awaySeconds * 1000, relevant, lastSent);
    pending = keep;
    for (const a of send) {
      const body = p.includeMessage && a.body ? a.body : "Open Muxbird to see it.";
      sendPhone(a.title, body).catch((e) => logError("phone alert", e)); // failures are logged, never block
    }
  }, 5000);
}
