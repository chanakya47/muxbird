// Run: node src/templates.test.ts
import assert from "node:assert/strict";
import { fromWorkspace, parseSnippets, parseTemplates, toWorkspace } from "./templates.ts";
import type { WorkspaceJson } from "./sessionmodel.ts";

const ws: WorkspaceJson = { name: "w", activePaneIndex: 0, layout: { split: "row", ratio: 0.3333,
  a: { pane: { activeSurface: 0, surfaces: [{ kind: "terminal", name: "api", cwd: "C:\\Zoë", scrollback: "old", agent: null }] } },
  b: { pane: { activeSurface: 0, surfaces: [{ kind: "terminal", name: null, cwd: "C:\\other", scrollback: "", agent: null }, { kind: "browser", name: null, url: "http://localhost:5173", zoom: 1 }] } } } };
const t = fromWorkspace("Web", "C:\\Zoë", ws, (i) => ["claude --model opus", "", ""][i]);
const [parsed] = parseTemplates(JSON.parse(JSON.stringify([t])));
assert.deepEqual(parsed, t); // round trip through the file
const back = toWorkspace(parsed);
assert.deepEqual(back.commands, ["claude --model opus", null, null]);
assert.equal(JSON.stringify(back.ws.layout).includes("old"), false); // no scrollback in a template
assert.equal(back.ws.layout.hasOwnProperty("split"), true);

assert.throws(() => parseTemplates([{ name: "x", layout: { tabs: [{ kind: "terminal", command: "a\nrm -rf ." }] } }]), /one line/);
assert.throws(() => parseTemplates([{ name: "x", layout: { tabs: [{ kind: "browser", url: "file:///c:/" }] } }]), /http/);
assert.throws(() => parseTemplates([{ name: "x", layout: { tabs: [] } }]), /tabs/);
assert.throws(() => parseTemplates([t, t]), /two templates/);
assert.deepEqual(parseTemplates([]), []);
assert.deepEqual(parseSnippets([{ name: "a", text: "b\u0003" }]), [{ name: "a", text: "b" }]);
assert.throws(() => parseSnippets([{ text: "x" }]), /snippet 1/);
console.log("templates self-check ok");
