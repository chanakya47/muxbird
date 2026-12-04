// Run: node src/usagehist.test.ts
import assert from "node:assert/strict";
import { buckets, sinceFirst, codexLimits, countdown, currentWindow, dayKey, groupRows, sinceDays, sumRows, type Row } from "./usagehist.ts";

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
