// Self-check for mb spawn's commands and layout. Run: node src/spawncmd.test.ts
import assert from "node:assert/strict";
import { psQuote, spawnCommand, tilePlan } from "./spawncmd.ts";

assert.equal(psQuote("add a README line"), "'add a README line'");
assert.equal(psQuote("it's $HOME `x`\nnext"), "'it''s $HOME `x` next'"); // nothing expands inside '…' in PowerShell
// PowerShell closes a '…' string at the typographic quotes too, and a lone CR / Ctrl-C / ESC would act in the pane
assert.equal(psQuote("a\u2019; calc; \u2018b"), "'a\u2019\u2019; calc; \u2018\u2018b'");
assert.equal(psQuote("x\ry\u0003z\u001b[A\u0000\u2028w"), "'x y z [A w'");
assert.equal(spawnCommand("claude", "fix it"), "claude 'fix it'");
assert.equal(spawnCommand("gemini", "x"), "gemini -i 'x'");
assert.equal(spawnCommand("aider", "x"), null);

assert.deepEqual(tilePlan(1), []);
assert.deepEqual(tilePlan(2), [[0, "row"]]);
assert.deepEqual(tilePlan(3), [[0, "row"], [1, "row"]]);
assert.deepEqual(tilePlan(4), [[0, "row"], [0, "col"], [1, "col"]]); // 2 × 2
assert.deepEqual(tilePlan(5), [[0, "row"], [1, "row"], [0, "col"], [1, "col"]]); // 3 on top, 2 below
for (let n = 1; n <= 8; n++) assert.equal(tilePlan(n).length, n - 1); // n panes in the end

console.log("spawncmd self-check: all assertions passed");
