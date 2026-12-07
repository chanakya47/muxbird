// Self-check for dispatchmodel.ts: node src/dispatchmodel.test.ts
import assert from "node:assert/strict";
import { allFinished, assignParts, autoMode, chefText, chefTarget, conflictMessage, dispatchTiles, effectiveAgent, findPage, fileUrl, needsAnswer, uniqueSlug, fallbackParts, launchCommand, nextPartState, parseGoalBox, parsePlan, parsePlanned, pill, planDispatches, summarize, taskText, validModel } from "./dispatchmodel.ts";

// the goal box
assert.deepEqual(parseGoalBox("Study for the exam: maths, science, history, civics"), { goal: "Study for the exam", parts: ["maths", "science", "history", "civics"] });
assert.deepEqual(parseGoalBox("Build it\nfrontend\nbackend; tests"), { goal: "Build it", parts: ["frontend", "backend", "tests"] });
assert.deepEqual(parseGoalBox("Just a goal"), { goal: "Just a goal", parts: [] });
assert.deepEqual(parseGoalBox("Goal:"), { goal: "Goal", parts: [] });
assert.deepEqual(parseGoalBox("  \n\n"), { goal: "", parts: [] });
assert.equal(parseGoalBox("g: a,b,c,d,e,f,g,h,i,j").parts.length, 8); // at most 8
assert.deepEqual(parseGoalBox("g: a,, ,b").parts, ["a", "b"]);
assert.equal(parseGoalBox("g: a\u0000b\u001b[31m").parts[0].includes("\u0000"), false);

// the planner's reply: envelope, fence, bare, junk
const arr = '[{"title":"A","instruction":"do a"},{"title":"B","instruction":"do b"}]';
assert.equal(parsePlan(arr).length, 2);
assert.equal(parsePlan(JSON.stringify({ result: "Here:\n```json\n" + arr + "\n```" })).length, 2);
assert.equal(parsePlan(JSON.stringify({ result: arr, total_cost_usd: 0.1 }))[1].title, "B");
for (const bad of ["", "no list here", "[]", "[1,2]", '{"result":"nothing"}', "[{"]) assert.throws(() => parsePlan(bad), bad);
assert.equal(parsePlan(JSON.stringify(Array.from({ length: 12 }, (_, i) => ({ title: "t" + i, instruction: "" })))).length, 8);

// launch commands (they go into a shell: only safe model names)
assert.equal(launchCommand("claude", "opus"), "claude --model opus");
assert.equal(launchCommand("codex", "gpt-5.5"), "codex -m gpt-5.5");
assert.equal(launchCommand("claude", ""), "claude");
assert.equal(launchCommand("agy", "gemini-4-hydrogen-high"), "agy --model gemini-4-hydrogen-high");
assert.equal(launchCommand("opencode", "opencode/big-pickle"), "opencode -m opencode/big-pickle");
assert.equal(launchCommand("agy", ""), "agy");

// 29.1: the simple box (planner reply with a shared plan, automatic code/no-code, one part per chip, fallbacks)
const planned = parsePlanned(JSON.stringify({ result: '```json\n{"plan":"index.html + app.js","parts":[{"title":"Page","instruction":"html"},{"title":"Timer","instruction":"js"}]}\n```' }));
assert.equal(planned.plan, "index.html + app.js");
assert.equal(planned.parts.length, 2);
assert.equal(parsePlanned('[{"title":"A","instruction":""}]').plan, ""); // a bare array still works
assert.equal(parsePlanned('{"plan":"p","parts":[{"title":"A"}]}').parts[0].title, "A");
for (const bad of ["", "nothing", '{"plan":"p"}', '{"plan":"p","parts":[]}']) assert.throws(() => parsePlanned(bad), bad);
assert.equal(autoMode("ok"), "code");
for (const s of ["none", "parent", "nocommits", ""]) assert.equal(autoMode(s), "nocode", s); // a parent repo is never used
const chips = [{ agent: "claude", model: "sonnet" }, { agent: "codex", model: "" }];
assert.deepEqual(assignParts([{ title: "a", instruction: "" }, { title: "b", instruction: "x" }], chips).map((p) => p.agent), ["claude", "codex"]);
assert.deepEqual(assignParts([{ title: "a", instruction: "" }, { title: "b", instruction: "" }, { title: "c", instruction: "" }], chips).map((p) => p.agent), ["claude", "codex", "claude"]);
assert.deepEqual(assignParts([{ title: "a", instruction: "" }], []), []);
assert.deepEqual(fallbackParts("Study: maths, science"), [{ title: "maths", instruction: "" }, { title: "science", instruction: "" }]);
assert.equal(fallbackParts("Just a goal"), null);
assert.match(conflictMessage(["a.js", "b.js"], [{ title: "Page", files: ["a.js"] }, { title: "Timer", files: ["a.js", "b.js"] }]), /a\.js \(changed by Page and Timer\), b\.js\. Nothing was overwritten/);
assert.match(taskText("g", { title: "p", instruction: "" }, [], "code", "", "use app.js"), /^Shared goal: g\nShared plan \(all agents use these names\):\nuse app\.js\nYour part: p\n/);
for (const m of ["a b", "x;rm", "$(x)", "a&b", "a|b", "`x`", "x\n", "a".repeat(61)]) assert.equal(launchCommand("claude", m), null, m);
assert.equal(launchCommand("rm", ""), null);
assert.ok(validModel("claude-opus-4-1") && validModel("sonnet[1m]") && !validModel("a'b"));

// the task text
const t = taskText("Study", { title: "Maths", instruction: "Do algebra" }, ["Science", "History"], "nocode", "C:\\x\\dispatch\\study\\maths.md");
assert.equal(t, "Shared goal: Study\nYour part: Maths\nDo algebra\nWork only on your part. Other agents handle: Science, History.\nWrite your final result to C:\\x\\dispatch\\study\\maths.md");
assert.match(taskText("g", { title: "p", instruction: "" }, [], "code", ""), /^Shared goal: g\nYour part: p\nWork only on your part\.\nCommit your work on your branch when done\.$/);
assert.match(chefText("g", "nocode", [{ title: "a", where: "f.md", ok: true }, { title: "b", where: "g.md", ok: false }], "g"), /b: g\.md \(finished without a result\)[\s\S]*dispatch\/g\/FINAL\.md$/);
assert.match(chefText("g", "code", [], "s"), /dispatch\/s\/final and resolve conflicts carefully; do not push$/);

// layouts: every n makes n panes
for (let n = 1; n <= 8; n++) assert.equal(dispatchTiles(n).length + 1, n, `n=${n}`);
assert.deepEqual(dispatchTiles(3), [[0, "row"], [1, "col"]]); // 1 + 2
assert.deepEqual(dispatchTiles(4), [[0, "row"], [0, "col"], [1, "col"]]); // 2 × 2

// the board
const A = (state: string, since: number) => ({ state, since, source: "hook" });
assert.equal(nextPartState("starting", false, null, 0, false), "starting");
assert.equal(nextPartState("starting", true, A("working", 5), 4, false), "working");
assert.equal(nextPartState("working", true, A("waiting", 6), 4, false), "waiting");
assert.equal(nextPartState("waiting", true, A("working", 7), 4, false), "working");
assert.equal(nextPartState("working", true, A("done", 3), 4, true), "working"); // stopped BEFORE the task went in: not done
assert.equal(nextPartState("working", true, A("done", 9), 4, true), "done");
assert.equal(nextPartState("working", true, A("done", 9), 4, false), "noresult");
assert.equal(nextPartState("done", true, A("working", 9), 4, true), "done"); // final states stay
// run 20 safety gaps: a quiet agent is only "probably done"; a manual part waits for the user's Send task
assert.equal(nextPartState("working", true, { state: "done", since: 9, source: "activity" }, 4, true), "probably");
assert.equal(nextPartState("probably", true, { state: "working", since: 10, source: "activity" }, 4, true), "working");
assert.equal(nextPartState("ready", false, null, 0, false), "ready");
assert.equal(allFinished(["done", "probably"]), false); // "probably done" never finishes the dispatch (no notification, no head chef)
assert.equal(nextPartState("failed", true, A("working", 9), 4, true), "failed");
assert.equal(summarize(["done", "done", "done", "noresult"]), "3 done, 1 without result");
assert.equal(summarize(["done", "failed"]), "1 done, 1 didn't start");
assert.ok(allFinished(["done", "failed"]) && !allFinished(["done", "working"]) && !allFinished([]));
assert.equal(pill(["done", "working", "starting", "noresult"]), "⇶ 1/4 done");
assert.equal(pill(["failed", "failed", "failed"]), "⇶ 0/3 done"); // bug found in run 20: all-failed showed "3/3 done"

// saved dispatches: garbage in, nothing thrown
assert.deepEqual(planDispatches(null, 3), []);
assert.deepEqual(planDispatches([1, "x", { parts: "no" }, { parts: [], workspace: 0 }], 3), []);
const good = { id: "d1", goal: "g", slug: "g", mode: "code", workspace: 1, parts: [{ title: "a", agent: "claude", model: "opus", state: "working", sent: true, sentAt: 1, startedAt: 1, endedAt: 0, surface: 2 }, { title: "b", model: "a;b", state: "bogus" }] };
const got = planDispatches([good, { ...good, workspace: 9 }], 3);
assert.equal(got.length, 1); // workspace 9 doesn't exist
assert.equal(got[0].parts[1].model, ""); // unsafe model dropped
assert.equal(got[0].parts[1].state, "failed"); // unknown state can't pretend to be running
assert.equal(got[0].mode, "code");
console.log("dispatchmodel self-check: all assertions passed");

// run 20: a 90 ms "done" from the Stop hook, replaced by a title "idle", must still finish the part
{
  const stop = { state: "done", since: 2000, source: "hook" }, idle = { state: "idle", since: 2090, source: "title" };
  const eq = (a: unknown, b: unknown, m: string) => assert.deepEqual(a, b, m);
  eq(effectiveAgent(idle, stop, 1000), stop, "latched done wins over a later idle");
  eq(effectiveAgent(idle, stop, 3000), idle, "a done from before the task was sent is ignored");
  eq(effectiveAgent({ state: "waiting", since: 2100, source: "hook" }, stop, 1000)?.state, "waiting", "a prompt still wins");
  eq(effectiveAgent(null, undefined, 0), null, "nothing seen");
}

// run 20: the head chef's result is found (FINAL.md next to the parts' files / the final branch)
{
  assert.deepEqual(chefTarget("nocode", "x", { file: "D:\\w\\dispatch\\x\\a.md" }), { file: "D:\\w\\dispatch\\x\\FINAL.md" });
  assert.deepEqual(chefTarget("nocode", "x", { file: "/w/dispatch/x/a.md" }), { file: "/w/dispatch/x/FINAL.md" });
  assert.deepEqual(chefTarget("code", "x", { root: "R", base: "main" }), { root: "R", base: "main", branch: "dispatch/x/final" });
}


// Run 22: a trust question on screen = the part needs the user (never "ready" / "didn't start")
assert.equal(needsAnswer("Quick safety check: Is this a project you created\n> No, exit\n  Yes, I trust this folder and its repository"), true);
assert.equal(needsAnswer("Trust this folder? Codex can read, edit\n1. Trust and continue"), true);
assert.equal(needsAnswer("PS D:/x> claude --model sonnet"), false);
assert.equal(needsAnswer("Do you trust the files in this folder?"), true);
assert.equal(needsAnswer("trust this folder\n" + "line\n".repeat(40)), false); // scrolled away: not asking any more

// Run 22: Open result finds index.html in a sub-folder
assert.equal(findPage(["README.md", "pomodoro/index.html", "pomodoro/app.js"]), "pomodoro/index.html");
assert.equal(findPage(["a/b.html", "src/notindex.html"]), undefined);
assert.equal(findPage(["Index.HTML"]), "Index.HTML");

// Run 22: the same goal again must not collide with the first dispatch's branches
assert.equal(uniqueSlug("build-a-one-page-pom", 1), "build-a-one-page-pom");
assert.equal(uniqueSlug("build-a-one-page-pom", 2), "build-a-one-page-p-2");
assert.equal(uniqueSlug("build-a-one-page-pom", 12), "build-a-one-page--12".replace("--", "-"));
assert.ok(uniqueSlug("a-very-long-slug-name-here", 3).length <= 20);
assert.equal(uniqueSlug("x", 2), "x-2");

// Run 23: a path with # ? % or non-English letters must reach the browser whole
assert.equal(fileUrl(String.raw`C:\My App\index.html`), "file:///C:/My%20App/index.html");
assert.equal(fileUrl(String.raw`D:\C# stuff\50%\what?\index.html`), "file:///D:/C%23%20stuff/50%25/what%3F/index.html");
assert.equal(fileUrl(String.raw`D:\café\p.html`), "file:///D:/caf%C3%A9/p.html");
assert.equal(new URL(fileUrl(String.raw`D:\C# stuff\index.html`)).pathname, "/D:/C%23%20stuff/index.html");
