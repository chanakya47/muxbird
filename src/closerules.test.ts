// Run: node src/closerules.test.ts
import assert from "node:assert/strict";
import { quitQuestion, shouldAskOnClose } from "./closerules.ts";

const old = `{ "app": {\n    "closeToTray": false,           // the window's × hides to the tray; quit from the tray menu or Ctrl+Alt+Shift+Q\n  } }`;
assert.equal(shouldAskOnClose(null, "{}", false), true);
assert.equal(shouldAskOnClose(null, "{}", true), true); // null always means "ask"
assert.equal(shouldAskOnClose(false, old, false), true); // an untouched pre-1.7 file
assert.equal(shouldAskOnClose(false, old, true), false);
assert.equal(shouldAskOnClose(false, `{ "app": { "closeToTray": false } }`, false), false); // the user's own choice
assert.equal(shouldAskOnClose(true, old, false), false);
assert.equal(shouldAskOnClose(false, null, false), false);
assert.equal(quitQuestion(2, 5), "2 agents are still working. Quit anyway?");
assert.equal(quitQuestion(1, 0), "1 agent is still working. Quit anyway?");
assert.equal(quitQuestion(0, 1), "1 terminal is still running a command. Quit Muxbird anyway?");
assert.equal(quitQuestion(0, 0), null);
console.log("close rules self-check ok");
