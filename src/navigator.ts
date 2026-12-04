import { terminals } from "./queuerunner";
import { pendingCount } from "./queue";
// Agent navigator (Ctrl+Shift+A): every coding agent in every workspace, waiting first, then working, done, idle.
// ↑/↓ + Enter jumps there; Esc or Ctrl+Shift+A closes. An overlay like the palette (browser webviews hide meanwhile).
import { sumUsage, usageLabel, usageNote } from "./usage";
import { cfg } from "./configmodel";
import { AGENT_INFO, STATE_ORDER, since } from "./agents";
import { ensureMainFocus, setOverlay } from "./browser";
import { allSurfaces, chatName, tabLabel, type Surface } from "./panes";
import { focusSurface, refocusCurrent, workspaces } from "./workspaces";

const root = document.createElement("div");
root.className = "palette navigator";
root.hidden = true;
root.tabIndex = -1;
document.body.appendChild(root);

let rows: { s: Surface; wsName: string }[] = [];
let sel = 0;
let timer = 0;

function collect() {
  rows = workspaces
    .flatMap((ws) => allSurfaces(ws.root).filter((s) => s.agent).map((s) => ({ s, wsName: ws.name })))
    .sort((a, b) => STATE_ORDER[a.s.agent!.state] - STATE_ORDER[b.s.agent!.state] || a.s.agent!.since - b.s.agent!.since);
  sel = Math.min(sel, Math.max(0, rows.length - 1));
}

/** "<br>182k tok · ~$1.40" under the state, when the agent's session file has usage. */
function use(s: Surface): string {
  const u = sumUsage([s.kind === "terminal" ? s.usage : null], cfg().usage.prices);
  return u.tokens ? `<br><span class="about-dim" title="${usageNote(u).replace(/"/g, "&quot;")}">${usageLabel(u)}</span>` : "";
}

function render() {
  const esc = (t: string) => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const now = Date.now();
  root.innerHTML = `<div class="nav-title">Agents <span class="about-dim">${rows.length ? "Enter = go there · Esc = close" : ""}</span></div>` +
    (rows.length
      ? rows.map(({ s, wsName }, i) => {
          const a = s.agent!;
          const label = chatName(s) ?? tabLabel(s);
          const msg = s.lastNotif?.body ?? "";
          return `<div class="nav-row${i === sel ? " selected" : ""}" data-i="${i}">
            <span class="agent-dot state-${a.state}"></span>
            <div class="nav-main"><div><b>${esc(AGENT_INFO[a.kind].name)}</b>${queued(s.id)} · ${esc(label)} <span class="about-dim">— ${esc(wsName)}</span></div>
            ${msg ? `<div class="about-dim nav-msg">${esc(msg)}</div>` : ""}</div>
            <span class="nav-state state-${a.state}">${a.state} · ${since(now - a.since)}${use(s)}</span></div>`;
        }).join("")
      : `<div class="nav-empty about-dim">No coding agents are running. Start one (claude, codex, gemini, …) in a terminal.</div>`);
  root.querySelectorAll<HTMLElement>(".nav-row").forEach((el) => el.addEventListener("click", () => go(Number(el.dataset.i))));
}

function go(i: number) {
  const r = rows[i];
  closeNavigator(false);
  if (r) focusSurface(r.s.id);
}

const queued = (id: string) => { const n = pendingCount(terminals().find((x) => x.id === id)?.queue); return n ? ` · queued: ${n}` : ""; };

export function toggleNavigator() {
  if (!root.hidden) return closeNavigator();
  collect();
  sel = 0;
  render();
  root.hidden = false;
  setOverlay("navigator", true);
  ensureMainFocus();
  root.focus();
  timer = window.setInterval(() => { collect(); render(); }, 1000); // "for 3m" and new states stay current
}

export function closeNavigator(refocus = true) {
  if (root.hidden) return;
  root.hidden = true;
  clearInterval(timer);
  setOverlay("navigator", false);
  if (refocus) refocusCurrent();
}

root.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeNavigator();
  else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    sel = (sel + (e.key === "ArrowDown" ? 1 : -1) + rows.length) % Math.max(1, rows.length);
    render();
  } else if (e.key === "Enter") go(sel);
  else return;
  e.preventDefault();
});
document.addEventListener("mousedown", (e) => {
  if (!root.hidden && !root.contains(e.target as Node)) closeNavigator();
});
