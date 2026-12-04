// Run: node src/usagehist.test.ts
import assert from "node:assert/strict";
import { claudeUse, statsCache, buckets, sinceFirst, codexLimits, countdown, currentWindow, dayKey, groupRows, sinceDays, sumRows, type Row } from "./usagehist.ts";

const prices = { m: { input: 1, output: 2, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 } };
const at = (h: number, min = 0, day = 4) => new Date(2026, 11, day, h, min).getTime();
const row = (t: number, o: Partial<Row> = {}): Row => ({ t, kind: "claude", model: "m", cwd: "C:\\a", chat: "c1", title: "Chat one", msgs: 1, input: 1_000_000, output: 500_000, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, ...o });

const s = sumRows([row(at(1)), row(at(2), { model: "unknown" })], prices);
assert.equal(s.tokens, 3_000_000);
assert.equal(s.cost, 2); // only the priced model
assert.deepEqual(s.unpriced, ["unknown"]);
assert.equal(sumRows([], prices).tokens, 0);

const g = groupRows([row(at(1)), row(at(2), { cwd: "c:\\A" }), row(at(1, 0, 3), { chat: "c2", cwd: "C:\\b", title: "" })], "project", prices);
assert.deepEqual(g.map((x) => [x.label, x.msgs]), [["C:\\a", 2], ["C:\\b", 1]]);
assert.deepEqual(groupRows([row(at(1)), row(at(1, 0, 3))], "day", prices).map((x) => x.key), [dayKey(at(1, 0, 3)), dayKey(at(1))]);
assert.equal(groupRows([row(at(1), { title: "" })], "chat", prices)[0].label, "c1");

assert.equal(sinceDays(at(15), 1), at(0));
assert.equal(sinceDays(at(15), 7), new Date(2026, 10, 28).getTime());

// a window starts at the hour of its first message and lasts five hours; the next message after it starts a new one
const w = currentWindow([row(at(1, 30)), row(at(5, 59)), row(at(7, 45)), row(at(8, 15))], at(9))!;
assert.equal(w.start, new Date(at(7, 45) - (at(7, 45) % 3_600_000)).getTime());
assert.equal(w.rows.length, 2);
assert.equal(w.end - w.start, 5 * 3_600_000);
assert.equal(currentWindow([row(at(1))], at(23)), null);
assert.equal(currentWindow([], at(1)), null);
assert.equal(currentWindow([row(at(1), { kind: "codex" })], at(2)), null);

assert.equal(countdown(3_725_000), "1h 02m 05s");
assert.equal(countdown(65_000), "1m 05s");
assert.equal(countdown(-5), "0m 00s");

const limits = codexLimits({ primary: { used_percent: 42, resets_at: at(12) / 1000, window_minutes: 300 }, secondary: { used_percent: 7, resets_at: at(1) / 1000, window_minutes: 10080 } }, at(9));
assert.deepEqual(limits.map((l) => [l.label, l.used]), [["5-hour limit", 42]]);
assert.deepEqual(codexLimits(null, 0), []);
console.log("usage history self-check ok");

{
  const now = at(15);
  const long = (y: number, mo: number, d: number) => row(new Date(y, mo, d, 12).getTime());
  const of = (rows: Row[]) => buckets(rows, sinceFirst(rows, now), now, prices);
  assert.equal(of([]).list.length, 1);
  assert.deepEqual([of([long(2026, 11, 1)]).unit, of([long(2026, 11, 1)]).list.length], ["day", 4]);
  const weeks = of([long(2026, 5, 3), long(2026, 5, 7), long(2026, 11, 4)]);
  assert.equal(weeks.unit, "week");
  assert.equal(weeks.list[0].key, "2026-06-01"); // a Monday
  assert.deepEqual([weeks.list[0].sum.msgs, weeks.list.at(-1)!.sum.msgs], [2, 1]);
  const months = of([long(2025, 0, 31), long(2025, 2, 1), long(2026, 11, 4)]);
  assert.deepEqual([months.unit, months.list.length, months.list[0].key, months.list[1].sum.msgs, months.list[2].sum.msgs], ["month", 24, "2025-01", 0, 1]);
  assert.equal(months.list.reduce((n, b) => n + b.sum.msgs, 0), 3);
  console.log("usage buckets self-check ok");
}

// Claude's own totals: a stats-cache sample; days up to lastComputedDate from it, later days from the transcripts
{
  const stats = statsCache({
    version: 5, lastComputedDate: "2026-12-02",
    dailyModelTokens: [{ date: "2026-11-01", tokensByModel: { m: 1000 } }, { date: "2026-12-02", tokensByModel: { m: 200, x: 50 } }],
    modelUsage: { m: { inputTokens: 100, outputTokens: 300, cacheReadInputTokens: 700, cacheCreationInputTokens: 100 }, x: { inputTokens: 50, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } },
  })!;
  const r = (day: number, o: Partial<Row> = {}) => row(new Date(2026, 11, day, 12).getTime(), { input: 10, output: 20, ...o });
  const rows = [r(2), r(3), r(4), r(4, { kind: "codex" })]; // the 2nd is already in the cache; Codex isn't Claude
  const all = claudeUse(stats, rows, "", prices);
  assert.equal(all.total, 1250 + 60);
  assert.deepEqual([all.split.input, all.split.output, all.split.cacheRead, all.split.cacheWrite], [170, 340, 700, 100]);
  assert.equal(all.first, "2026-11-01");
  const week = claudeUse(stats, rows, "2026-11-28", prices);
  // a range comes from the chat files, not the cache, and skips what /stats doesn't read of a very large file
  assert.deepEqual([week.total, week.days.get("2026-12-02"), week.days.get("2026-12-03"), week.cut], [90, 30, 30, 0]);
  const cut = claudeUse(stats, [r(3, { older: { input: 4, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0 } }), r(3, { model: "x" })], "2026-11-28", prices);
  assert.deepEqual([cut.total, cut.split.input, cut.cut, cut.unpriced], [56, 16, 4, ["x"]]);
  assert.equal(statsCache({ junk: 1 }), null);
  assert.equal(statsCache(undefined), null);
  console.log("claude stats self-check ok");
}
