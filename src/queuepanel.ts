// "Queue for this chat": add, edit, reorder, delete, pause, start at a time.
import { activeWorkspace, currentSurface, locateSurface } from "./workspaces";
import type { TerminalSurface } from "./panes";
import { openLabel } from "./chattree";
import { createOverlay, button, h } from "./overlay";
import { pendingCount, startTime, whyNoQueue, cleanPrompt, type Item } from "./queue";
import { addPrompt, queueOf, touched } from "./queuerunner";
import { cfg } from "./configmodel";
import { fillSnippet } from "./snippets";

let surfaceId = "";
let timer: number | undefined;
let shownKey = "";
const panel = createOverlay("queue", "queuepanel", () => clearInterval(timer));

const target = (): TerminalSurface | null => {
  const s = locateSurface(surfaceId)?.surface;
  return s?.kind === "terminal" ? s : null;
};
const WHY_PAUSED = { user: "Paused.", "needs-you": "Paused: the agent needs you. It goes on after you answer and it finishes.", restart: "Paused after a restart.", stuck: "Paused: the last prompt failed." };

export function openQueue(id?: string) {
  const ws = activeWorkspace();
  const s = id ? locateSurface(id)?.surface : ws && currentSurface(ws);
  if (!s || s.kind !== "terminal") return;
  surfaceId = s.id;
  shownKey = "";
  panel.open();
  render();
  panel.el.querySelector<HTMLElement>(".q-new")?.focus();
  // statuses change while it is open; redraw only then, and never while the user is typing in it
  clearInterval(timer); // opened again while open: the first timer must not keep running
  timer = window.setInterval(() => {
    const t = target();
    if (!t) return panel.close();
    if (JSON.stringify([t.queue, t.agent?.state]) !== shownKey && !(document.activeElement instanceof HTMLTextAreaElement)) render();
  }, 500);
}

function itemRow(s: TerminalSurface, item: Item, i: number): HTMLElement {
  const q = queueOf(s);
  const row = h("div", `q-item q-${item.status}`);
  const text = h("textarea", "q-text");
  text.value = item.text;
  text.rows = Math.min(4, item.text.split("\n").length);
  text.disabled = item.status !== "waiting";
  text.setAttribute("aria-label", `Prompt ${i + 1}`);
  text.addEventListener("change", () => { const t = cleanPrompt(text.value); if (t) item.text = t.slice(0, 20_000); touched(s); });
  const move = (d: -1 | 1) => { const j = i + d; if (j < 0 || j >= q.items.length) return; [q.items[i], q.items[j]] = [q.items[j], q.items[i]]; touched(s); render(); };
  const tools = h("div", "q-tools");
  tools.append(h("span", "q-status", item.status), button("↑", () => move(-1)), button("↓", () => move(1)));
  if (item.status === "failed" || item.status === "done") tools.append(button("Again", () => { item.status = "waiting"; touched(s); render(); }));
  tools.append(button("Delete", () => { q.items.splice(i, 1); touched(s); render(); }));
  row.append(text, tools);
  return row;
}

function render() {
  const s = target();
  if (!s) return panel.close();
  const q = s.queue;
  shownKey = JSON.stringify([q, s.agent?.state]);
  const head = h("div", "dash-head");
  head.append(h("div", "ov-title", `Queue — ${openLabel(s)}`), button("×", () => panel.close(), "about-close"));
  const body: Element[] = [head];
  const why = whyNoQueue(s.agent);
  if (why) body.push(h("div", "q-note q-warn", why + (q ? " Queued prompts stay until it can run them." : "")));
  else body.push(h("div", "q-note", "The next prompt is sent only when the agent says it has finished. If it asks you anything, the queue pauses; Muxbird never answers."));
  if (q?.paused) body.push(h("div", "q-note q-warn", WHY_PAUSED[q.paused]));
  if (q?.held) {
    const held = h("div", "q-note q-warn", "Waiting: you typed in this terminal and haven't sent it. Send or delete it, then press ");
    held.append(button("Continue", () => { q.typedOk = Date.now(); q.held = false; touched(s); render(); }));
    body.push(held);
  }
  q?.items.forEach((item, i) => body.push(itemRow(s, item, i)));

  const add = h("textarea", "q-new");
  add.rows = 3;
  add.placeholder = "Next prompt… (Ctrl+Enter adds it)";
  add.setAttribute("aria-label", "New prompt");
  const submit = () => {
    try { addPrompt(s, add.value); } catch (e) { return void alert(String(e instanceof Error ? e.message : e)); }
    render();
    panel.el.querySelector<HTMLElement>(".q-new")?.focus();
  };
  add.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.ctrlKey) { e.preventDefault(); submit(); } });
  const addRow = h("div", "q-row");
  const addButton = button("Add", submit);
  addButton.disabled = !!why && !q;
  addRow.append(addButton);
  const snippets = cfg().snippets;
  if (snippets.length) {
    const pick = h("select");
    pick.append(new Option("Add from a snippet…", ""), ...snippets.map((sn, i) => new Option(sn.name, String(i))));
    pick.addEventListener("change", () => { const sn = snippets[Number(pick.value)]; if (sn) { add.value = fillSnippet(sn.text, { cwd: s.cwd, branch: s.branch ?? "", date: new Date() }); add.focus(); } pick.value = ""; });
    addRow.append(pick);
  }
  body.push(add, addRow);

  if (q && pendingCount(q)) {
    const row = h("div", "q-row");
    row.append(button(q.paused ? "Resume" : "Pause", () => { q.paused = q.paused ? null : "user"; if (!q.paused) q.typedOk = Date.now(); touched(s); render(); }));
    const time = h("input");
    time.type = "time";
    time.setAttribute("aria-label", "Start time");
    const day = h("select");
    day.append(new Option("next time it comes", "0"), new Option("tomorrow", "1"));
    row.append(h("span", "", "Start at"), time, day, button("Set", () => {
      const at = startTime(time.value, Date.now(), day.value === "1");
      if (at === null) return;
      q.startAt = at;
      q.paused = null;
      touched(s);
      render();
    }));
    body.push(row);
    if (q.startAt) {
      const when = h("div", "q-note", `Starts ${new Date(q.startAt).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })}. Muxbird must be running (the tray is fine); the PC is not woken.`);
      when.append(" ", button("Cancel start time", () => { q.startAt = null; touched(s); render(); }));
      body.push(when);
    }
    body.push(button("Clear queue", () => { if (confirm("Delete every prompt in this queue?")) { s.queue = undefined; touched(s); render(); } }));
  }
  panel.el.replaceChildren(...body);
}
