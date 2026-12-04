// Run: node src/snippets.test.ts
import assert from "node:assert/strict";
import { fillSnippet, pasteable } from "./snippets.ts";

const v = { cwd: "C:\\Zoë {{date}}", branch: "main", date: new Date(2026, 11, 4) };
assert.equal(fillSnippet("In {{cwd}} on {{branch}} at {{date}} {{other}}", v), "In C:\\Zoë {{date}} on main at 2026-12-04 {{other}}");
assert.equal(fillSnippet("a\u0003b\n", v), "ab");
assert.equal(pasteable("rm x\nrm y", false), "rm x rm y"); // never runs on paste
assert.equal(pasteable("a\nb", true), "a\nb");
console.log("snippets self-check ok");
