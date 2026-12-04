// Self-check for the agent states. Run: node src/agents.test.ts
import assert from "node:assert/strict";
import { AGENT_INFO, nextAgent, since, titleWorking, type Agent } from "./agents.ts";

let a: Agent | null = null;
a = nextAgent(a, { type: "process", kind: "claude" }, 1);
assert.deepEqual(a, { kind: "claude", state: "idle", since: 1, source: "process" });
// hooks: prompt → working, notification → waiting, stop → done; the session id is kept
a = nextAgent(a, { type: "hook", kind: "claude", event: "session-start", sessionId: "abc-1", cwd: "C:\\x" }, 2);
assert.equal(a!.sessionId, "abc-1");
a = nextAgent(a, { type: "hook", kind: "claude", event: "prompt" }, 3);
assert.equal(a!.state, "working");
a = nextAgent(a, { type: "hook", kind: "claude", event: "notification" }, 4);
assert.deepEqual([a!.state, a!.source, a!.since], ["waiting", "hook", 4]);
// Claude's title isn't spinning while it waits: that must not hide the hook's "waiting"
a = nextAgent(a, { type: "title", working: false }, 5);
assert.equal(a!.state, "waiting");
// the user answered and Claude works again: the spinner says so (any source may report "working")
a = nextAgent(a, { type: "title", working: true }, 6);
assert.deepEqual([a!.state, a!.source], ["working", "title"]);
a = nextAgent(a, { type: "hook", kind: "claude", event: "stop" }, 7);
assert.deepEqual([a!.state, a!.sessionId], ["done", "abc-1"]);
// the same process poll again changes nothing; the process gone = no agent
assert.equal(nextAgent(a, { type: "process", kind: "claude" }, 8), a);
assert.equal(nextAgent(a, { type: "process", kind: null }, 9), null);
assert.equal(nextAgent(a, { type: "hook", kind: "claude", event: "session-end" }, 9), null);

// an agent without hooks (Codex): output activity + its OSC 9 notifications
let c: Agent | null = nextAgent(null, { type: "process", kind: "codex" }, 1);
c = nextAgent(c, { type: "activity", working: true }, 2);
assert.equal(c!.state, "working");
c = nextAgent(c, { type: "activity", working: false }, 3);
assert.equal(c!.state, "done");
c = nextAgent(c, { type: "osc" }, 4);
assert.deepEqual([c!.state, c!.source], ["waiting", "osc"]);
c = nextAgent(c, { type: "activity", working: false }, 5);
assert.equal(c!.state, "waiting"); // quiet doesn't undo the notification
assert.equal(nextAgent(null, { type: "osc" }, 1), null); // a notification alone doesn't make an agent

// since() and titles
assert.equal(since(40_000), "40s");
assert.equal(since(3 * 60_000), "3m");
assert.equal(since(65 * 60_000), "1h 5m");
assert.equal(titleWorking("\u2733 alpha"), false);
assert.equal(titleWorking("\u25D0 alpha"), true);
assert.equal(titleWorking("\u2802 alpha"), true);
assert.equal(titleWorking("PS C:\\x"), null);
// resume commands from the research table
assert.equal(AGENT_INFO.claude.resume("s-1"), "claude --resume s-1");
assert.equal(AGENT_INFO.codex.resume(), "codex resume --last");
assert.equal(AGENT_INFO.amp.resume(), null);
assert.equal(AGENT_INFO.agy.resume("0a1b-2c"), "agy --conversation 0a1b-2c");
assert.equal(AGENT_INFO.agy.resume(), "agy --continue");
assert.equal(AGENT_INFO.hermes.resume("20261203_101500_ab12"), "hermes --resume 20261203_101500_ab12");
assert.equal(AGENT_INFO.hermes.resume(), "hermes --continue");
// Antigravity reports "working" before every model call
assert.equal(nextAgent(null, { type: "hook", kind: "agy", event: "working", sessionId: "c-1" }, 5)!.state, "working");
console.log("agents self-check: all assertions passed");

// the hooks' own word survives title and output guesses (the queue sends on nothing else)
{
  let h = nextAgent(null, { type: "hook", kind: "claude", event: "prompt" }, 10)!;
  h = nextAgent(h, { type: "title", working: true }, 20)!;
  h = nextAgent(h, { type: "title", working: false }, 30)!; // spinner stops: a question is on screen
  assert.equal(h.state, "idle");
  assert.deepEqual(h.hook, { state: "working", since: 10, promptAt: 10 });
  h = nextAgent(h, { type: "hook", kind: "claude", event: "stop" }, 40)!;
  assert.deepEqual(h.hook, { state: "done", since: 40, promptAt: 10 });
  console.log("hook record self-check ok");
}
