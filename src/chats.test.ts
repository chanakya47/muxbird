// Run: node src/chats.test.ts
import assert from "node:assert/strict";
import { ago, openChats, recentChats, resumeCommand, stepChat, isHidden, setHidden, jobDot, matchJob, type PastChat } from "./chats.ts";

assert.equal(resumeCommand({ id: "ab-1_2", kind: "claude" }), "claude --resume ab-1_2");
assert.equal(resumeCommand({ id: "ab", kind: "codex" }), "codex resume ab");
for (const id of ["a b", "x;calc", "$(x)", "", "a".repeat(101)]) assert.equal(resumeCommand({ id, kind: "claude" }), null);
assert.equal(resumeCommand({ id: "a", kind: "aider" }), null);

const c = (id: string, updated: number): PastChat => ({ id, kind: "claude", title: id, updated, cwd: "C:\\a" });
const by = { "C:\\a": [c("1", 10), c("2", 30)], "C:\\b": [c("3", 20), c("2", 30)] };
assert.deepEqual(recentChats(by, ["C:\\a", "C:\\b"], new Set(["1"])).map((x) => x.id), ["2", "3"]);
assert.deepEqual(recentChats(by, ["C:\\none"], new Set()), []);

const open = openChats([{ id: "s", label: "x", kind: "terminal", active: true, agent: { kind: "claude", state: "waiting", since: 0, source: "hook" } }], 180_000);
assert.equal(open[0].waiting, "waiting 3m");
assert.equal(ago(30_000), "<1m");
assert.equal(ago(2 * 86_400_000), "2d");

assert.equal(stepChat(["a", "b", "c"], "c", 1), "a");
assert.equal(stepChat(["a", "b", "c"], "a", -1), "c");
assert.equal(stepChat(["a"], "a", 1), null);
{
  const chat = c("9", 1);
  let hidden = setHidden({}, chat, true);
  assert.ok(isHidden(hidden, { ...chat, cwd: "c:/A/" }), "same folder however it is written");
  assert.ok(!isHidden(hidden, { ...chat, cwd: "C:\\other" }));
  hidden = setHidden(hidden, chat, false);
  assert.ok(!isHidden(hidden, chat));
}
assert.equal(resumeCommand({ id: "x-1", kind: "claude", attach: "ab12" }), "claude attach ab12");
assert.equal(resumeCommand({ id: "x-1", kind: "claude", attach: "ab; rm" }), null);
assert.deepEqual(["working", "done", "blocked", undefined, "odd"].map(jobDot), ["state-working", "state-done", "state-waiting", "state-none", "state-none"]);
{
  const jobs = [{ id: "s-1", attach: "aa11", name: "plan", cwd: "", state: "done" }, { id: "s-2", attach: "bb22", name: "build", cwd: "", state: "working" }];
  assert.equal(matchJob(jobs, "bb22", undefined, undefined)?.name, "build");
  assert.equal(matchJob(jobs, "s-1", undefined, undefined)?.name, "plan");
  assert.equal(matchJob(jobs, "build", undefined, undefined)?.id, "s-2");
  assert.equal(matchJob(jobs, undefined, "s-2", undefined)?.name, "build");
  assert.equal(matchJob(jobs, undefined, undefined, "aa11")?.name, "plan");
  assert.equal(matchJob(jobs, undefined, undefined, "gone"), undefined);
  assert.equal(matchJob([], "aa11", "s-1", "aa11"), undefined);
}
console.log("chats self-check ok");
