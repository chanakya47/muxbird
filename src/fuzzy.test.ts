// Self-check for the palette's fuzzy matching. Run: node src/fuzzy.test.ts
import assert from "node:assert/strict";
import { fuzzyFilter, fuzzyScore } from "./fuzzy.ts";

// tiers
assert.ok(fuzzyScore("split rig", "Split right")! >= 2900); // prefix
assert.ok(fuzzyScore("rig", "Split right")! >= 1900 && fuzzyScore("rig", "Split right")! < 2900); // word start
assert.ok(fuzzyScore("srt", "Split right")! >= 900 && fuzzyScore("srt", "Split right")! < 1900); // anywhere
assert.equal(fuzzyScore("xyz", "Split right"), null);
assert.equal(fuzzyScore("tirps", "Split right"), null); // order matters
assert.equal(fuzzyScore("", "anything"), 0);
// multi-word queries match word starts in order, across punctuation
assert.ok(fuzzyScore("go api", "Go to tab: api-server — Workspace 2")! >= 1900);
assert.ok(fuzzyScore("tab api", "Go to tab: api-server — Workspace 2")! >= 1900);
assert.ok(fuzzyScore("ws 2", "Go to tab: api-server — Workspace 2") === null || fuzzyScore("ws 2", "Go to tab: api-server — Workspace 2")! < 1900);

// ranking: prefix > word start > anywhere, then shorter first, then original order
const items = ["New tab", "Split right", "Split browser right", "Move tab to the pane right", "Reopen closed tab"];
assert.deepEqual(fuzzyFilter("split r", items, (s) => s), ["Split right", "Split browser right"]);
assert.deepEqual(fuzzyFilter("tab", items, (s) => s).slice(0, 2), ["New tab", "Reopen closed tab"]);
assert.deepEqual(fuzzyFilter("right", items, (s) => s), ["Split right", "Split browser right", "Move tab to the pane right"]);
assert.deepEqual(fuzzyFilter("", ["b", "a"], (s) => s), ["b", "a"]);

console.log("fuzzy self-check: all assertions passed");
