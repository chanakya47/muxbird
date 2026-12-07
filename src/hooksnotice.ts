// One-line notices above the panes, one at a time (the next waits until the current one closes):
// - "Claude hooks call another exe — Fix" (old svs.exe hooks, or Muxbird moved). Shown once per combination of
//   paths; dismissing hides it until the paths change. Only the Fix click writes ~/.claude/settings.json
//   (through our own `mb.exe install-claude-hooks`, with a backup).
import { invoke } from "@tauri-apps/api/core";
import { scheduleSync } from "./browser";

type Status = { own: string; hooks: string[]; needsFix: boolean };
const DISMISSED = "muxbird.hooksNoticeDismissed";

const el = document.getElementById("notice")!;

const waiting: (() => void)[] = [];
const busy = () => !el.hidden;

let current: (() => void) | null = null;

/** One notice (or queued after the current one). Used by the problem banner too.
 *  `urgent` = the answer to something the user just clicked: it replaces the current notice, which comes back after it. */
export function showNotice(text: string, buttons: [string, () => void][], urgent = false) {
  const n = () => show(true, text, buttons);
  if (!busy()) n();
  else if (urgent && current) { waiting.unshift(current); n(); }
  else waiting.push(n);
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
  current = visible ? () => show(true, text, buttons) : null;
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
