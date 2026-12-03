// Runtime regression check: closed terminals must be garbage collected.
// Start a TEST copy of Muxbird (a portable one: it opens and closes tabs) with
//   WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9224
// then: node scripts/leak-check.mjs <path to that copy's mb.exe> [cycles=100] [port=9224]
// Fails if any closed terminal is still alive, or the script heap grew 5 MB or more.
import { execFileSync } from "node:child_process";

const [mbExe, cycles = "100", port = "9224"] = process.argv.slice(2);
if (!mbExe) { console.error("usage: node scripts/leak-check.mjs <mb.exe> [cycles] [port]"); process.exit(3); }
const mb = (...a) => execFileSync(mbExe, a, { encoding: "utf8" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const page = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === "page" && /tauri\.localhost/.test(t.url));
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0; const pending = new Map();
ws.onmessage = (m) => { const d = JSON.parse(m.data); pending.get(d.id)?.(d.result); };
const send = (method, params = {}) => new Promise((r) => { pending.set(++seq, r); ws.send(JSON.stringify({ id: seq, method, params })); });
const value = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result.value;

/** Live xterm input boxes (attached or not): one per terminal that is still in memory. */
async function measure() {
  for (let i = 0; i < 3; i++) await send("HeapProfiler.collectGarbage");
  await sleep(500);
  const proto = (await send("Runtime.evaluate", { expression: "HTMLTextAreaElement.prototype" })).result.objectId;
  const all = (await send("Runtime.queryObjects", { prototypeObjectId: proto })).objects.objectId;
  const alive = (await send("Runtime.callFunctionOn", { objectId: all, returnByValue: true,
    functionDeclaration: "function () { return this.filter((e) => e.classList.contains('xterm-helper-textarea')).length; }" })).result.value;
  await send("Runtime.releaseObject", { objectId: all });
  const heap = await value("performance.memory.usedJSHeapSize / 1048576");
  return { alive, attached: await value("document.querySelectorAll('.xterm-helper-textarea').length"), heap };
}

const pane = () => JSON.parse(mb("list", "--json")).workspaces[0].panes[0];
async function cycle(n) {
  for (let i = 0; i < n; i++) {
    mb("new-tab", "--pane", pane().id, "--name", `leak${i}`);
    await sleep(300);
    const tab = pane().surfaces.find((s) => s.name === `leak${i}`);
    if (tab) mb("close-tab", "--surface", tab.id);
    await sleep(80);
  }
  await sleep(3000);
}

await cycle(5); // warm up: font atlas, lazy modules
const before = await measure();
await cycle(Number(cycles));
const after = await measure();
ws.close();
const grown = after.heap - before.heap;
console.log(`${cycles} cycles: terminals in memory ${before.alive} -> ${after.alive} (on screen ${after.attached}); heap ${before.heap.toFixed(1)} -> ${after.heap.toFixed(1)} MB (${grown.toFixed(1)})`);
// one detached textarea may stay referenced by the browser as the last focused input
const ok = after.alive <= after.attached + 1 && grown < 5;
console.log(ok ? "leak check ok" : "LEAK: closed terminals stay in memory");
process.exit(ok ? 0 : 1);
