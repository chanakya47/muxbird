// Self-check for the closed-terminal memory leak (see disposeWebgl in terminal.ts). The runtime check, against a
// running app, is scripts/leak-check.mjs.
// Run: node src/webglleak.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const term = read("./terminal.ts");
// every WebGL dispose goes through disposeWebgl (the only direct .dispose() on an addon is inside it)
assert.equal(term.match(/\b(w|webgl)\??\.dispose\(\)/g)?.length, 1, "dispose the WebGL addon only through disposeWebgl");
assert.ok(term.indexOf("setWebgl(false); // before term.dispose()") > 0, "release WebGL before term.dispose()");

// the private names the workaround reaches for still exist, and upstream still has the bug
const renderer = read("../node_modules/@xterm/addon-webgl/src/WebglRenderer.ts");
const addon = read("../node_modules/@xterm/addon-webgl/src/WebglAddon.ts");
assert.match(addon, /this\._renderer = /, "addon-webgl changed: re-check the leak workaround");
assert.match(renderer, /_cursorBlinkStateManager: MutableDisposable<CursorBlinkStateManager> = new MutableDisposable\(\)/,
  "addon-webgl now manages its blink timer differently: remove disposeWebgl if upstream fixed the leak");
console.log("webgl leak self-check ok");
