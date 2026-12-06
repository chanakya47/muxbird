import assert from "node:assert/strict";
import { order, startIndex, step, touch } from "./mru.ts";

const alive = (id: string) => id !== "gone";
assert.deepEqual(touch(["a", "b", "c"], "c", alive), ["c", "a", "b"]);
assert.deepEqual(touch(["a", "gone", "b"], "x", alive), ["x", "a", "b"]);
assert.equal(touch(Array.from({ length: 60 }, (_, i) => `t${i}`), "n", alive).length, 50);
assert.deepEqual(order(["b", "z"], ["a", "b", "c"]), ["b", "a", "c"]);
assert.equal(startIndex(1, 1), 0);
assert.equal(startIndex(5, 1), 1);
assert.equal(startIndex(5, -1), 4);
assert.equal(step(4, 5, 1), 0);
assert.equal(step(0, 5, -1), 4);
console.log("mru self-check ok");
