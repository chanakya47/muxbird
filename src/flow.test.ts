import { OutputFlow } from "./flow.ts";
import assert from "node:assert/strict";

const KB = 1024;
const make = (backlog?: number) => {
  const st = { hidden: false, sent: 0, ready: true };
  const f = new OutputFlow((b) => { if (!st.ready) return false; st.sent += b; return true; }, () => st.hidden, backlog);
  return { st, f };
};

{ // visible: acknowledged only after the terminal parsed it, in blocks of 32 KB
  const { st, f } = make();
  const done = [f.arrive(16 * KB), f.arrive(16 * KB), f.arrive(16 * KB)];
  assert.equal(st.sent, 0);
  done[0](); assert.equal(st.sent, 0);
  done[1](); assert.equal(st.sent, 32 * KB);
  done[2](); assert.equal(st.sent, 32 * KB); // 16 KB wait for the next block
}
{ // hidden: acknowledged on arrival, never twice
  const { st, f } = make();
  st.hidden = true;
  const d = f.arrive(64 * KB);
  assert.equal(st.sent, 64 * KB);
  d(); assert.equal(st.sent, 64 * KB);
}
{ // becoming hidden releases what a visible page had not parsed yet; the late callbacks don't count again
  const { st, f } = make();
  const d = [f.arrive(32 * KB), f.arrive(32 * KB)];
  st.hidden = true; f.becameHidden();
  assert.equal(st.sent, 64 * KB);
  d[0](); d[1]();
  assert.equal(st.sent, 64 * KB);
}
{ // hidden with a full backlog: no early acknowledgement (the program is slowed), the drain releases it
  const { st, f } = make(64 * KB);
  st.hidden = true;
  f.arrive(64 * KB); // early (the backlog was empty)
  assert.equal(st.sent, 64 * KB);
  const late = f.arrive(32 * KB); // backlog is full now
  assert.equal(st.sent, 64 * KB);
  late(); assert.equal(st.sent, 96 * KB);
}
{ // the shell isn't started yet: nothing is lost, it is sent with the next block
  const { st, f } = make();
  st.ready = false;
  f.arrive(40 * KB)(); assert.equal(st.sent, 0);
  st.ready = true;
  f.arrive(1 * KB)(); assert.equal(st.sent, 41 * KB);
}
console.log("flow: ok");
