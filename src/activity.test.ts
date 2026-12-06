// Self-check for activity.ts (pure parts). It touches Tauri only inside record(), which is not called here.
// node src/activity.test.ts
import assert from "node:assert/strict";
(globalThis as any).window = globalThis; // @tauri-apps/api/core reads window at import
const { dayOf, firstLine, makeEvent, parseEvents } = await import("./activity.ts");

assert.equal(dayOf(new Date(2026, 11, 6, 23, 59).getTime()), "2026-12-06"); // local day, zero padded
assert.equal(dayOf(new Date(2026, 0, 5).getTime()), "2026-01-05");
assert.equal(firstLine("\n\n  Allow Bash(git push)?  \nsecond line"), "Allow Bash(git push)?");
assert.equal(firstLine("x".repeat(500)).length, 160);
const e = makeEvent("waiting", "s1", { ws: "W", chat: "C", agent: "claude", tokens: 12 }, "Allow it?\nsecret second line", 5);
assert.deepEqual(e, { t: 5, kind: "waiting", surface: "s1", ws: "W", chat: "C", agent: "claude", text: "Allow it?", tokens: 12 });
assert.equal(makeEvent("closed", "s2", null, undefined, 6).ws, "");
// bad lines never throw; order is by time
const lines = ['{"t":9,"kind":"done"}', "{broken", "", '{"t":"x","kind":"a"}', "[]", "null", '{"t":3,"kind":"working","text":5,"tokens":"7"}', '{"t":4,"kind":"started","ws":"W"}'];
const got = parseEvents(lines);
assert.deepEqual(got.map((x: any) => x.t), [3, 4, 9]);
assert.equal(got[0].text, undefined); // a non-string text is dropped
assert.equal(got[0].tokens, undefined);
console.log("activity self-check: all assertions passed");
