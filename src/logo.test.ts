// Self-check (22.2): the logo's word is outlines, not text a fallback font could widen past the viewBox.
// Run: node src/logo.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const svg = readFileSync(new URL("../assets/logo.svg", import.meta.url), "utf8");
assert.ok(!/<text|font-family/.test(svg), "the logo must not depend on a font");
const width = Number(svg.match(/viewBox="0 0 (\d+) 1024"/)![1]);
const xs = [...svg.match(/<path fill="#4a9eff" d="(M1[^"]+)"/)![1].matchAll(/(-?[\d.]+) -?[\d.]+/g)].map((m) => Number(m[1]));
assert.ok(Math.max(...xs) < width - 20, "the word runs past the viewBox");
console.log("logo self-check ok");
