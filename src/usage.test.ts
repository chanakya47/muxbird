// Self-check for usage and cost. Run: node src/usage.test.ts
import assert from "node:assert/strict";
import { priceFor, sumUsage, usageLabel, usageNote, type Price, type Tokens } from "./usage.ts";
import { DEFAULTS } from "./configmodel.ts";

const P = (input: number, output: number, cacheWrite = 0, cacheWrite1h = 0, cacheRead = 0): Price => ({ input, output, cacheWrite, cacheWrite1h, cacheRead });
const prices = { "claude-sonnet-5": P(2, 10), "claude-sonnet-5-5": P(2, 10, 2.5, 4, 0.1), "gpt-5.3-codex": P(1.75, 14, 0, 0, 0.175) };
const T = (t: Partial<Tokens>): Tokens => ({ input: 0, output: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, ...t });

// longest matching key wins; a key must end at "-" or the end of the id
assert.equal(priceFor("claude-sonnet-5-5", prices), prices["claude-sonnet-5-5"]);
assert.equal(priceFor("claude-sonnet-5-5-20261101", prices), prices["claude-sonnet-5-5"]);
assert.equal(priceFor("claude-sonnet-5", prices), prices["claude-sonnet-5"]);
assert.equal(priceFor("claude-sonnet-50", prices), null);
assert.equal(priceFor("codex-auto-review", prices), null);

// the cost: per-token-kind prices, $/M
const s = sumUsage([
  { file: "a", byModel: { "claude-sonnet-5-5": T({ input: 1000, output: 2000, cacheWrite: 10_000, cacheWrite1h: 20_000, cacheRead: 1_000_000 }) } },
  { file: "b", byModel: { "codex-auto-review": T({ input: 500 }) } },
  null,
], prices);
assert.equal(s.tokens, 1_033_500);
// 1000×2 + 2000×10 + 10000×2.5 + 20000×4 + 1e6×0.1 = 2000+20000+25000+80000+100000 = 227000 → $0.227
assert.ok(Math.abs(s.cost - 0.227) < 1e-9);
assert.deepEqual(s.unpriced, ["codex-auto-review"]);
assert.equal(usageLabel(s), "1.0M tok · ~$0.23");
assert.match(usageNote(s), /estimate/);
assert.match(usageNote(s), /no price for codex-auto-review/);
assert.equal(usageLabel({ tokens: 182_000, cost: 1.4, unpriced: [] }), "182k tok · ~$1.40");
assert.equal(usageLabel({ tokens: 500, cost: 0, unpriced: ["x"] }), "500 tok"); // no price at all: no $ shown
assert.equal(usageLabel({ tokens: 0, cost: 0, unpriced: [] }), "");

// the shipped price table: every entry complete, and a few known ids resolve to their own row
const d = DEFAULTS.usage.prices as Record<string, Price>;
for (const [m, p] of Object.entries(d)) {
  for (const f of ["input", "output", "cacheWrite", "cacheWrite1h", "cacheRead"] as const) assert.ok(typeof p[f] === "number" && p[f] >= 0, `${m}.${f}`);
}
assert.equal(priceFor("claude-opus-5-5", d)!.input, 4);
assert.equal(priceFor("claude-sonnet-5-5", d)!.cacheRead, 0.1);
assert.equal(priceFor("claude-opus-4-1", d), null); // older Opus 4/4.1 cost more: no silent wrong price

console.log("usage self-check: all assertions passed");
