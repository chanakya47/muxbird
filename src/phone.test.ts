// Self-check for phone alert timing. Run: node src/phone.test.ts
import assert from "node:assert/strict";
import { RATE_MS, alertTitle, duePhoneAlerts, newTopic, queueAlert, type PendingAlert } from "./phone.ts";

const A = (surfaceId: string, at = 0, title = "t"): PendingAlert => ({ surfaceId, at, title, body: "" });
const all = () => true;

// window focused → nothing sent, pending dropped
let sent = new Map<string, number>();
assert.deepEqual(duePhoneAlerts([A("s1")], 100_000, null, 60_000, all, sent), { send: [], keep: [] });
// away, but not long enough → kept
let r = duePhoneAlerts([A("s1")], 100_000, 50_000, 60_000, all, sent);
assert.equal(r.send.length, 0);
assert.equal(r.keep.length, 1);
// away ≥ 60 s → sent once
r = duePhoneAlerts(r.keep, 111_000, 50_000, 60_000, all, sent);
assert.deepEqual(r.send.map((p) => p.surfaceId), ["s1"]);
assert.equal(r.keep.length, 0);
assert.equal(sent.get("s1"), 111_000);
// the same surface again within 2 min → rate-limited (dropped); another surface still goes out
r = duePhoneAlerts([A("s1"), A("s2")], 111_000 + RATE_MS - 1, 50_000, 60_000, all, sent);
assert.deepEqual(r.send.map((p) => p.surfaceId), ["s2"]);
// after 2 min → s1 may alert again
r = duePhoneAlerts([A("s1")], 111_000 + RATE_MS, 50_000, 60_000, all, sent);
assert.deepEqual(r.send.map((p) => p.surfaceId), ["s1"]);
// no longer relevant (the user answered on another device / the agent moved on) → dropped
sent = new Map();
r = duePhoneAlerts([A("s1"), A("s2")], 200_000, 0, 60_000, (id) => id === "s2", sent);
assert.deepEqual(r.send.map((p) => p.surfaceId), ["s2"]);

// one pending alert per surface, the newest text wins
let q: PendingAlert[] = [];
q = queueAlert(q, A("s1", 1, "old"));
q = queueAlert(q, A("s2", 2));
q = queueAlert(q, A("s1", 3, "new"));
assert.deepEqual(q.map((p) => [p.surfaceId, p.title]), [["s2", "t"], ["s1", "new"]]);

// topics: muxbird- + 16 of [a-z0-9], unbiased rejection of bytes ≥ 252
let calls = 0;
const fake = (n: number) => { calls++; return Uint8Array.from({ length: n }, (_, i) => (i % 2 ? 255 : i)); };
const t = newTopic(fake);
assert.match(t, /^muxbird-[a-z0-9]{16}$/);
assert.equal(t, "muxbird-acegikmoqsuwy024");
assert.ok(calls >= 1);
assert.match(newTopic((n) => crypto.getRandomValues(new Uint8Array(n))), /^muxbird-[a-z0-9]{16}$/);

assert.equal(alertTitle("Claude Code", "Work", "Fix the tests"), "Claude Code needs you — Work / Fix the tests");
assert.equal(alertTitle("Codex", "Work", null), "Codex needs you — Work");

console.log("phone self-check: all assertions passed");
