// The activity timeline (Ctrl+Alt+Shift+Y): what Muxbird saw agents do today (or another day), per chat, newest last.
// Filter by workspace or agent; a click on an event jumps to its tab if it is still open.
import { cfg } from "./configmodel";
import { dayOf, KIND_LABEL, listDays, readDay, type ActivityEvent } from "./activity";
import { button, createOverlay, h } from "./overlay";
import { focusSurface, locateSurface } from "./workspaces";
import { doAction, emptyState } from "./empty";

let timer: number | undefined;
const panel = createOverlay("activity", "activitypanel", () => clearInterval(timer));
let day = dayOf(Date.now());
let wsFilter = "", agentFilter = "";
let shown = "";

const hhmm = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const tok = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

/** Pure: the events that pass both filters. */
export const filterEvents = (all: ActivityEvent[], ws: string, agent: string) => all.filter((e) => (!ws || e.ws === ws) && (!agent || e.agent === agent));

export async function openActivity() {
  day = dayOf(Date.now());
  wsFilter = ""; agentFilter = ""; shown = "";
  panel.open();
  clearInterval(timer);
  // started before the first draw: closing the panel while it loads clears it (it used to be set after the close and run forever)
  timer = window.setInterval(() => { if (day === dayOf(Date.now()) && !(document.activeElement instanceof HTMLSelectElement)) void draw(false); }, 2000);
  await draw(true);
}

async function draw(force: boolean) {
  const [days, all] = await Promise.all([listDays(cfg().agents.activityDays), readDay(day)]);
  if (!panel.isOpen()) return;
  const key = JSON.stringify([day, wsFilter, agentFilter, all.length, all[all.length - 1]?.t]);
  if (!force && key === shown) return;
  shown = key;
  const r = panel.el;
  r.replaceChildren();
  const top = h("div", "dp-head");
  top.append(h("b", "", "Agent activity"), h("span", "set-dim", "  from Muxbird's own records only; kept on this PC"), button("×", () => panel.close(), "set-close"));
  const bar = h("div", "act-bar");
  const sel = (label: string, values: string[], cur: string, set: (v: string) => void) => {
    const s = h("select", "dp-agent");
    s.setAttribute("aria-label", label);
    s.append(new Option(label, ""), ...values.map((v) => new Option(v, v)));
    s.value = values.includes(cur) ? cur : "";
    s.addEventListener("change", () => { set(s.value); void draw(true); });
    return s;
  };
  const dayList = [...new Set([dayOf(Date.now()), ...days])].sort().reverse();
  const daySel = h("select", "dp-agent");
  daySel.setAttribute("aria-label", "Day");
  for (const d of dayList) daySel.append(new Option(d === dayOf(Date.now()) ? `Today (${d})` : d, d));
  daySel.value = day;
  daySel.addEventListener("change", () => { day = daySel.value; void draw(true); });
  bar.append(daySel,
    sel("All workspaces", [...new Set(all.map((e) => e.ws).filter(Boolean))], wsFilter, (v) => { wsFilter = v; }),
    sel("All agents", [...new Set(all.map((e) => e.agent).filter(Boolean))], agentFilter, (v) => { agentFilter = v; }));
  const list = h("div", "act-list");
  const events = filterEvents(all, wsFilter, agentFilter);
  if (!events.length) {
    list.append(all.length ? h("div", "dp-note", "Nothing matches the filters.")
      : emptyState("activity", "No activity recorded for this day.", day === dayOf(Date.now()) ? "Open the command palette" : "Show today", day === dayOf(Date.now()) ? doAction("commandPalette", () => panel.close()) : () => { day = dayOf(Date.now()); void draw(true); }));
  }
  for (const e of events) {
    const row = h("div", "act-row");
    const open = !!locateSurface(e.surface);
    row.append(h("span", "set-dim act-time", hhmm(e.t)), h("span", "act-who", [e.agent, e.chat || e.ws].filter(Boolean).join(" · ") || "Muxbird"),
      h("span", `act-kind act-${e.kind.replace(/[^a-z-]/g, "")}`, KIND_LABEL[e.kind] ?? e.kind));
    if (e.text) row.append(h("span", "act-text", e.text));
    if (e.tokens) row.append(h("span", "set-dim", `${tok(e.tokens)} tokens in this chat`));
    if (open) { row.classList.add("act-link"); row.title = "Jump to this tab"; row.addEventListener("click", () => { panel.close(false); focusSurface(e.surface); }); }
    list.append(row);
  }
  r.append(top, bar, list);
  list.scrollTop = list.scrollHeight;
}
