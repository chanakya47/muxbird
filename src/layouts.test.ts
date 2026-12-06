import assert from "node:assert/strict";
import { LAYOUTS, fill, slotCount } from "./layoutspec.ts";

assert.deepEqual(LAYOUTS.map((l) => slotCount(l.spec)), [2, 2, 3, 3, 4, 3]);
assert.deepEqual(fill(1, 3), [0, null, null]);
assert.deepEqual(fill(5, 3), [0, 1, 2]); // the extras are tabs in the last slot
assert.deepEqual(fill(0, 2), [null, null]);
console.log("layouts self-check ok");
