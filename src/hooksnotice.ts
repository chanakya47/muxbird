// One-line notices above the panes, one at a time (the next waits until the current one closes):
// - "Claude hooks call another exe — Fix" (old svs.exe hooks, or Muxbird moved). Shown once per combination of
//   paths; dismissing hides it until the paths change. Only the Fix click writes ~/.claude/settings.json
//   (through our own `mb.exe install-claude-hooks`, with a backup).
// - "svs_cmux is still installed — Uninstall" (once, after the rename to Muxbird).
import { invoke } from "@tauri-apps/api/core";
import { scheduleSync } from "./browser";

type Status = { own: string; hooks: string[]; needsFix: boolean };
const DISMISSED = "muxbird.hooksNoticeDismissed";

const el = document.getElementById("notice")!;

const waiting: (() => void)[] = [];
const busy = () => !el.hidden;

/** One notice (or queued after the current one). Used by the problem banner too. */
export function showNotice(text: string, buttons: [string, () => void][]) {
  const n = () => show(true, text, buttons);
  if (busy()) waiting.push(n);
  else n();
}
export const hideNotice = () => show(false, "", []);

function show(visible: boolean, text: string, buttons: [string, () => void][]) {
  el.replaceChildren();
  const span = document.createElement("span");
  span.textContent = text;
  el.append(span, ...buttons.map(([label, run]) => {
    const b = document.createElement("button");
    b.textContent = label;
    b.addEventListener("click", run);
    return b;
  }));
  el.hidden = !visible;
  scheduleSync(); // the notice pushes the panes down: browser webviews follow
  if (!visible) waiting.shift()?.();
}
const hide = () => show(false, "", []);

export async function checkClaudeHooks() {
  const s = await invoke<Status>("claude_hooks_status").catch(() => null);
  if (!s?.needsFix) return;
  const key = JSON.stringify([s.own, s.hooks]);
  if (localStorage.getItem(DISMISSED) === key) return;
  show(true, `Claude hooks call ${s.hooks.join(", ")} instead of Muxbird's mb.exe.`, [
    ["Fix", async () => {
      try {
        const out = await invoke<string>("claude_hooks_fix");
        const backup = /backup: (.+)/.exec(out)?.[1]?.trim();
        show(true, `Claude hooks now use ${s.own}${backup ? ` (backup: ${backup})` : ""}. Restart Claude Code to pick them up.`, [["OK", hide]]);
      } catch (e) {
        show(true, `Couldn't update the Claude hooks: ${e}`, [["Dismiss", hide]]);
      }
    }],
    ["×", () => { localStorage.setItem(DISMISSED, key); hide(); }],
  ]);
}

const OLD_APP_DISMISSED = "muxbird.oldAppNoticeDismissed";

/** svs_cmux (the old name) is still installed: offer its uninstaller once. The data was copied, not moved. */
export async function checkOldApp() {
  if (localStorage.getItem(OLD_APP_DISMISSED)) return;
  const exe = await invoke<string | null>("old_app_uninstaller").catch(() => null);
  if (!exe) return;
  const notice = () => show(true, "svs_cmux is still installed. Your data was copied to Muxbird (the old folders are kept).", [
    ["Uninstall svs_cmux", async () => {
      if (!confirm("Uninstall the old svs_cmux app? Its program files, Explorer menu and PATH entry are removed. Your data folders stay.")) return;
      try {
        await invoke("old_app_uninstall");
        localStorage.setItem(OLD_APP_DISMISSED, "1");
        show(true, "svs_cmux's uninstaller is open. Muxbird keeps working.", [["OK", hide]]);
      } catch (e) {
        show(true, `Couldn't start svs_cmux's uninstaller: ${e}`, [["Dismiss", hide]]);
      }
    }],
    ["×", () => { localStorage.setItem(OLD_APP_DISMISSED, "1"); hide(); }],
  ]);
  if (busy()) waiting.push(notice);
  else notice();
}
