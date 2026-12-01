// Self-check for key strings, bindings and conflicts. Run: node src/keys.test.ts
import assert from "node:assert/strict";
import { canonical, findConflicts, formatBinding, formatKey, parseBindingValue, parseKey } from "./keys.ts";

// parsing (case and modifier order don't matter; canonical order is ctrl, alt, shift)
assert.equal(parseKey("ctrl+shift+t"), "ctrl+shift+KeyT");
assert.equal(parseKey("Shift+Ctrl+T"), "ctrl+shift+KeyT");
assert.equal(parseKey("ctrl+alt+shift+]"), "ctrl+alt+shift+BracketRight");
assert.equal(parseKey("alt+1"), "alt+Digit1");
assert.equal(parseKey("f5"), "F5");
assert.equal(parseKey("ctrl+f12"), "ctrl+F12");
assert.equal(parseKey("ctrl+alt+left"), "ctrl+alt+ArrowLeft");
assert.equal(parseKey("ctrl+alt+shift+pagedown"), "ctrl+alt+shift+PageDown");
assert.equal(parseKey("ctrl+shift+,"), "ctrl+shift+Comma");
assert.equal(parseKey("ctrl+shift+="), "ctrl+shift+Equal");
assert.equal(parseKey("ctrl+shift+-"), "ctrl+shift+Minus");
assert.equal(parseKey("ctrl+alt+shift+enter"), "ctrl+alt+shift+Enter");
assert.equal(parseKey("c"), "KeyC");
for (const bad of ["", "cmd+t", "ctrl+", "ctrl+shift+tt", "ctrl+f25", "hyper+x", "ctrl++"]) assert.equal(parseKey(bad), null, bad);

// event → canonical (what the keydown handler builds)
assert.equal(canonical({ code: "KeyT", ctrl: true, alt: false, shift: true }), "ctrl+shift+KeyT");
assert.equal(canonical({ code: "F5", ctrl: false, alt: false, shift: false }), "F5");

// formatting round-trips
for (const s of ["ctrl+shift+t", "ctrl+alt+shift+]", "alt+1", "f5", "ctrl+alt+left", "ctrl+shift+,", "ctrl+alt+shift+pagedown", "c"]) {
  assert.equal(formatKey(parseKey(s)!), s);
}
assert.equal(formatBinding(["ctrl+KeyB", "KeyC"]), "ctrl+b c");

// config values
assert.deepEqual(parseBindingValue("ctrl+shift+t"), { ok: true, bindings: [["ctrl+shift+KeyT"]] });
assert.deepEqual(parseBindingValue(["ctrl+b", "c"]), { ok: true, bindings: [["ctrl+KeyB", "KeyC"]] });
for (const none of [null, "", "none"]) assert.deepEqual(parseBindingValue(none), { ok: true, bindings: [] });
assert.equal(parseBindingValue(["a", "b", "c"]).ok, false);
assert.equal(parseBindingValue(42).ok, false);
assert.equal(parseBindingValue("ctrl+wat").ok, false);

// conflicts: same key in a shared context; terminal vs browser is fine; a key that's also a chord prefix
const k = (s: string) => [parseKey(s)!];
assert.deepEqual(findConflicts([
  { id: "renameTab", when: "terminal", bindings: [k("ctrl+shift+r")] },
  { id: "reloadPage", when: "browser", bindings: [k("ctrl+shift+r"), k("f5")] },
]), []);
assert.equal(findConflicts([
  { id: "a", when: "always", bindings: [k("ctrl+shift+r")] },
  { id: "b", when: "browser", bindings: [k("ctrl+shift+r")] },
]).length, 1);
assert.equal(findConflicts([
  { id: "a", when: "always", bindings: [k("ctrl+b")] },
  { id: "b", when: "always", bindings: [["ctrl+KeyB", "KeyC"]] },
]).length, 1);
assert.deepEqual(findConflicts([
  { id: "a", when: "always", bindings: [["ctrl+KeyB", "KeyD"]] },
  { id: "b", when: "always", bindings: [["ctrl+KeyB", "KeyC"]] },
]), []);

console.log("keys self-check: all assertions passed");
