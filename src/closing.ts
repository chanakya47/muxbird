// The × question (tray or quit), the quit question and "Stop all agents".
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { allSurfaces } from "./panes";
import { workspaces } from "./workspaces";
import { cfg } from "./configmodel";
import { updateConfig } from "./config";
import { createOverlay, button, h } from "./overlay";
import { logError } from "./log";
import { quitQuestion, shouldAskOnClose } from "./closerules";

const ASKED = "muxbird.closeAsked";
const dialog = createOverlay("closeask", "closeask", () => { syncCloseAsk(); }); // dismissed = still undecided

export const agentSurfaces = () => workspaces.flatMap((ws) => allSurfaces(ws.root)).filter((s) => s.kind === "terminal" && s.agent);

/** Tells Rust whether the next × should ask (re-sent after every settings load). */
export async function syncCloseAsk() {
  const text = await invoke<string | null>("config_read").catch(() => null);
  const ask = shouldAskOnClose(cfg().app.closeToTray, text, localStorage.getItem(ASKED) === "1");
  invoke("set_close_ask", { on: ask }).catch((e) => logError("close question", e, "warn"));
}

function showCloseQuestion() {
  const remember = h("input");
  remember.type = "checkbox";
  remember.checked = true;
  const label = h("label", "closeask-remember");
  label.append(remember, " Remember my choice");
  const choose = async (tray: boolean) => {
    dialog.close();
    if (remember.checked) {
      localStorage.setItem(ASKED, "1");
      await updateConfig([[["app", "closeToTray"], tray]]).catch((e) => logError("saving the close choice", e, "warn"));
      await syncCloseAsk();
    }
    await invoke(tray ? "app_hide_to_tray" : "app_request_quit").catch((e) => logError("close", e, "warn"));
  };
  const row = h("div", "closeask-buttons");
  const first = button("Minimize to tray", () => { choose(true); });
  row.append(first, button("Quit", () => { choose(false); }));
  dialog.el.replaceChildren(h("div", "ov-title", "Keep Muxbird running in the tray?"), h("div", "closeask-text", "Your agents keep working."), label, row);
  dialog.open();
  first.focus();
}

/** Ctrl+C to every agent; the tabs stay. */
export function stopAllAgents() {
  const agents = agentSurfaces();
  if (!agents.length) return void alert("No agents are running.");
  if (!confirm(`Stop ${agents.length} agent${agents.length > 1 ? "s" : ""}? Each one gets Ctrl+C; the tabs stay open.`)) return;
  for (const s of agents) invoke("pty_write", { id: s.id, data: "\x03" }).catch((e) => logError("stop agent", e, "warn"));
}

/** True = go on quitting. */
export async function confirmQuit(): Promise<boolean> {
  if (!cfg().app.confirmQuitWithRunning) return true;
  const working = agentSurfaces().filter((s) => s.agent!.state === "working").length;
  const busy = working ? 0 : (await invoke<string[]>("pty_busy").catch(() => [])).length;
  const question = quitQuestion(working, busy);
  return !question || confirm(question);
}

export function startCloseHandling() {
  listen("close-asked", showCloseQuestion);
}
