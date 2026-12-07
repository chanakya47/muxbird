import assert from "node:assert/strict";
import { edgeFor, previewRect, rootEdge, splitFor, zoneOf } from "./dropzone.ts";

const r = { left: 100, top: 50, width: 400, height: 200 };
assert.equal(zoneOf(r, 300, 150), "center");
assert.equal(zoneOf(r, 110, 150), "left");
assert.equal(zoneOf(r, 490, 150), "right");
assert.equal(zoneOf(r, 300, 55), "top");
assert.equal(zoneOf(r, 300, 245), "bottom");
assert.equal(zoneOf(r, 105, 52), "top", "a corner: the nearer edge (by fraction) wins");
assert.equal(zoneOf(r, 100 + 400 * 0.31, 150), "center");
assert.equal(rootEdge(r, 105, 150), "left");
assert.equal(rootEdge(r, 495, 150), "right");
assert.equal(rootEdge(r, 300, 60), "top");
assert.equal(rootEdge(r, 300, 150), null);
assert.equal(rootEdge(r, 50, 150), null, "outside the workspace");
assert.deepEqual(previewRect("left", r), { left: 100, top: 50, width: 200, height: 200 });
assert.deepEqual(previewRect("bottom", r), { left: 100, top: 150, width: 400, height: 100 });
assert.deepEqual(previewRect("right", r, true), { left: 380, top: 50, width: 120, height: 200 });
assert.deepEqual(previewRect("center", r), r);
assert.deepEqual(splitFor("left"), { dir: "row", first: true });
assert.deepEqual(splitFor("bottom"), { dir: "col", first: false });
// a top-row pane's tab strip (y 50..77 of a workspace starting at 50) is inside the 24 px top band: over the strip nothing snaps
assert.equal(rootEdge(r, 300, 60), "top");
assert.equal(edgeFor(r, 300, 60, true), null, "dropping on a tab strip reorders, it does not snap");
assert.equal(edgeFor(r, 105, 150, true), null);
assert.equal(edgeFor(r, 300, 60, false), "top", "elsewhere in the band it still snaps");
console.log("dropzone self-check ok");
