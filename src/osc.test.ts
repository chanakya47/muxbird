// Self-check for the OSC parsers. Run: node src/osc.test.ts
import assert from "node:assert/strict";
import { isDeviceAttributesReply, dropText, parseOsc7, parseOsc9, parseOsc777, parseOsc99, shortenHome } from "./osc.ts";

// dropped files: quoted only when needed, space-separated
assert.equal(dropText(["C:\\a.png"]), "C:\\a.png");
assert.equal(dropText(["C:\\My Pics\\b.png", "C:\\c.txt"]), '"C:\\My Pics\\b.png" C:\\c.txt');

assert.ok(isDeviceAttributesReply("\x1b[?1;2c") && isDeviceAttributesReply("\x1b[>0;276;0c"));
assert.ok(!isDeviceAttributesReply("\x1b[12;5R") && !isDeviceAttributesReply("c") && !isDeviceAttributesReply("\x1b[?1;2c\r"));

assert.equal(parseOsc7("file:///C:/Users"), "C:\\Users");
assert.equal(parseOsc7("file:///C:/"), "C:\\");
assert.equal(parseOsc7("file://DESKTOP-1/C:/My%20Code/%C3%A9t%C3%A9"), "C:\\My Code\\été");
assert.equal(parseOsc7("http://x/y"), null);
assert.equal(parseOsc7("file:///C:/bad%E0%A4%A"), null);

assert.deepEqual(parseOsc9("build finished"), { body: "build finished" });
assert.deepEqual(parseOsc9('9;"C:\\Windows"'), { cwd: "C:\\Windows" });
assert.deepEqual(parseOsc9("9;C:\\x"), { cwd: "C:\\x" });
assert.equal(parseOsc9("4;1;50"), null); // progress
assert.deepEqual(parseOsc9("Claude needs your permission; ok?"), { body: "Claude needs your permission; ok?" });

assert.deepEqual(parseOsc777("notify;T;hello-777"), { title: "T", body: "hello-777" });
assert.deepEqual(parseOsc777("notify;T;a;b"), { title: "T", body: "a;b" });
assert.equal(parseOsc777("precmd"), null);

assert.equal(parseOsc99("i=1:d=0;hello-99"), "hello-99");
assert.equal(parseOsc99(";x"), "x");

assert.equal(shortenHome("C:\\Users\\HP", "C:\\Users\\HP"), "~");
assert.equal(shortenHome("c:\\users\\hp\\code", "C:\\Users\\HP"), "~\\code");
assert.equal(shortenHome("C:\\Users\\HPX", "C:\\Users\\HP"), "C:\\Users\\HPX");
assert.equal(shortenHome("C:\\Windows", "C:\\Users\\HP\\"), "C:\\Windows");

console.log("osc self-check: all assertions passed");
