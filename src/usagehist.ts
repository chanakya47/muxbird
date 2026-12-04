// The usage dashboard's numbers, from the per-15-minute rows Rust reads out of the agents' session files. Pure (no
// DOM, no Tauri): src/usagehist.test.ts.
import { priceFor, total, type Price, type Tokens } from "./usage.ts";

export type Row = Tokens & { once?: Tokens; older?: Tokens; t: number; kind: "claude" | "codex"; model: string; cwd: string; chat: string; title: string; msgs: number };
export type History = { rows: Row[]; codexLimits: unknown; codexLimitsAt: number; files: number; skipped: number; ms: number; stats?: unknown };
export type Sum = Tokens & { tokens: number; cost: number; msgs: number; unpriced: string[] };
export type Group = Sum & { key: string; label: string };

const empty = (): Sum => ({ input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, tokens: 0, cost: 0, msgs: 0, unpriced: [] });

function add(s: Sum, r: Row, prices: Record<string, Price>) {
  s.input += r.input;
  s.output += r.output;
  s.cacheWrite += r.cacheWrite;
  s.cacheWrite1h += r.cacheWrite1h;
  s.cacheRead += r.cacheRead;
  s.tokens += total(r);
  s.msgs += r.msgs;
  const p = priceFor(r.model, prices);
  if (p) s.cost += (r.input * p.input + r.output * p.output + r.cacheWrite * p.cacheWrite + r.cacheWrite1h * p.cacheWrite1h + r.cacheRead * p.cacheRead) / 1e6;
  else if (!s.unpriced.includes(r.model)) s.unpriced.push(r.model);
}

export function sumRows(rows: Row[], prices: Record<string, Price>): Sum {
  const s = empty();
  for (const r of rows) add(s, r, prices);
  return s;
}

/** Local midnight, `days - 1` days ago (so 1 = today only). Calendar arithmetic: right across clock changes. */
export function sinceDays(now: number, days: number): number {
  const d = new Date(now);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - (days - 1)).getTime();
}

export const dayKey = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

export type By = "agent" | "model" | "project" | "chat" | "day";

const keyOf: Record<By, (r: Row) => [string, string]> = {
  agent: (r) => [r.kind, r.kind === "claude" ? "Claude Code" : "Codex"],
  model: (r) => [r.model, r.model],
  project: (r) => [r.cwd.toLowerCase(), r.cwd || "(unknown folder)"],
  chat: (r) => [`${r.kind}:${r.chat}`, r.title || r.chat],
  day: (r) => [dayKey(r.t), dayKey(r.t)],
};

export type Unit = "day" | "week" | "month";
export type Bucket = { key: string; from: number; sum: Sum };

/** The bar chart: one bar per day up to two months, per week (from Monday) up to about a year, else per month.
 *  Empty periods are kept. Calendar arithmetic, so clock changes don't shift rows between bars. */
export function buckets(rows: Row[], from: number, now: number, prices: Record<string, Price>): { unit: Unit; list: Bucket[] } {
  const span = (now - from) / 86_400_000;
  const unit: Unit = span <= 62 ? "day" : span <= 371 ? "week" : "month";
  const start = (t: number) => {
    const d = new Date(t);
    const day = unit === "month" ? 1 : unit === "week" ? d.getDate() - ((d.getDay() + 6) % 7) : d.getDate();
    return new Date(d.getFullYear(), d.getMonth(), day);
  };
  const list: Bucket[] = [];
  for (const d = start(from); d.getTime() <= now; unit === "month" ? d.setMonth(d.getMonth() + 1) : d.setDate(d.getDate() + (unit === "week" ? 7 : 1))) {
    list.push({ key: unit === "month" ? dayKey(d.getTime()).slice(0, 7) : dayKey(d.getTime()), from: d.getTime(), sum: empty() });
  }
  const at = new Map(list.map((b) => [b.from, b]));
  for (const r of rows) {
    const b = at.get(start(r.t).getTime());
    if (b) add(b.sum, r, prices);
  }
  return { unit, list };
}

type Counts = { inputTokens: number; outputTokens: number; cacheReadInputTokens: number; cacheCreationInputTokens: number };
export type StatsCache = { lastComputedDate: string; dailyModelTokens: { date: string; tokensByModel: Record<string, number> }[]; modelUsage: Record<string, Counts> };

export function statsCache(raw: unknown): StatsCache | null {
  const s = raw as StatsCache | null | undefined;
  return s && typeof s.lastComputedDate === "string" && Array.isArray(s.dailyModelTokens) && s.modelUsage && typeof s.modelUsage === "object" ? s : null;
}

export type ModelUse = { model: string; tokens: number; cost: number };
export type ClaudeUse = {
  total: number;
  split: Tokens;
  models: ModelUse[];
  days: Map<string, number>;
  first: string; // oldest day with usage ("" = none)
  cost: number;
  unpriced: string[];
  cut: number; // tokens in this period that /stats' range views don't read (very large chat files)
};

const num = (v: unknown) => (typeof v === "number" && v > 0 ? v : 0);

/** Claude's figures as its /stats screen works them out. All time (`from` = ""): its stats cache up to
 *  `lastComputedDate`, the chat files for later days. A range from day `from`: /stats re-reads the chat files and
 *  takes only the end of a very large one (`older` is what that leaves out); its cache isn't used. */
export function claudeUse(stats: StatsCache, rows: Row[], from: string, prices: Record<string, Price>): ClaudeUse {
  const last = stats.lastComputedDate;
  const zero = (): Tokens => ({ input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 });
  const plus = (a: Tokens, b: Tokens, sign = 1) => { a.input += sign * b.input; a.output += sign * b.output; a.cacheWrite += sign * b.cacheWrite; a.cacheWrite1h += sign * b.cacheWrite1h; a.cacheRead += sign * b.cacheRead; };
  const claude = rows.filter((r) => r.kind === "claude");
  const kinds = new Map<string, Tokens>();
  const kind = (m: string) => kinds.get(m) ?? kinds.set(m, zero()).get(m)!;
  const days = new Map<string, number>();
  const count = (day: string, n: number) => { if (n) days.set(day, (days.get(day) ?? 0) + n); };
  let cut = 0;
  if (from) {
    for (const r of claude) {
      const day = dayKey(r.t);
      if (day < from) continue;
      const k = kind(r.model);
      plus(k, r);
      if (r.older) { plus(k, r.older, -1); cut += total(r.older); }
      count(day, total(r) - (r.older ? total(r.older) : 0));
    }
  } else {
    for (const [m, c] of Object.entries(stats.modelUsage)) {
      // the cache doesn't say how long cache writes live; take the share seen in the chat files
      const seen = claude.filter((r) => r.model === m).reduce((a, r) => [a[0] + r.cacheWrite1h, a[1] + r.cacheWrite + r.cacheWrite1h], [0, 0]);
      const write = num(c.cacheCreationInputTokens), long = seen[1] ? Math.round((write * seen[0]) / seen[1]) : 0;
      plus(kind(m), { input: num(c.inputTokens), output: num(c.outputTokens), cacheRead: num(c.cacheReadInputTokens), cacheWrite: write - long, cacheWrite1h: long });
    }
    for (const d of stats.dailyModelTokens) if (d.date <= last) for (const n of Object.values(d.tokensByModel ?? {})) count(d.date, num(n));
    for (const r of claude) if (dayKey(r.t) > last) { plus(kind(r.model), r); count(dayKey(r.t), total(r)); }
  }
  const unpriced: string[] = [];
  const split = zero();
  const models = [...kinds].map(([model, k]): ModelUse => {
    plus(split, k);
    const p = priceFor(model, prices);
    if (!p) unpriced.push(model);
    const cost = p ? (k.input * p.input + k.output * p.output + k.cacheWrite * p.cacheWrite + k.cacheWrite1h * p.cacheWrite1h + k.cacheRead * p.cacheRead) / 1e6 : 0;
    return { model, tokens: total(k), cost };
  }).filter((m) => m.tokens).sort((a, b) => b.tokens - a.tokens);
  return { total: total(split), split, models, days, first: [...days.keys()].sort()[0] ?? "", cost: models.reduce((n, m) => n + m.cost, 0), unpriced, cut };
}

/** Local midnight of the oldest row (today when there are none): where "All time" starts. */
export const sinceFirst = (rows: Row[], now: number) => sinceDays(rows.reduce((m, r) => (r.t > 0 && r.t < m ? r.t : m), now), 1);

/** Totals per agent / model / project / chat (biggest first) or per day (oldest first). */
export function groupRows(rows: Row[], by: By, prices: Record<string, Price>): Group[] {
  const map = new Map<string, Group>();
  for (const r of rows) {
    const [key, label] = keyOf[by](r);
    let g = map.get(key);
    if (!g) map.set(key, (g = { ...empty(), key, label }));
    add(g, r, prices);
  }
  const all = [...map.values()];
  return by === "day" ? all.sort((a, b) => a.key.localeCompare(b.key)) : all.sort((a, b) => b.cost - a.cost || b.tokens - a.tokens);
}

const HOUR = 3_600_000;
export const WINDOW = 5 * HOUR;

/** Claude's rolling 5-hour window, estimated: a window starts at the hour of the first message after the previous
 *  one ended. null = no window is running now. */
export function currentWindow(rows: Row[], now: number): { start: number; end: number; rows: Row[] } | null {
  let start = -Infinity;
  const claude = rows.filter((r) => r.kind === "claude" && r.t <= now).sort((a, b) => a.t - b.t);
  for (const r of claude) if (r.t >= start + WINDOW) start = Math.floor(r.t / HOUR) * HOUR;
  const end = start + WINDOW;
  if (!(now < end)) return null;
  return { start, end, rows: claude.filter((r) => r.t >= start) };
}

export function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), hh = Math.floor((s % 86400) / 3600), mm = Math.floor((s % 3600) / 60), ss = s % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return d ? `${d}d ${hh}h` : hh ? `${hh}h ${two(mm)}m ${two(ss)}s` : `${mm}m ${two(ss)}s`;
}

export type Limit = { label: string; used: number; resetsAt: number };

/** Codex's own rate-limit figures from its newest session log; a window that has already reset is left out. */
export function codexLimits(raw: unknown, now: number): Limit[] {
  const out: Limit[] = [];
  for (const key of ["primary", "secondary"]) {
    const w = (raw as Record<string, any> | null)?.[key];
    if (!w || typeof w.used_percent !== "number" || typeof w.resets_at !== "number") continue;
    const resetsAt = w.resets_at * 1000;
    if (resetsAt <= now) continue;
    const mins = Number(w.window_minutes) || 0;
    const label = mins >= 1440 ? `${Math.round(mins / 1440)}-day limit` : mins ? `${Math.round(mins / 60)}-hour limit` : key;
    out.push({ label, used: Math.min(100, Math.max(0, w.used_percent)), resetsAt });
  }
  return out;
}

export const short = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
export const money = (n: number) => `$${n < 10 ? n.toFixed(2) : n.toFixed(0)}`;
