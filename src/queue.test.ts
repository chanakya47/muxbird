// Run: node src/queue.test.ts
import assert from "node:assert/strict";
import { cleanPrompt, newQueue, pendingCount, restoreQueue, startTime, step, whyNoQueue, type Queue } from "./queue.ts";
import type { Agent } from "./agents.ts";

const agent = (state: Agent["state"], since: number, o: Partial<Agent> = {}): Agent => ({ kind: "claude", state, since, source: "hook", sessionId: "s", hook: { state, since }, ...o });
const queue = (...texts: string[]): Queue => ({ ...newQueue(), items: texts.map((t, i) => ({ id: String(i), text: t, status: "waiting" })) });

assert.equal(whyNoQueue(agent("idle", 0)), null);
assert.match(whyNoQueue(null)!, /No agent/);
assert.match(whyNoQueue(agent("idle", 0, { kind: "codex" }))!, /no hook/);
assert.match(whyNoQueue(agent("idle", 0, { source: "process", hook: undefined }))!, /hooks first/);

// done -> send -> working -> done -> next
const q = queue("one", "two");
assert.equal(step(q, agent("working", 0), 0, 10).send, undefined);
assert.equal(step(q, agent("done", 20), 0, 30).send!.text, "one");
assert.equal(step(q, agent("done", 20), 0, 31).send, undefined); // the old "done" doesn't finish the new item
assert.equal(q.items[0].status, "sent");
step(q, agent("working", 40), 0, 41);
step(q, agent("done", 50), 0, 51);
assert.equal(q.items[0].status, "done");
assert.equal(step(q, agent("done", 50), 0, 52).send!.text, "two");
assert.equal(pendingCount(q), 1);

// THE safety case (found live): a question is on screen, the spinner stopped (title says idle), hooks still say
// "working". Nothing may ever be typed; after a moment the queue pauses and says so.
{
  const ask = queue("first", "second");
  step(ask, agent("done", 10), 0, 100);
  const asking = agent("idle", 300, { source: "title", hook: { state: "working", since: 200 } });
  let sent = 0, told = 0;
  for (let t = 1000; t < 60_000; t += 1000) { const r = step(ask, asking, 0, t); sent += r.send ? 1 : 0; told += r.notify ? 1 : 0; }
  assert.deepEqual([sent, told, ask.paused, ask.items[1].status], [0, 1, "needs-you", "waiting"]);
  // nor for a queue that has not sent anything yet
  const fresh = queue("x");
  assert.equal(step(fresh, asking, 0, 1000).send, undefined);
  assert.equal(step(fresh, asking, 0, 9000).send, undefined);
}

// an answer so fast that "working" fell between two ticks still counts
const fast = queue("x", "y");
step(fast, agent("done", 10), 0, 100);
step(fast, agent("done", 600), 0, 1100);
assert.equal(fast.items[0].status, "done");

// a question pauses it, once, and it goes on only after the agent finished
step(q, agent("working", 60), 0, 61);
assert.equal(step(q, agent("waiting", 70), 0, 71).notify, "needs you");
assert.equal(step(q, agent("waiting", 70), 0, 72).notify, undefined);
assert.equal(q.paused, "needs-you");
step(q, agent("working", 80), 0, 81);
step(q, agent("done", 90), 0, 91);
assert.deepEqual([q.items[1].status, q.paused], ["done", null]);

// a waiting agent is never sent to
const w = queue("x");
assert.equal(step(w, agent("waiting", 0), 0, 1).send, undefined);
assert.equal(w.paused, "needs-you");

// a draft typed while the agent was still working holds the queue until the user says so
{
  const d = queue("x");
  const done = agent("done", 100, { hook: { state: "done", since: 100, promptAt: 50 } });
  assert.equal(step(d, done, 70, 300).send, undefined);
  assert.equal(d.held, true);
  d.typedOk = 400; // "Continue"
  assert.ok(step(d, done, 70, 500).send);
}
// not on top of the user's own typing; not on a guess (process / output activity)
assert.equal(step(queue("x"), agent("done", 100), 200, 300).send, undefined);
assert.ok(step(queue("x"), agent("done", 100), 50, 300).send);
assert.equal(step(queue("x"), agent("done", 100, { source: "activity", hook: undefined }), 0, 300).send, undefined);
assert.equal(step(queue("x"), agent("idle", 100, { source: "process", hook: undefined }), 0, 300).send, undefined);

// paused by the user stays paused
const p = { ...queue("x"), paused: "user" as const };
assert.equal(step(p, agent("done", 1), 0, 2).send, undefined);
assert.equal(p.paused, "user");

// the agent never started, or went away
const s = queue("x");
step(s, agent("done", 1), 0, 2);
assert.equal(step(s, agent("done", 1), 0, 2 + 91_000).notify, "the agent didn't start on the prompt");
assert.equal(s.items[0].status, "failed");
const gone = queue("x");
step(gone, agent("done", 1), 0, 2);
assert.equal(step(gone, null, 0, 3).notify, "the agent is gone");

// schedule: waits, then starts; far past = late
const t = { ...queue("x"), startAt: 1000 };
assert.equal(step(t, agent("done", 1), 0, 999).send, undefined);
const on = step(t, agent("done", 1), 0, 1001);
assert.deepEqual([!!on.send, on.late], [true, false]);
assert.equal(step({ ...queue("x"), startAt: 1000 }, agent("done", 1), 0, 1000 + 3_600_000).late, true);

const noon = new Date(2026, 11, 4, 12, 0).getTime();
assert.equal(startTime("13:30", noon), new Date(2026, 11, 4, 13, 30).getTime());
assert.equal(startTime("09:00", noon), new Date(2026, 11, 5, 9, 0).getTime());
assert.equal(startTime("13:30", noon, true), new Date(2026, 11, 5, 13, 30).getTime());
assert.equal(startTime("25:00", noon), null);

assert.equal(cleanPrompt("a\r\nb\u001b[201~\u0003\tc  \n"), "a\nb[201~\tc");

const r = restoreQueue({ items: [{ id: "1", text: "a", status: "done" }, { id: "2", text: "b", status: "sent" }, { id: "3", text: "c", status: "waiting" }, { text: 5 }], startAt: 5 })!;
assert.deepEqual([r.items.map((i) => i.status), r.paused, r.startAt], [["done", "failed", "waiting"], "restart", 5]);
assert.equal(restoreQueue(null), undefined);
assert.equal(restoreQueue({ items: [] }), undefined);
console.log("queue self-check ok");
