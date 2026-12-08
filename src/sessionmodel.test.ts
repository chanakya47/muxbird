// Self-check: live layout → snapshot JSON → restore plan round-trips, and bad input is repaired.
// Run: node src/sessionmodel.test.ts
import assert from "node:assert/strict";
import { capScrollback, countPanes, endAtContent, layoutToJson, planLayout, planSnapshot, type LayoutJson, type SurfaceJson } from "./sessionmodel.ts";
import type { Node, Pane, Surface } from "./panes.ts";

const term = (id: string, cwd: string, name: string | null = null) =>
  ({ kind: "terminal", id, name, cwd, title: "", agent: id === "t2" ? { kind: "claude", sessionId: "abc-123", cwd } : null }) as unknown as Surface;
const web = (id: string, url: string, zoom: number) => ({ kind: "browser", id, name: null, url, zoom, title: "" }) as unknown as Surface;
const pane = (id: string, surfaces: Surface[], active: string) => ({ kind: "pane", id, surfaces, activeSurfaceId: active }) as unknown as Pane;

// row(P0 | col(P1 | P2)) with a dragged ratio; P1 has 3 tabs (one renamed, one browser)
const p0 = pane("p0", [term("t0", "C:\\a")], "t0");
const p1 = pane("p1", [term("t1", "C:\\b", "build"), web("w1", "https://example.com/", 1.25), term("t2", "C:\\c")], "w1");
const p2 = pane("p2", [term("t3", "C:\\d")], "t3");
const tree: Node = {
  kind: "split", id: "s0", dir: "row", ratio: 0.3, el: null, a: p0,
  b: { kind: "split", id: "s1", dir: "col", ratio: 0.6, el: null, a: p1, b: p2 },
};

const toJson = (s: Surface): SurfaceJson =>
  s.kind === "browser"
    ? { kind: "browser", name: s.name, url: s.url, zoom: s.zoom }
    : { kind: "terminal", name: s.name, cwd: s.cwd, scrollback: `scroll of ${s.id}`, agent: (s as any).agent };

const json = layoutToJson(tree, toJson);
const snapText = JSON.stringify({ schemaVersion: 1, savedAt: "2026-11-27T10:00:00Z", activeWorkspace: 1, workspaces: [
  { name: "Main", activePaneIndex: 2, layout: json },
  { name: "Second", activePaneIndex: 0, layout: { pane: { activeSurface: 0, surfaces: [toJson(term("x", "C:\\x"))] } } },
] });
const plan = planSnapshot(snapText);

// the round trip keeps everything
assert.deepEqual(plan.workspaces[0].layout, json);
assert.equal(plan.activeWorkspace, 1);
assert.equal(plan.workspaces[0].activePaneIndex, 2);
assert.equal(countPanes(plan.workspaces[0].layout), 3);
const l = plan.workspaces[0].layout as Extract<LayoutJson, { split: string }>;
assert.equal(l.ratio, 0.3);
const inner = l.b as Extract<LayoutJson, { split: string }>;
assert.equal(inner.split, "col");
assert.equal(inner.ratio, 0.6);
const tabs = (inner.a as Extract<LayoutJson, { pane: unknown }>).pane;
assert.equal(tabs.activeSurface, 1);
assert.deepEqual(tabs.surfaces.map((s) => s.kind), ["terminal", "browser", "terminal"]);
assert.equal(tabs.surfaces[0].name, "build");
assert.deepEqual(tabs.surfaces[1], { kind: "browser", name: null, url: "https://example.com/", zoom: 1.25 });
assert.deepEqual((tabs.surfaces[2] as any).agent, { kind: "claude", sessionId: "abc-123", cwd: "C:\\c" });

// repairs: empty pane, bad ratio, out-of-range indexes, unknown kinds, hostile session ids
const repaired = planLayout({ split: "row", ratio: 7, a: { pane: { surfaces: [] } }, b: { pane: { activeSurface: 9, surfaces: [{ kind: "weird" }, { kind: "terminal", agent: { kind: "claude", sessionId: "x; rm -rf /" } }] } } });
assert.equal((repaired as any).ratio, 0.95);
assert.equal((repaired as any).a.pane.surfaces.length, 1);
assert.equal((repaired as any).b.pane.activeSurface, 1);
assert.equal((repaired as any).b.pane.surfaces[0].kind, "terminal");
assert.equal((repaired as any).b.pane.surfaces[1].agent, null); // not a plain id → never typed into a shell
assert.deepEqual(planLayout(null), { pane: { activeSurface: 0, surfaces: [{ kind: "terminal", name: null, cwd: "", scrollback: "", agent: null }] } });

const p = planSnapshot(JSON.stringify({ schemaVersion: 1, activeWorkspace: 5, workspaces: [{ layout: { split: "row" } }, 3] }));
assert.equal(p.workspaces.length, 1);
assert.equal(p.workspaces[0].name, "Workspace 1");
assert.equal(p.activeWorkspace, 0);
assert.throws(() => planSnapshot("{bad"));
assert.throws(() => planSnapshot(JSON.stringify({ schemaVersion: 2, workspaces: [] })));
assert.throws(() => planSnapshot(JSON.stringify({ hello: 1 })));

// scrollback cap: last N lines, then the oldest lines dropped until it fits
const many = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\r\n");
const capped = capScrollback(many);
assert.equal(capped.split("\r\n").length, 2000);
assert.ok(capped.startsWith("line 1000"));
const big = Array.from({ length: 100 }, (_, i) => `${i}:` + "x".repeat(10000)).join("\r\n");
const cappedBig = capScrollback(big, 2000, 100_000);
assert.ok(cappedBig.length <= 100_000);
assert.ok(cappedBig.endsWith("x".repeat(100)));
assert.ok(cappedBig.includes("99:"));

// trailing cursor moves / mode sets are dropped; colours and text inside stay
assert.equal(endAtContent("a\r\nPS C:\\>\x1b[1C\x1b[?1004h"), "a\r\nPS C:\\>");
assert.equal(endAtContent("x\x1b[31mred\x1b[0m line\r\nend\x1b[5A\x1b[12C"), "x\x1b[31mred\x1b[0m line\r\nend");
assert.equal(endAtContent("plain"), "plain");

// workspace color: kept when valid, missing or bad → none
const colored = planSnapshot(JSON.stringify({ schemaVersion: 1, savedAt: "", activeWorkspace: 0, workspaces: [
  { name: "a", activePaneIndex: 0, layout: { pane: { activeSurface: 0, surfaces: [] } }, color: "teal" },
  { name: "b", activePaneIndex: 0, layout: { pane: { activeSurface: 0, surfaces: [] } } },
  { name: "c", activePaneIndex: 0, layout: { pane: { activeSurface: 0, surfaces: [] } }, color: "url(javascript:x)" },
  { name: "d", activePaneIndex: 0, layout: { pane: { activeSurface: 0, surfaces: [] } }, color: "#A1B2C3" },
] }));
assert.deepEqual(colored.workspaces.map((w) => w.color), ["Teal", null, null, "#a1b2c3"]);

// Phase 11/12: a saved shell and any known agent kind survive; unknown kinds and bad ids are dropped
{
  const first = (extra: object) =>
    (planLayout({ pane: { activeSurface: 0, surfaces: [{ kind: "terminal", name: null, cwd: "C:\\a", scrollback: "", ...extra }] } }) as any).pane.surfaces[0];
  assert.equal(first({ shell: "gitbash" }).shell, "gitbash");
  assert.equal("shell" in first({}), false);
  assert.deepEqual(first({ agent: { kind: "codex", cwd: "C:\\a" } }).agent, { kind: "codex", cwd: "C:\\a" });
  assert.deepEqual(first({ agent: { kind: "claude", sessionId: "s-1", cwd: "C:\\a" } }).agent, { kind: "claude", sessionId: "s-1", cwd: "C:\\a" });
  assert.equal(first({ agent: { kind: "skynet", cwd: "C:\\a" } }).agent, null);
  assert.equal(first({ agent: { kind: "gemini", sessionId: "bad id!", cwd: "" } }).agent, null);
}
assert.equal(planSnapshot("﻿" + JSON.stringify({ schemaVersion: 1, workspaces: [] })).workspaces.length, 0, "BOM snapshot");
console.log("sessionmodel self-check: all assertions passed");

// the chat tree's open/closed state survives a restart; older sessions simply have none
{
  const one = { pane: { activeSurface: 0, surfaces: [] } };
  const p = planSnapshot(JSON.stringify({ schemaVersion: 1, workspaces: [{ name: "a", layout: one, chatsOpen: false, recentOpen: true }, { name: "b", layout: one, tree: true }, { name: "c", layout: one, chatsOpen: "yes" }] }));
  assert.deepEqual(p.workspaces.map((w) => [w.chatsOpen, w.recentOpen]), [[false, true], [undefined, undefined], [undefined, undefined]]); // 1.7.0's `tree` is dropped
  console.log("tree state self-check ok");
}
