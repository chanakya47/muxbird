// Self-check for the OSC parsers. Run: node src/osc.test.ts
import assert from "node:assert/strict";
import { pasteAction, isDeviceAttributesReply, dropText, parseOsc7, parseOsc9, parseOsc777, parseOsc99, shortenHome } from "./osc.ts";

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

// Ctrl+V (22.1): every image attaches in an agent, even when text or a link comes with it; text paste is unchanged
const alt = { key: "\x1bv" };
assert.deepEqual(pasteAction("", true, [], "claude"), alt);
assert.deepEqual(pasteAction("https://example.com/cat.png", true, [], "claude"), alt);
assert.deepEqual(pasteAction('"C:\\Users\\me\\Pictures\\Screen shot 1.png"', true, [], "claude"), alt);
assert.deepEqual(pasteAction("https://example.com/a", true, [], "codex"), { key: "\x16" });
assert.deepEqual(pasteAction("total\t42\nrow\t7", true, [], "claude"), { text: "total\t42\nrow\t7" }); // Excel cells
assert.deepEqual(pasteAction("some words", true, [], "claude"), { text: "some words" });
assert.deepEqual(pasteAction("https://example.com/cat.png", true, [], null), { text: "https://example.com/cat.png" }); // a shell
assert.deepEqual(pasteAction("", false, ["C:\\a.png", "C:\\b c.png"], "claude"), { paths: ["C:\\a.png", "C:\\b c.png"] });
assert.deepEqual(pasteAction("", false, ["C:\\a.png"], "codex"), { key: "\x16" });
assert.deepEqual(pasteAction("", false, [], null), { key: "\x16" });
console.log("paste self-check ok");
