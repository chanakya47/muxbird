// Self-check: editing muxbird.json keeps comments and formatting. Run: node src/configedit.test.ts
import assert from "node:assert/strict";
import { setConfigValue, setConfigValues } from "./configedit.ts";
import { parseConfig, template } from "./configmodel.ts";

const base = template([]);
// change one value: every comment line survives, and the file still parses with the new value
const t1 = setConfigValue(base, ["terminal", "fontSize"], 16);
const comments = (t: string) => t.split("\n").filter((l) => l.includes("//")).map((l) => l.slice(l.indexOf("//")));
assert.deepEqual(comments(t1), comments(base));
const p1 = parseConfig(t1);
assert.ok(p1.ok && p1.config.terminal.fontSize === 16);
// only that line changed
const diff = base.split("\n").filter((l, i) => l !== t1.split("\n")[i]);
assert.equal(diff.length, 1);
assert.match(diff[0], /"fontSize"/);

// a string with backslashes, a null, a nested key that doesn't exist yet (a shortcut binding)
const t2 = setConfigValues(t1, [
  [["app", "defaultWorkspacePath"], "C:\\Users\\Zoë Test\\code"],
  [["terminal", "shell"], "cmd"],
  [["shortcuts", "bindings", "splitRight"], ["ctrl+b", "%"]],
]);
const p2 = parseConfig(t2);
assert.ok(p2.ok, p2.ok ? "" : p2.error);
assert.equal(p2.config.app.defaultWorkspacePath, "C:\\Users\\Zoë Test\\code");
assert.equal(p2.config.terminal.shell, "cmd");
assert.deepEqual(p2.config.shortcuts.bindings.splitRight, ["ctrl+b", "%"]);
assert.deepEqual(comments(t2).slice(0, 5), comments(base).slice(0, 5));

// a user's hand-written file with trailing commas and their own comment keeps both
const mine = '{\n  // my font\n  "terminal": { "fontSize": 13, },\n}\n';
const t3 = setConfigValue(mine, ["sidebar", "width"], 300);
assert.ok(t3.includes("// my font") && t3.includes('"fontSize": 13'));
const p3 = parseConfig(t3);
assert.ok(p3.ok && p3.config.sidebar.width === 300 && p3.config.terminal.fontSize === 13);
// removing a key
assert.ok(!setConfigValue(t3, ["sidebar", "width"], undefined).includes('"width"'));
console.log("configedit self-check: all assertions passed");
