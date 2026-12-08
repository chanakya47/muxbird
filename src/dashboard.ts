// The usage dashboard (Ctrl+Alt+Shift+M): all history from the agents' own files. Everything is an estimate and
// says so. No network.
import { invoke } from "@tauri-apps/api/core";
import { cfg } from "./configmodel";
import { createOverlay, button, h } from "./overlay";
import { buckets, sinceFirst, codexLimits, countdown, currentWindow, groupRows, money, short, sinceDays, sumRows, claudeUse, statsCache, dayKey, type By, type Group, type History, type Row } from "./usagehist";
import { logError } from "./log";
import { doAction, emptyState } from "./empty";

let data: History | null = null;
let days = 1;
let timer: number | undefined;
const view = createOverlay("dashboard", "dashboard", () => clearInterval(timer));

export async function openDashboard() {
  if (view.isOpen()) return view.close();
  const start = performance.now();
  view.open();
  if (!data) view.el.replaceChildren(h("div", "ov-title", "Usage"), h("div", "dash-note", "Reading your session files…"));
  else render();
  try {
    data = await invoke<History>("usage_history");
    if (!view.isOpen()) return;
    render();
    performance.mark("mb-dashboard", { detail: Math.round(performance.now() - start) });
  } catch (e) {
    logError("usage dashboard", e, "warn");
    if (view.isOpen()) view.el.replaceChildren(h("div", "ov-title", "Usage"), h("div", "dash-note", `Couldn't read the session files: ${e}`));
  }
}

function chart({ unit, list }: ReturnType<typeof buckets>, priced: boolean): Element {
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag: string, attrs: Record<string, string | number>, text?: string) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    if (text) n.textContent = text;
    return n;
  };
  const count = list.length;
  const max = Math.max(1, ...list.map((b) => b.sum.tokens));
  const W = 600, H = 120, step = W / count, every = Math.ceil(count / 7);
  const svg = el("svg", { viewBox: `0 0 ${W} ${H + 16}`, class: "dash-chart", role: "img", "aria-label": `Tokens per ${unit}` });
  list.forEach(({ key, sum }, i) => {
    const bh = sum.tokens ? Math.max(1, (sum.tokens / max) * H) : 0;
    const bar = el("rect", { x: i * step + 1, y: H - bh, width: Math.max(1, step - 2), height: bh, class: "dash-bar" });
    bar.append(el("title", {}, `${unit === "week" ? "Week of " : ""}${key}: ${sum.tokens ? `${short(sum.tokens)} tokens${priced ? `, ~${money(sum.cost)}` : ""}` : "nothing"}`));
    svg.append(bar);
    // the last label would run off the edge
    if (i % every === 0 && i * step < W - 40) svg.append(el("text", { x: i * step + 2, y: H + 12, class: "dash-axis" }, unit === "month" ? key : key.slice(5)));
  });
  return svg;
}

function modelTable(models: { model: string; tokens: number; cost: number }[]): HTMLElement {
  const box = h("div", "dash-table");
  box.append(h("div", "dash-h", "By model"));
  const t = h("table");
  const head = h("tr");
  for (const c of ["model", "tokens", "~cost"]) head.append(h("th", "", c));
  t.append(head);
  for (const m of models) {
    const tr = h("tr");
    tr.append(h("td", "dash-name", m.model), h("td", "", short(m.tokens)), h("td", "", money(m.cost)));
    t.append(tr);
  }
  box.append(t);
  return box;
}

function table(title: string, by: By, groups: Group[]): HTMLElement {
  const box = h("div", "dash-table");
  box.append(h("div", "dash-h", title));
  const t = h("table");
  const head = h("tr");
  for (const c of [title.replace("By ", ""), "input", "output", "cache", "~cost"]) head.append(h("th", "", c));
  t.append(head);
  for (const g of groups.slice(0, by === "chat" ? 15 : 10)) {
    const tr = h("tr");
    const name = h("td", "dash-name", g.label);
    name.title = g.label;
    tr.append(name, h("td", "", short(g.input)), h("td", "", short(g.output)), h("td", "", short(g.cacheRead + g.cacheWrite + g.cacheWrite1h)), h("td", "", money(g.cost)));
    t.append(tr);
  }
  box.append(t);
  const rest = groups.length - (by === "chat" ? 15 : 10);
  if (rest > 0) box.append(h("div", "dash-note", `+ ${rest} more`));
  return box;
}

function render() {
  if (!data) return;
  clearInterval(timer);
  const prices = cfg().usage.prices;
  const now = Date.now();
  const stats = statsCache(data.stats);
  const use = stats ? claudeUse(stats, data.rows, days ? dayKey(sinceDays(now, days)) : "", prices) : null;
  const oldest = !days && use?.first ? new Date(`${use.first}T00:00`).getTime() : Infinity;
  const from = days ? sinceDays(now, days) : Math.min(sinceFirst(data.rows, now), oldest); // 0 = all time
  const rows = data.rows.filter((r) => r.t >= from);
  const sum = sumRows(rows, prices);

  const tabs = h("div", "dash-tabs");
  for (const [label, n] of [["Today", 1], ["7 days", 7], ["30 days", 30], ["All time", 0]] as const) {
    const b = button(label, () => { days = n; render(); }, "set-btn" + (days === n ? " on" : ""));
    b.setAttribute("aria-pressed", String(days === n));
    tabs.append(b);
  }
  const totals = h("div", "dash-totals");
  const split = use ? use.split : sum;
  const cards: [string, string][] = [];
  if (use) cards.push(["Claude Code tokens", short(use.total)]);
  cards.push(["input", short(split.input)], ["output", short(split.output)], ["cache read", short(split.cacheRead)], ["cache write", short(split.cacheWrite + split.cacheWrite1h)]);
  cards.push(["at API prices", `≈ ${money(use ? use.cost : sum.cost)}`]);
  for (const [label, value] of cards) {
    const card = h("div", "dash-card");
    card.append(h("b", "", value), h("span", "", label));
    totals.append(card);
  }
  const codexRows = rows.filter((r) => r.kind === "codex");
  const once = rows.filter((r) => r.kind === "claude").map((r): Row => ({ ...r, ...(r.once ?? r) }));
  const notes = h("div");
  const note = (text: string) => notes.append(h("div", "dash-note", text));
  note(use ? (days ? "Counted as Claude Code's /stats counts this period: from your chat files." : `Claude Code's own totals (its /stats records; days after ${stats!.lastComputedDate} from your chat files).`)
    : "Claude Code has no stats records here yet: counted from your chat files.");
  if (use?.cut) note(`/stats reads only the last 100 MB of a very large chat file for a period, so ${short(use.cut)} tokens are left out here too. All time includes them.`);
  note("≈ cost at API prices. On a Claude subscription you pay your plan, not this.");
  note(`/stats adds an answer's usage once per saved block, and so does this. Counting each answer once, the chat files still on disk come to ≈ ${money(sumRows(once, prices).cost)} for this period.`);
  if (use && codexRows.length) { const c = sumRows(codexRows, prices); note(`Codex (its own logs, not in the figures above): ${short(c.tokens)} tokens${c.cost ? `, ≈ ${money(c.cost)}` : " (no price set for its model)"}.`); }

  const windowBox = h("div", "dash-window");
  const w = currentWindow(data.rows, now);
  const week = sumRows(data.rows.filter((r) => r.kind === "claude" && r.t >= now - 7 * 86_400_000), prices);
  windowBox.append(h("div", "dash-h", "Claude 5-hour window"));
  const live = h("div");
  windowBox.append(live);
  windowBox.append(h("div", "", `Last 7 days: ${short(week.tokens)} tokens, ${week.msgs} answers`));
  windowBox.append(h("div", "dash-note", "Estimate from your local files; your plan's real limits may differ."));
  const limits = codexLimits(data.codexLimits, now);
  const codex = h("div", "dash-window");
  const lines = limits.map(() => h("div"));
  if (limits.length) codex.append(h("div", "dash-h", "Codex limits"), ...lines, h("div", "dash-note", `As Codex last reported them (${new Date(data.codexLimitsAt).toLocaleString()}).`));
  const tick = () => {
    const t = Date.now();
    const cur = currentWindow(data!.rows, t);
    if (!cur) live.textContent = "No window running: nothing in the last five hours.";
    else {
      const s = sumRows(cur.rows, prices);
      live.textContent = `Started ${new Date(cur.start).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${short(s.tokens)} tokens, ${s.msgs} answers · resets in ${countdown(cur.end - t)}`;
    }
    limits.forEach((l, i) => { lines[i].textContent = `${l.label}: ${l.used.toFixed(0)}% used · resets in ${countdown(l.resetsAt - t)}`; });
  };
  tick();
  if (w || limits.length) timer = window.setInterval(tick, 1000);

  const head = h("div", "dash-head");
  head.append(h("div", "ov-title", "Usage"), tabs, button("×", () => view.close(), "about-close"));
  const body: Element[] = [head, totals];
  if (!rows.length && !use?.total) body.push(emptyState("chart", data.rows.length ? "Nothing in this period." : "No Claude Code or Codex session files found yet.", "Start an agent", doAction("newSurface", () => view.close())));
  else {
    if (days !== 1) {
      const zero = { input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 };
      const daily = use ? [...use.days].map(([day, n]): Row => ({ ...zero, input: n, t: new Date(`${day}T12:00`).getTime(), kind: "claude", model: "", cwd: "", chat: "", title: "", msgs: 0 })) : [];
      body.push(chart(buckets(use ? [...daily, ...codexRows] : rows, from, now, prices), !use));
    }
    if (use) body.push(modelTable(use.models));
    body.push(h("div", "dash-note", "Below: from chat files still on disk (they need not add up to the totals above)."));
    body.push(table("By agent", "agent", groupRows(rows, "agent", prices)), ...(use ? [] : [table("By model", "model", groupRows(rows, "model", prices))]),
      table("By project", "project", groupRows(rows, "project", prices)), table("By chat", "chat", groupRows(rows, "chat", prices)));
  }
  body.splice(2, 0, notes, windowBox, codex);
  const foot = `Prices: usage.prices in muxbird.json.` +
    ((use?.unpriced ?? sum.unpriced).length ? ` No price for: ${(use?.unpriced ?? sum.unpriced).join(", ")}.` : "") + ` Read from ${data.files} files${data.skipped ? `, ${data.skipped} skipped` : ""}. Nothing leaves this PC.`;
  body.push(h("div", "dash-note", foot));
  const scroll = view.el.scrollTop;
  view.el.replaceChildren(...body);
  view.el.scrollTop = scroll;
}
