// Self-check for the layout and surface helpers. Run: node src/panes.test.ts
import assert from "node:assert/strict";
import {
  activeSurface, allPanes, allSurfaces, detachSurface, findPane, findSurface, insertSurface, minSize, tabsAlways, moveSurface,
  parentOf, removePane, splitPane, tabLabel, equalize, nearestSplit, type Node, type Pane, type Surface,
} from "./panes.ts";

const s = (id: string) => ({ kind: "terminal", id, name: null, title: "", cwd: "" }) as unknown as Surface;
const p = (id: string, ...surfaces: string[]) =>
  ({ kind: "pane", id, surfaces: (surfaces.length ? surfaces : [id + "1"]).map(s), activeSurfaceId: surfaces[0] ?? id + "1" }) as unknown as Pane;
const ids = (n: Node | null) => (n ? allPanes(n).map((x) => x.id).join(",") : "null");
const tabs = (pane: Pane) => pane.surfaces.map((x) => x.id).join(",") + " active=" + pane.activeSurfaceId;

// --- tree: left | (top / bottom)
let root: Node = p("L");
root = splitPane(root, "L", "row", p("T"));
root = splitPane(root, "T", "col", p("B"));
assert.equal(ids(root), "L,T,B");
assert.equal(root.kind === "split" && root.dir, "row");
assert.equal(parentOf(root, "B")?.dir, "col");
assert.equal(findPane(root, "T")?.id, "T");
assert.equal(findPane(root, "X"), null);
assert.equal(splitPane(root, "X", "row", p("Y")), root); // unknown pane: same tree

// left/up: the new pane goes first
const first = splitPane(p("A"), "A", "row", p("N"), true);
assert.equal(ids(first), "N,A");

const r1 = removePane(root, "T")!;
assert.equal(ids(r1), "L,B");
assert.equal(ids(root), "L,T,B"); // not mutated
assert.equal(ids(removePane(root, "L")), "T,B");
assert.equal(removePane(p("A"), "A"), null);
assert.equal(removePane(root, "X"), root);

// minimum sizes: L | (T / (B | B2)); a pane with 2+ tabs needs room for its tab bar
const nested: Node = splitPane(root, "B", "row", p("B2"));
tabsAlways.on = false; // the old behaviour: a bar only with 2+ tabs
assert.equal(minSize(nested, "row"), 80 + 4 + (80 + 4 + 80));
assert.equal(minSize(nested, "col"), 40 + 4 + 40);
assert.equal(minSize(p("X", "x1", "x2"), "col"), 40 + 28);
assert.equal(minSize(p("X", "x1", "x2"), "row"), 80);
tabsAlways.on = true; // tabs.alwaysShow: the bar height counts on every pane
assert.equal(minSize(nested, "col"), (40 + 28) + 4 + (40 + 28));
assert.equal(minSize(p("X", "x1", "x2"), "col"), 40 + 28);
tabsAlways.on = false;

// --- surfaces
const a = p("A", "a1", "a2", "a3");
const b = p("B", "b1");
assert.equal(activeSurface(a)?.id, "a1");
insertSurface(a, s("a4"));
assert.equal(tabs(a), "a1,a2,a3,a4 active=a4");
insertSurface(a, s("a0"), 0);
assert.equal(tabs(a), "a0,a1,a2,a3,a4 active=a0");
insertSurface(a, s("a9"), 99); // clamped to the end
assert.equal(tabs(a), "a0,a1,a2,a3,a4,a9 active=a9");

// removing the active tab activates its right neighbour, else the left one
a.activeSurfaceId = "a2";
assert.equal(detachSurface(a, "a2"), 2);
assert.equal(tabs(a), "a0,a1,a3,a4,a9 active=a3");
a.activeSurfaceId = "a9";
detachSurface(a, "a9");
assert.equal(tabs(a), "a0,a1,a3,a4 active=a4");
detachSurface(a, "a0"); // not active: active stays
assert.equal(tabs(a), "a1,a3,a4 active=a4");
assert.equal(detachSurface(a, "zz"), -1);

// reorder inside a pane: index = position in the final list
moveSurface(a, a, "a1", 2);
assert.equal(tabs(a), "a3,a4,a1 active=a1");
moveSurface(a, a, "a1", 0);
assert.equal(tabs(a), "a1,a3,a4 active=a1");

// move to another pane; the source keeps a valid active tab
a.activeSurfaceId = "a3";
assert.equal(moveSurface(a, b, "a3", 0), true);
assert.equal(tabs(a), "a1,a4 active=a4");
assert.equal(tabs(b), "a3,b1 active=a3");
assert.equal(moveSurface(a, b, "zz", 0), false);

// emptying a pane
moveSurface(b, a, "b1", 1);
moveSurface(b, a, "a3", 9);
assert.equal(b.surfaces.length, 0);
assert.equal(tabs(a), "a1,b1,a4,a3 active=a3");

// lookup across the tree
const tree: Node = splitPane(a, "A", "row", b);
assert.equal(findSurface(tree, "b1")?.pane.id, "A");
assert.equal(findSurface(tree, "nope"), null);
assert.equal(allSurfaces(tree).length, 4);

// labels: name > title > last folder > "Terminal"
assert.equal(tabLabel({ name: "build", title: "pwsh", cwd: "C:\\x" }), "build");
assert.equal(tabLabel({ name: null, title: "vim", cwd: "C:\\x" }), "vim");
assert.equal(tabLabel({ name: null, title: "", cwd: "C:\\code\\proj\\" }), "proj");
assert.equal(tabLabel({ name: "", title: "", cwd: "" }), "Terminal");
assert.equal(tabLabel({ kind: "browser", name: null, title: "Example Domain", cwd: "", url: "https://example.com/" }), "Example Domain");
assert.equal(tabLabel({ kind: "browser", name: null, title: "", cwd: "", url: "http://localhost:8125/x" }), "localhost:8125");
assert.equal(tabLabel({ kind: "browser", name: null, title: "", cwd: "", url: "about:blank" }), "Browser");
assert.equal(tabLabel({ kind: "browser", name: "docs", title: "T", cwd: "", url: "" }), "docs");

// equalize: row(P | col(P | P)) → the left pane gets 1/2, the stacked ones 1/4 each; row(P | row(P | P)) → thirds
const eq1 = splitPane(splitPane(p("A"), "A", "row", p("B")), "B", "col", p("C"));
if (eq1.kind === "split") { eq1.ratio = 0.2; if (eq1.b.kind === "split") eq1.b.ratio = 0.9; }
equalize(eq1);
assert.ok(eq1.kind === "split" && eq1.ratio === 0.5 && eq1.b.kind === "split" && eq1.b.ratio === 0.5);
const eq2 = splitPane(splitPane(p("A"), "A", "row", p("B")), "B", "row", p("C"));
equalize(eq2);
assert.ok(eq2.kind === "split" && Math.abs(eq2.ratio - 1 / 3) < 1e-9 && eq2.b.kind === "split" && eq2.b.ratio === 0.5);

// nearestSplit: L | (T / B): from B the nearest row split is the root, the nearest col split is T/B
assert.equal(nearestSplit(root, "B", "row")?.dir, "row");
assert.equal(nearestSplit(root, "B", "row"), root);
assert.equal(nearestSplit(root, "B", "col"), parentOf(root, "B"));
assert.equal(nearestSplit(root, "L", "col"), null);
assert.equal(nearestSplit(p("X"), "X", "row"), null);

console.log("panes self-check: all assertions passed");

// 9.12: chat name from Claude's terminal title + the window title
{
  const { chatName, windowTitle } = await import("./panes.ts");
  const term = (title: string, name: string | null = null) => ({ kind: "terminal" as const, name, title, cwd: "C:/code/proj" });
  assert.equal(chatName(term("✳ build_FA2")), "build_FA2");
  assert.equal(chatName(term("◐ build_FA2")), "build_FA2"); // spinner while working
  assert.equal(chatName(term("⠂ Three rivers naming")), "Three rivers naming");
  assert.equal(chatName(term("✳ Claude Code")), null); // no name yet
  assert.equal(chatName(term("PS C:\code")), null); // not Claude
  assert.equal(chatName(term("✳ " + "x".repeat(80)))!.length, 60);
  assert.equal(chatName({ kind: "browser", title: "✳ page" }), null);
  assert.equal(windowTitle("FA Agent 2", term("✳ build_FA2")), "Muxbird — FA Agent 2 — build_FA2");
  assert.equal(windowTitle("WS", term("✳ Claude Code")), "Muxbird — WS — Claude Code"); // glyph stripped from the label
  assert.equal(windowTitle("WS", term("")), "Muxbird — WS — proj"); // plain shell → tab label (folder)
  assert.equal(windowTitle("WS", term("✳ beta", "mine")), "Muxbird — WS — beta"); // the chat name wins over a tab rename
  assert.equal(windowTitle("WS", { kind: "browser", name: null, title: "Example Domain", cwd: "", url: "https://example.com" }), "Muxbird — WS — Example Domain");
  assert.equal(windowTitle(undefined, undefined), "Muxbird");
}
