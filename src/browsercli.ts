// `mb browser …` subcommands (CDP via browser.rs; page helpers via helpers.js, see browser_eval).
import { invoke } from "@tauri-apps/api/core";
import { allSurfaces, type BrowserSurface, type Pane } from "./panes";
import {
  focusSurface, locateSurface, newTab, splitAt, closeSurface, activeWorkspace, activePane, type Workspace,
} from "./workspaces";
import { navigate, back, forward, reload, zoom, devtools, focusWebview } from "./browser";

export type BrowserReq = { sub: string; pos: string[]; flags: Record<string, string> };
type Result = { text: string; data: unknown };
type Target = { ws: Workspace; pane: Pane; surface: BrowserSurface };

// --- plumbing -------------------------------------------------------------------------------------------------

const js = (v: unknown) => JSON.stringify(v);
const ev = <T = unknown>(s: BrowserSurface, expression: string) => invoke<T>("browser_eval", { surfaceId: s.id, expression });
async function cdp<T = any>(s: BrowserSurface, method: string, params: object = {}): Promise<T> {
  return JSON.parse(await invoke<string>("browser_cdp", { surfaceId: s.id, method, paramsJson: js(params) }));
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const withTimeout = <T>(p: Promise<T>, ms: number) => Promise.race([p, sleep(ms).then(() => undefined)]);

async function pendingDialog(s: BrowserSurface): Promise<string> {
  const d = await invoke<{ type: string; message: string } | null>("browser_pending_dialog", { surfaceId: s.id });
  return d ? `\nJS ${d.type} dialog open: "${d.message}" (answer with: mb browser dialog accept|dismiss)` : "";
}

/** Real mouse click at the element's center. A click that opens a JS dialog blocks the page, so we don't wait forever. */
async function clickAt(s: BrowserSurface, target: string, clickCount = 1) {
  const p = await ev<{ x: number; y: number }>(s, `window.__mb.center(${js(target)})`);
  const base = { x: p.x, y: p.y, button: "left" };
  await cdp(s, "Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
  for (let i = 1; i <= clickCount; i++) {
    await cdp(s, "Input.dispatchMouseEvent", { ...base, type: "mousePressed", clickCount: i });
    await withTimeout(cdp(s, "Input.dispatchMouseEvent", { ...base, type: "mouseReleased", clickCount: i }), 1500);
  }
}

const KEYS: Record<string, [key: string, code: string, vk: number, text?: string]> = {
  enter: ["Enter", "Enter", 13, "\r"], tab: ["Tab", "Tab", 9], escape: ["Escape", "Escape", 27], esc: ["Escape", "Escape", 27],
  backspace: ["Backspace", "Backspace", 8], delete: ["Delete", "Delete", 46], space: [" ", "Space", 32, " "],
  arrowup: ["ArrowUp", "ArrowUp", 38], arrowdown: ["ArrowDown", "ArrowDown", 40], arrowleft: ["ArrowLeft", "ArrowLeft", 37],
  arrowright: ["ArrowRight", "ArrowRight", 39], up: ["ArrowUp", "ArrowUp", 38], down: ["ArrowDown", "ArrowDown", 40],
  left: ["ArrowLeft", "ArrowLeft", 37], right: ["ArrowRight", "ArrowRight", 39], home: ["Home", "Home", 36],
  end: ["End", "End", 35], pageup: ["PageUp", "PageUp", 33], pagedown: ["PageDown", "PageDown", 34],
};
const MODS: Record<string, number> = { alt: 1, control: 2, ctrl: 2, meta: 4, shift: 8 };
const MODKEYS: Record<string, [key: string, code: string, vk: number]> = { shift: ["Shift", "ShiftLeft", 16], control: ["Control", "ControlLeft", 17], ctrl: ["Control", "ControlLeft", 17], alt: ["Alt", "AltLeft", 18], meta: ["Meta", "MetaLeft", 91] };
const EDIT_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", v: "paste", x: "cut", z: "undo", y: "redo" };

/** "Control+a", "Enter", "Shift+Tab", "x" → a CDP key event description. */
export function parseKey(spec: string) {
  const parts = spec.split("+").filter(Boolean);
  const last = parts.pop() ?? "";
  let modifiers = 0;
  for (const m of parts) {
    const bit = MODS[m.toLowerCase()];
    if (bit === undefined) throw new Error(`unknown modifier '${m}' (use Control, Shift, Alt, Meta)`);
    modifiers |= bit;
  }
  // a modifier on its own (keydown Shift ... keyup Shift): the key itself, which also sets its own modifier bit while down
  const own = MODKEYS[last.toLowerCase()];
  if (own) return { key: own[0], code: own[1], vk: own[2], text: undefined, modifiers: modifiers | MODS[last.toLowerCase()], ownBit: MODS[last.toLowerCase()] };
  const named = KEYS[last.toLowerCase()];
  if (named) return { key: named[0], code: named[1], vk: named[2], text: modifiers & 3 ? undefined : named[3], modifiers };
  if ([...last].length !== 1) throw new Error(`unknown key '${last}'`);
  const ch = last;
  const up = ch.toUpperCase();
  const code = /[a-z]/i.test(ch) ? `Key${up}` : /\d/.test(ch) ? `Digit${ch}` : "";
  const command = modifiers === 2 ? EDIT_COMMANDS[ch.toLowerCase()] : undefined;
  return { key: ch, code, vk: up.charCodeAt(0), text: modifiers & 3 ? undefined : ch, modifiers, commands: command ? [command] : undefined };
}

async function keyEvent(s: BrowserSurface, spec: string, which: "down" | "up" | "press") {
  const k = parseKey(spec);
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, modifiers: k.modifiers };
  if (which !== "up") {
    await withTimeout(cdp(s, "Input.dispatchKeyEvent", { ...base, type: k.text ? "keyDown" : "rawKeyDown", text: k.text, commands: k.commands }), 1500);
  }
  // releasing a modifier key: its own bit is no longer set
  if (which !== "down") await withTimeout(cdp(s, "Input.dispatchKeyEvent", { ...base, modifiers: k.modifiers & ~(("ownBit" in k ? k.ownBit : 0) ?? 0), type: "keyUp" }), 1500);
}

// --- targets ------------------------------------------------------------------------------------------------------

const browsersIn = (ws: Workspace) => allSurfaces(ws.root).filter((s): s is BrowserSurface => s.kind === "browser" && !s.exited);

/** --surface, else the caller pane's browser tab, else the workspace's most recently used browser. */
export function resolveBrowser(explicit: Target | null, caller: { ws: Workspace; pane: Pane } | null): Target {
  if (explicit) return explicit;
  const ws = caller?.ws ?? activeWorkspace();
  if (ws) {
    const inPane = caller?.pane.surfaces.find((s): s is BrowserSurface => s.kind === "browser" && !s.exited);
    const mru = browsersIn(ws).find((s) => s.id === ws.lastBrowserId) ?? browsersIn(ws)[0];
    const s = inPane ?? mru;
    const loc = s && locateSurface(s.id);
    if (s && loc) return { ws: loc.ws, pane: loc.pane, surface: s };
  }
  throw new Error("no browser surface (use mb browser open)");
}

// --- the subcommands -----------------------------------------------------------------------------------------------

const MUTATING = new Set([
  "navigate", "back", "forward", "reload", "click", "dblclick", "hover", "focus", "check", "uncheck", "scroll-into-view",
  "type", "fill", "press", "keydown", "keyup", "select", "scroll", "open", "open-split",
]);

function need(pos: string[], n: number, usage: string) {
  if (pos.length < n) throw new Error(`usage: mb browser ${usage}`);
}

export async function browserCommand(
  req: BrowserReq, explicit: Target | null, caller: { ws: Workspace; pane: Pane } | null,
): Promise<Result> {
  const { sub, pos, flags } = req;
  const f = (k: string) => flags[k];
  const has = (k: string) => k in flags;

  // commands that create a browser don't need one
  if (sub === "open" || sub === "open-split") {
    need(pos, 1, `${sub} URL`);
    const ws = caller?.ws ?? activeWorkspace();
    const pane = caller?.pane ?? (ws && activePane(ws));
    if (!ws || !pane) throw new Error("no workspace");
    const s = (sub === "open"
      ? await newTab(ws, pane, { kind: "browser", url: pos[0] })
      : (await splitAt(ws, pane.id, has("down") ? "col" : "row", false, "browser", pos[0])).surface) as BrowserSurface;
    return done(s, `opened ${s.id}`, { surfaceId: s.id });
  }

  const t = resolveBrowser(explicit, caller);
  const s = t.surface;

  async function done(surface: BrowserSurface, text: string, data: unknown): Promise<Result> {
    let extra = await pendingDialog(surface).catch(() => "");
    if (has("snapshot-after") && MUTATING.has(sub) && !extra) {
      await sleep(300);
      const snap = await ev<{ text: string }>(surface, `window.__mb.snapshot({ interactive: true })`);
      extra += `\n${snap.text}`;
      if (data && typeof data === "object") (data as any).snapshot = snap.text;
    }
    return { text: text + extra, data };
  }
  const ok = (text: string, data: unknown = {}) => done(s, text, data);

  switch (sub) {
    // --- navigate
    case "identify":
      return ok(`${s.id}  ${s.title}  ${s.url}`, { surfaceId: s.id, url: s.url, title: s.title });
    case "navigate":
      need(pos, 1, "navigate URL");
      await navigate(s, pos[0]);
      return ok(`navigating to ${s.url}`, { url: s.url });
    case "back": await back(s); return ok("back");
    case "forward": await forward(s); return ok("forward");
    case "reload": await reload(s, has("hard")); return ok(has("hard") ? "hard reload" : "reload");
    case "url": return ok(s.url, { url: s.url });
    case "focus-webview": focusSurface(s.id); focusWebview(s); return ok("focused");
    case "zoom": {
      const dir = { in: 1, out: -1, reset: 0 }[pos[0] as "in" | "out" | "reset"];
      if (dir === undefined) throw new Error("usage: mb browser zoom in|out|reset");
      zoom(s, dir);
      return ok(`${Math.round(s.zoom * 100)}%`, { zoom: s.zoom });
    }
    case "devtools": await devtools(s); return ok("devtools opened");

    // --- wait
    case "wait": {
      const timeout = Number(f("timeout-ms") ?? 10000);
      if (!Number.isFinite(timeout)) throw new Error("usage: mb browser wait [--selector S] [--text T] [--timeout-ms N] (N must be a number)"); // NaN would wait for ever
      const checks: string[] = [];
      if (f("load-state")) checks.push(`document.readyState === ${js(f("load-state"))}`);
      if (f("selector")) checks.push(`(() => { try { const e = document.querySelector(${js(f("selector"))}); return !!e && window.__mb.visible(e); } catch { return false; } })()`);
      if (f("text")) checks.push(`document.body.innerText.includes(${js(f("text"))})`);
      if (f("url-contains")) checks.push(`location.href.includes(${js(f("url-contains"))})`);
      if (f("function")) checks.push(`!!(${f("function")})`);
      if (!checks.length) checks.push(`document.readyState === "complete"`);
      const expr = `(async () => ${checks.map((c) => `(${c})`).join(" && ")})()`;
      const t0 = Date.now();
      for (;;) {
        const r = await ev<boolean>(s, expr).catch(() => false);
        if (r) return ok(`ready after ${Date.now() - t0}ms`, { elapsedMs: Date.now() - t0 });
        if (Date.now() - t0 > timeout) throw new Error(`timeout after ${timeout}ms waiting for ${checks.join(" && ")}`);
        await sleep(100);
      }
    }

    // --- interact
    case "click": need(pos, 1, "click TARGET"); await clickAt(s, pos[0]); return ok(`clicked ${pos[0]}`);
    case "dblclick": need(pos, 1, "dblclick TARGET"); await clickAt(s, pos[0], 2); return ok(`double-clicked ${pos[0]}`);
    case "hover": {
      need(pos, 1, "hover TARGET");
      const p = await ev<{ x: number; y: number }>(s, `window.__mb.center(${js(pos[0])})`);
      await cdp(s, "Input.dispatchMouseEvent", { type: "mouseMoved", x: p.x, y: p.y });
      return ok(`hovering ${pos[0]}`);
    }
    case "focus": need(pos, 1, "focus TARGET"); await ev(s, `window.__mb.focus(${js(pos[0])})`); return ok(`focused ${pos[0]}`);
    case "check":
    case "uncheck": {
      need(pos, 1, `${sub} TARGET`);
      const want = sub === "check";
      if ((await ev<boolean>(s, `window.__mb.checked(${js(pos[0])})`)) !== want) await clickAt(s, pos[0]);
      return ok(`${pos[0]} is ${(await ev<boolean>(s, `window.__mb.checked(${js(pos[0])})`)) ? "checked" : "unchecked"}`);
    }
    case "scroll-into-view": need(pos, 1, "scroll-into-view TARGET"); await ev(s, `window.__mb.scrollIntoView(${js(pos[0])})`); return ok("scrolled");
    case "type": {
      need(pos, 2, "type TARGET TEXT");
      await clickAt(s, pos[0]);
      await keyEvent(s, "Control+End", "press"); // the click put the caret at the element's centre: type appends, like typing after fill
      for (const ch of pos[1]) {
        const k = ch === "\n" ? KEYS.enter : null;
        await cdp(s, "Input.dispatchKeyEvent", { type: "keyDown", key: k ? k[0] : ch, text: k ? "\r" : ch, windowsVirtualKeyCode: k ? 13 : ch.toUpperCase().charCodeAt(0) });
        await cdp(s, "Input.dispatchKeyEvent", { type: "keyUp", key: k ? k[0] : ch, windowsVirtualKeyCode: k ? 13 : ch.toUpperCase().charCodeAt(0) });
      }
      return ok(`typed ${pos[1].length} chars into ${pos[0]}`);
    }
    case "fill": need(pos, 2, "fill TARGET TEXT"); await ev(s, `window.__mb.fill(${js(pos[0])}, ${js(pos[1])})`); return ok(`filled ${pos[0]}`);
    case "press": need(pos, 1, "press KEY"); await keyEvent(s, pos[0], "press"); return ok(`pressed ${pos[0]}`);
    case "keydown": need(pos, 1, "keydown KEY"); await keyEvent(s, pos[0], "down"); return ok(`keydown ${pos[0]}`);
    case "keyup": need(pos, 1, "keyup KEY"); await keyEvent(s, pos[0], "up"); return ok(`keyup ${pos[0]}`);
    case "select": {
      need(pos, 2, "select TARGET VALUE");
      const v = await ev<string>(s, `window.__mb.select(${js(pos[0])}, ${js(pos[1])})`);
      return ok(`selected ${v}`, { value: v });
    }
    case "scroll": {
      const r = await ev(s, `window.__mb.scroll(${Number(f("dx") ?? 0)}, ${Number(f("dy") ?? 0)}, ${js(f("selector") ?? null)})`);
      return ok(`scrolled to ${js(r)}`, r);
    }

    // --- inspect
    case "snapshot": {
      const opts = { interactive: has("interactive"), compact: has("compact"), selector: f("selector") ?? null, maxDepth: f("max-depth") ? Number(f("max-depth")) : null };
      const r = await ev<{ text: string; refs: number }>(s, `window.__mb.snapshot(${js({ ...opts, maxDepth: opts.maxDepth ?? undefined })})`);
      return ok(r.text, { snapshot: r.text, refs: r.refs, url: s.url, title: s.title });
    }
    case "screenshot": {
      if (!f("out")) throw new Error("usage: mb browser screenshot --out PATH [--full-page]");
      const r = await invoke("browser_screenshot", { surfaceId: s.id, path: f("out"), fullPage: has("full-page") });
      return ok(`saved ${f("out")}`, r);
    }
    case "get": {
      need(pos, 1, "get title|url|text|html|value|attr|count|box|styles [TARGET]");
      const what = pos[0];
      if (!["title", "url"].includes(what)) need(pos, 2, `get ${what} TARGET`);
      const v = await ev(s, `window.__mb.get(${js(what)}, ${js(pos[1] ?? null)}, ${js({ attr: f("attr"), property: f("property") })})`);
      return ok(typeof v === "string" ? v : js(v), { value: v });
    }
    case "is": {
      need(pos, 2, "is visible|enabled|checked TARGET");
      const v = await ev<boolean>(s, `window.__mb.is(${js(pos[0])}, ${js(pos[1])})`);
      return ok(String(v), { value: v });
    }
    case "find": {
      need(pos, 2, "find role|text|label|placeholder|alt|title|testid VALUE");
      const opts = { name: f("name"), first: has("first"), last: has("last"), nth: f("nth") ? Number(f("nth")) : null };
      const hits = await ev<{ ref: string; line: string }[]>(s, `window.__mb.find(${js(pos[0])}, ${js(pos[1])}, ${js(opts)})`);
      return ok(hits.length ? hits.map((h) => `- ${h.line}`).join("\n") : "(no matches)", { matches: hits });
    }
    case "highlight": need(pos, 1, "highlight TARGET"); await ev(s, `window.__mb.highlight(${js(pos[0])})`); return ok(`highlighted ${pos[0]}`);

    // --- JS
    case "eval": {
      need(pos, 1, "eval EXPR | eval --script FILE");
      const v = await ev(s, pos[0]);
      return ok(typeof v === "string" ? v : js(v) ?? "undefined", { value: v });
    }
    case "addinitscript":
      need(pos, 1, "addinitscript JS");
      await cdp(s, "Page.addScriptToEvaluateOnNewDocument", { source: pos[0] });
      return ok("init script added (runs on every new document)");
    case "addscript": need(pos, 1, "addscript JS"); await ev(s, pos[0]); return ok("script ran");
    case "addstyle":
      need(pos, 1, "addstyle CSS");
      await ev(s, `(() => { const st = document.createElement("style"); st.textContent = ${js(pos[0])}; document.head.append(st); return true; })()`);
      return ok("style added");

    // --- state
    case "cookies": {
      const url = s.url;
      const list = async () => (await cdp<{ cookies: any[] }>(s, "Network.getCookies", { urls: [url] })).cookies;
      if (pos[0] === "get") {
        const all = (await list()).filter((c) => !f("name") || c.name === f("name"));
        return ok(all.map((c) => `${c.name}=${c.value}  (${c.domain}${c.path})`).join("\n") || "(no cookies)", { cookies: all });
      }
      if (pos[0] === "set") {
        need(pos, 3, "cookies set NAME VALUE [--domain D] [--path P]");
        const params: any = { name: pos[1], value: pos[2], path: f("path") ?? "/" };
        if (f("domain")) params.domain = f("domain");
        else params.url = url;
        const r = await cdp<{ success?: boolean }>(s, "Network.setCookie", params);
        if (r.success === false) throw new Error("the browser refused the cookie");
        return ok(`set ${pos[1]}`);
      }
      if (pos[0] === "clear") {
        if (has("all")) {
          await cdp(s, "Network.clearBrowserCookies");
          return ok("cleared all cookies (the whole browser profile)");
        }
        const victims = (await list()).filter((c) => !f("name") || c.name === f("name"));
        for (const c of victims) await cdp(s, "Network.deleteCookies", { name: c.name, domain: c.domain, path: c.path });
        return ok(`cleared ${victims.length} cookie(s)`, { cleared: victims.length });
      }
      throw new Error("usage: mb browser cookies get|set|clear");
    }
    case "storage": {
      const area = pos[0] === "session" ? "sessionStorage" : pos[0] === "local" ? "localStorage" : null;
      if (!area) throw new Error("usage: mb browser storage local|session get [KEY] | set KEY VALUE | clear");
      if (pos[1] === "get") {
        const v = await ev(s, pos[2] !== undefined ? `${area}.getItem(${js(pos[2])})` : `Object.fromEntries(Object.entries(${area}))`);
        return ok(typeof v === "string" ? v : js(v), { value: v });
      }
      if (pos[1] === "set") {
        need(pos, 4, `storage ${pos[0]} set KEY VALUE`);
        await ev(s, `${area}.setItem(${js(pos[2])}, ${js(pos[3])})`);
        return ok(`set ${pos[2]}`);
      }
      if (pos[1] === "clear") {
        await ev(s, `${area}.clear()`);
        return ok(`cleared ${area}`);
      }
      throw new Error("usage: mb browser storage local|session get [KEY] | set KEY VALUE | clear");
    }

    // --- tabs
    case "tab": {
      const tabs = browsersIn(t.ws);
      if (pos[0] === "list" || !pos[0]) {
        const lines = tabs.map((b, i) => `${i + 1} ${b === s ? "*" : " "} ${b.id.slice(0, 8)}  ${b.title || "(untitled)"}  ${b.url}`);
        return ok(lines.join("\n"), { tabs: tabs.map((b, i) => ({ index: i + 1, id: b.id, title: b.title, url: b.url, current: b === s })) });
      }
      if (pos[0] === "new") {
        const n = (await newTab(t.ws, t.pane, { kind: "browser", url: pos[1] ?? "about:blank" })) as BrowserSurface;
        return ok(`opened ${n.id}`, { surfaceId: n.id });
      }
      if (pos[0] === "switch") {
        need(pos, 2, "tab switch INDEX|ID");
        const byIndex = /^\d+$/.test(pos[1]) ? tabs[Number(pos[1]) - 1] : undefined;
        const target = byIndex ?? tabs.find((b) => b.id.toLowerCase().startsWith(pos[1].toLowerCase()));
        if (!target) throw new Error(`no browser tab '${pos[1]}'`);
        focusSurface(target.id);
        return ok(`switched to ${target.id}`, { surfaceId: target.id });
      }
      if (pos[0] === "close") {
        const target = pos[1] ? tabs.find((b) => b.id.toLowerCase().startsWith(pos[1].toLowerCase())) : s;
        if (!target) throw new Error(`no browser tab '${pos[1]}'`);
        closeSurface(target.id);
        return { text: `closed ${target.id}`, data: { surfaceId: target.id } };
      }
      throw new Error("usage: mb browser tab list|new [URL]|switch INDEX|ID|close [ID]");
    }

    // --- console / errors / dialogs
    case "console":
    case "errors": {
      if (pos[0] !== "list" && pos[0] !== "clear") throw new Error(`usage: mb browser ${sub} list|clear`);
      const items = await invoke<any[]>("browser_logs", { surfaceId: s.id, kind: sub, clear: pos[0] === "clear" });
      if (pos[0] === "clear") return ok(`cleared ${items.length}`);
      const lines = items.map((m) => (sub === "console" ? `[${m.level}] ${m.text}` : `${m.text}${m.url ? `  (${m.url}:${m.line})` : ""}`));
      return ok(lines.join("\n") || "(none)", { [sub]: items });
    }
    case "dialog": {
      const d = await invoke<object | null>("browser_pending_dialog", { surfaceId: s.id });
      if (!d) throw new Error("no JS dialog is open");
      if (pos[0] !== "accept" && pos[0] !== "dismiss") throw new Error("usage: mb browser dialog accept [TEXT] | dismiss");
      await invoke("browser_dialog", { surfaceId: s.id, accept: pos[0] === "accept", text: pos[1] ?? null });
      return ok(pos[0] === "accept" ? "dialog accepted" : "dialog dismissed", d);
    }
    default:
      throw new Error(`unknown browser subcommand '${sub}' (see mb --help)`);
  }
}
