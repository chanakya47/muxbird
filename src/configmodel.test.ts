// Self-check for muxbird.json parsing. Run: node src/configmodel.test.ts
import assert from "node:assert/strict";
import { DEFAULTS, cellSpacingFix, conptyWidth, throttleLatest, canFit, sizeGate, withSymbolFallback, changedPaths, parseConfig, stripJsonc, template, workspaceStartFolder } from "./configmodel.ts";

// JSONC: comments and trailing commas go, strings are untouched, positions/lines are kept
const src = `{
  // a comment
  "a": "http://x/*not a comment*/", /* block
  comment */ "b": [1, 2,],
  "c": "quote \\" // still a string",
}`;
const s = stripJsonc(src);
assert.equal(s.length, src.length);
assert.equal(s.split("\n").length, src.split("\n").length);
assert.deepEqual(JSON.parse(s), { a: "http://x/*not a comment*/", b: [1, 2], c: 'quote " // still a string' });
assert.deepEqual(JSON.parse(stripJsonc(`{"x": [1, /* c */ ] , // t\n}`)), { x: [1] });

// empty file / partial file → defaults filled in
// a UTF-8 BOM (PowerShell 5, some editors) must not drop the settings (Run 25 bug)
{
  const bom = parseConfig("﻿" + `{ "theme": "light", "sidebar": { "width": 300 } }`);
  assert.ok(bom.ok && bom.config.sidebar.width === 300, "BOM file is read");
  assert.ok(parseConfig("﻿").ok, "a BOM alone = empty file");
}
const empty = parseConfig("");
assert.ok(empty.ok && empty.config.terminal.fontSize === 14);
const partial = parseConfig(`{ "terminal": { "fontSize": 16, "colors": { "background": "#000000" } }, "sidebar": { "width": 300 } }`);
assert.ok(partial.ok);
if (partial.ok) {
  assert.equal(partial.config.terminal.fontSize, 16);
  assert.equal(partial.config.terminal.colors.background, "#000000");
  assert.equal(partial.config.terminal.colors.foreground, "#e5e5e5");
  assert.equal(partial.config.terminal.lineHeight, 1.2);
  assert.equal(partial.config.sidebar.width, 300);
  assert.equal(partial.config.sidebar.visible, true);
  assert.deepEqual(partial.warnings, []);
}

// unknown keys → warnings, not errors
const unk = parseConfig(`{ "terminal": { "fontSiz": 16 }, "extra": 1 }`);
assert.ok(unk.ok);
if (unk.ok) assert.deepEqual(unk.warnings, ['unknown key "terminal.fontSiz" (ignored)', 'unknown key "extra" (ignored)']);

// errors, with the line number
const bad = (text: string, re: RegExp) => {
  const r = parseConfig(text);
  assert.equal(r.ok, false, text);
  if (!r.ok) assert.match(r.error, re);
};
bad(`{\n  "terminal": {\n    "fontSize": "16"\n  }\n}`, /^terminal\.fontSize: expected a number \(line 3\)$/);
bad(`{\n  "terminal": {\n    "fontSize": 16\n    "lineHeight": 1\n  }\n}`, /\(line 4\)$/); // missing comma
bad(`{ "terminal": { "fontSize": 200 } }`, /from 6 to 72/);
bad(`{ "terminal": { "cursorStyle": "beam" } }`, /block, bar, underline/);
bad(`{ "terminal": { "colors": { "background": "red" } } }`, /hex color/);
bad(`{ "terminal": { "colors": { "ansi": ["#000000"] } } }`, /16 hex colors/);
bad(`{ "terminal": { "shell": 5 } }`, /path string or null/);
bad(`{ "sidebar": { "width": 250.5 } }`, /integer/);
bad(`{ "browser": { "searchUrl": "https://x.com/?q=" } }`, /\{query\}/);
bad(`{ "browser": { "hostsToOpenInApp": "localhost" } }`, /array of strings/);
bad(`{ "shortcuts": { "bindings": [] } }`, /actionId/);
bad(`[]`, /one JSON object/);

// terminal.theme + the explicit paths
const th = parseConfig(`{ "terminal": { "theme": "windows-terminal:One Half Dark", "colors": { "background": "#000000" } } }`);
assert.ok(th.ok && th.config.terminal.theme === "windows-terminal:One Half Dark");
if (th.ok) assert.deepEqual(th.explicit, ["terminal", "terminal.theme", "terminal.colors", "terminal.colors.background"]);
assert.ok(parseConfig(`{ "terminal": { "theme": "ghostty" } }`).ok);
bad(`{ "terminal": { "theme": "dracula" } }`, /windows-terminal/);

// changed paths: the template sets every key, but only real changes count
const tpl = parseConfig(template([]).replace('"background": "#1e1e1e"', '"background": "#000000"'));
assert.ok(tpl.ok);
if (tpl.ok) {
  const ch = changedPaths(tpl.config, tpl.explicit);
  assert.ok(ch.includes("terminal.colors.background"));
  assert.ok(!ch.includes("terminal.colors.foreground") && !ch.includes("terminal.fontSize") && !ch.includes("terminal.colors.ansi"));
}

// app.defaultWorkspacePath: a folder or null; the start folder falls back to the user folder (undefined)
const dw = parseConfig(`{ "app": { "defaultWorkspacePath": "D:\\\\Code" } }`);
assert.ok(dw.ok && dw.config.app.defaultWorkspacePath === "D:\\Code");
assert.ok(parseConfig(`{ "app": { "defaultWorkspacePath": null } }`).ok);
bad(`{ "app": { "defaultWorkspacePath": 5 } }`, /folder path or null/);
assert.equal(workspaceStartFolder("D:\\Code", true), "D:\\Code"); // set
assert.equal(workspaceStartFolder(null, true), undefined); // null → %USERPROFILE%
assert.equal(workspaceStartFolder("Z:\\missing", false), undefined); // missing → %USERPROFILE%

// cell width: round the font's advance UP to whole device pixels (as Windows Terminal), never down
assert.equal(cellSpacingFix(8.203125, 1.25), 1); // Cascadia Mono 14px @125% = 10.25 device px → 11, not 10
assert.equal(cellSpacingFix(9.375, 1.25), 1); // 16px @125% = 11.72 → 12
assert.equal(cellSpacingFix(8, 1), 0); // already whole pixels
assert.equal(cellSpacingFix(8, 1.25), 0);

// ConPTY widths (measured): sequences add up like ConPTY's own cursor column
{
  const v11: Record<number, number> = { 0x2744: 1, 0xfe0f: 0, 0x2764: 1, 0x31: 1, 0x20e3: 0, 0x1f44d: 2, 0x1f3fd: 2, 0x1f468: 2, 0x200d: 0, 0x1f469: 2, 0x1f467: 2, 0x65: 1, 0x301: 0, 0x1d400: 1, 0x1f1fa: 1, 0x1f1f8: 1, 0x1fae0: 1, 0x2728: 2, 0x4e2d: 2, 0x276f: 1 };
  const w = (...cps: number[]) => cps.reduce((n, c) => n + conptyWidth(c, (x) => v11[x]), 0);
  assert.equal(w(0x2744, 0xfe0f), 2); // ❄️
  assert.equal(w(0x2764, 0xfe0f), 2); // ❤️
  assert.equal(w(0x31, 0xfe0f, 0x20e3), 3); // 1️⃣
  assert.equal(w(0x1f44d, 0x1f3fd), 4); // 👍🏽
  assert.equal(w(0x1f468, 0x200d, 0x1f469, 0x200d, 0x1f467), 8); // 👨‍👩‍👧
  assert.equal(w(0x65, 0x301), 2); // é (combining)
  assert.equal(w(0x1d400), 1); // 𝐀 (not an emoji)
  assert.equal(w(0x1f1fa, 0x1f1f8), 4); // 🇺🇸
  assert.equal(w(0x1fae0), 2); // 🫠 (newer than Unicode 11)
  assert.equal(w(0x2728), 2); // ✨
  assert.equal(w(0x4e2d), 2); // 中
  assert.equal(w(0x276f), 1); // ❯
}

// symbol fallback: added once, before the generic family
assert.equal(withSymbolFallback("Cascadia Mono, Consolas, monospace"), "Cascadia Mono, Consolas, Segoe UI Symbol, monospace");
assert.equal(withSymbolFallback("JetBrains Mono"), "JetBrains Mono, Segoe UI Symbol");
assert.equal(withSymbolFallback("Cascadia Mono, Segoe UI Symbol, monospace"), "Cascadia Mono, Segoe UI Symbol, monospace");

// resize throttle: a burst of 10 sizes within 100 ms → at most one send per 100 ms, and the last size always wins
{
  let t = 0; const queue: { at: number; f: () => void }[] = []; const sent: [number, number][] = [];
  const fakeTimer = ((f: () => void, ms: number) => { queue.push({ at: t + ms, f }); return 0; }) as unknown as typeof setTimeout;
  const run = (until: number) => { for (;;) { queue.sort((a, b) => a.at - b.at); const q = queue[0]; if (!q || q.at > until) break; queue.shift(); t = q.at; q.f(); } t = until; };
  const send = throttleLatest<number>(100, (v) => sent.push([t, v]), () => t, fakeTimer);
  for (let i = 1; i <= 10; i++) { send(i); run(t + 10); }
  run(1000);
  assert.deepEqual(sent.map(([, v]) => v), [1, 10]); // the first right away, then only the final size
  assert.ok(sent[1][0] - sent[0][0] >= 100);
}

// app.globalHotkey: key syntax or null
const hk = parseConfig(`{ "app": { "globalHotkey": null } }`);
assert.ok(hk.ok && hk.config.app.globalHotkey === null);
assert.ok(parseConfig(`{ "app": { "globalHotkey": "ctrl+alt+f9" } }`).ok);
bad(`{ "app": { "globalHotkey": "hyper+x" } }`, /or null/);

// shell: a path or null; shortcuts are passed through for the registry to check
const ok = parseConfig(`{ "terminal": { "shell": "cmd.exe", "shellArgs": ["/k"] }, "shortcuts": { "bindings": { "newSurface": ["ctrl+b", "c"], "splitRight": null } } }`);
assert.ok(ok.ok);
if (ok.ok) {
  assert.equal(ok.config.terminal.shell, "cmd.exe");
  assert.deepEqual(ok.config.shortcuts.bindings, { newSurface: ["ctrl+b", "c"], splitRight: null });
}

// the template parses back to exactly the defaults (shortcut lines are commented out)
const t = template([{ id: "newSurface", title: "New tab", keys: "ctrl+shift+t" }, { id: "splitRight", title: "Split right", keys: "ctrl+shift+d" }]);
const back = parseConfig(t);
assert.ok(back.ok, back.ok ? "" : back.error);
if (back.ok) {
  assert.deepEqual(back.config, DEFAULTS);
  assert.deepEqual(back.warnings, []);
}
// …and uncommenting a shortcut line gives a valid binding
const t2 = t.replace(`// "newSurface":`, `"newSurface":`);
const r2 = parseConfig(t2);
assert.ok(r2.ok && r2.config.shortcuts.bindings.newSurface === "ctrl+shift+t");

console.log("configmodel self-check: all assertions passed");

// resize (22.3): never fit or send a near-zero size, and send only changes
assert.ok(canFit(800, 600) && !canFit(0, 0) && !canFit(160, 28));
const got: string[] = [];
const gate = sizeGate({ cols: 80, rows: 24 }, (s) => got.push(`${s.cols}x${s.rows}`));
for (const [cols, rows] of [[80, 24], [2, 1], [100, 30], [100, 30], [5, 30], [80, 24]]) gate({ cols, rows });
assert.deepEqual(got, ["100x30", "80x24"]);
console.log("resize self-check ok");

{
  const old = '{ "sidebar": { "chatTree": "expanded"           // chats under each workspace: "expanded", "collapsed" or "off"\n } }';
  const chosen = '{ "sidebar": { "chatTree": "expanded" } }';
  const tree = (t: string) => { const r = parseConfig(t); return r.ok ? r.config.sidebar.chatTree : r.error; };
  assert.deepEqual([tree(old), tree(chosen), tree("{}")], ["collapsed", "expanded", "collapsed"]);
  console.log("chat tree default self-check ok");
}
