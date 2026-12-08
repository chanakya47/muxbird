// muxbird.json: defaults, JSONC parsing, validation and the commented template. Pure (no DOM, no Tauri),
// so it runs under node: src/configmodel.test.ts. The live config is held here too (`cfg()`), so any module can
// read it without importing the loader.

import { parseKey } from "./keys.ts"; // .ts: this module also runs under node (self-check)
import { parseSnippets, parseTemplates, type Template } from "./templates.ts";
import type { Snippet } from "./snippets.ts";

export const ANSI_NAMES = [
  "black", "red", "green", "yellow", "blue", "magenta", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightMagenta", "brightCyan", "brightWhite",
] as const;

export const DEFAULTS = {
  terminal: {
    fontFamily: "Cascadia Mono, Consolas, Segoe UI Symbol, monospace",
    fontSize: 14,
    lineHeight: 1.2,
    scrollback: 10000,
    cursorBlink: true,
    cursorStyle: "block" as "block" | "bar" | "underline",
    copyOnSelect: false,
    theme: null as string | null, // null = built-in | "ghostty" | "windows-terminal:<scheme name>"
    shell: null as string | null,
    shellArgs: [] as string[],
    colors: {
      background: "#1e1e1e",
      foreground: "#e5e5e5",
      cursor: "#e5e5e5",
      selection: "#3a4a6a",
      // VS Code Dark+, in the order of ANSI_NAMES
      ansi: [
        "#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5",
        "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#e5e5e5",
      ],
    },
  },
  tabs: {
    alwaysShow: true,
  },
  sidebar: {
    width: 240,
    visible: true,
    collapsed: "rail" as "rail" | "hidden",
    showBranch: true,
    showPorts: true,
    showStatus: true,
    showProgress: true,
    showLog: true,
    showNotificationMessage: true,
    showChatName: true,
    showUsage: false,
    chatTree: "collapsed" as "expanded" | "collapsed" | "off", // the list of chats under each workspace
  },
  notifications: {
    toast: true,
    suppressWhenAppFocused: false,
    reorderOnNotification: false,
    taskbarBadge: true,
    trayBadge: true,
    sound: "off" as "off" | "soft" | "chime", // when an agent starts waiting for you
    // phone alerts through ntfy (opt-in): only while you're away from Muxbird
    phone: {
      enabled: false,
      server: "https://ntfy.sh",
      topic: null as string | null, // generated when you turn it on: "muxbird-" + 16 random characters
      awaySeconds: 60,
      includeMessage: false,
    },
  },
  browser: {
    searchUrl: "https://www.google.com/search?q={query}",
    openLocalLinksInApp: true,
    hostsToOpenInApp: ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"],
  },
  app: {
    theme: "dark" as "dark" | "light" | "pink" | "orange" | "lime" | "blue",
    newWorkspacePlacement: "end" as "end" | "afterCurrent",
    autoResumeAgents: true,
    confirmQuitWithRunning: true,
    checkForUpdates: false, // asks GitHub at startup whether a newer version exists (nothing installs without a click)
    closeToTray: null as boolean | null, // null = ask the first time × is pressed
    startMinimized: false,
    globalHotkey: "ctrl+alt+shift+." as string | null,
    defaultWorkspacePath: null as string | null, // null = %USERPROFILE%
  },
  agents: {
    // resume after a restart, per agent (app.autoResumeAgents switches all of them off)
    resume: { claude: true, codex: true, gemini: true, qwen: true, aider: true, copilot: true, cursor: true, goose: true, opencode: true, amp: true, agy: true, hermes: true } as Record<string, boolean>,
    activityDays: 30, // days of the activity log kept on this PC (Ctrl+Alt+Shift+Y); never sent anywhere
  },
  usage: {
    // $ per million tokens, for the "~$" estimate (see the template for sources and dates)
    prices: {
      "claude-fable-5-2": { input: 8, output: 40, cacheWrite: 10, cacheWrite1h: 16, cacheRead: 0.2 },
      "claude-fable-5-1": { input: 10, output: 50, cacheWrite: 12.5, cacheWrite1h: 20, cacheRead: 1 },
      "claude-fable-5": { input: 10, output: 50, cacheWrite: 12.5, cacheWrite1h: 20, cacheRead: 1 },
      "claude-opus-5-5": { input: 4, output: 20, cacheWrite: 5, cacheWrite1h: 8, cacheRead: 0.2 },
      "claude-opus-5": { input: 5, output: 25, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
      "claude-opus-4-8": { input: 5, output: 25, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
      "claude-opus-4-7": { input: 5, output: 25, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
      "claude-opus-4-6": { input: 5, output: 25, cacheWrite: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
      "claude-sonnet-5-5": { input: 2, output: 10, cacheWrite: 2.5, cacheWrite1h: 4, cacheRead: 0.1 },
      "claude-sonnet-5": { input: 2, output: 10, cacheWrite: 2.5, cacheWrite1h: 4, cacheRead: 0.2 },
      "claude-sonnet-4-6": { input: 3, output: 15, cacheWrite: 3.75, cacheWrite1h: 6, cacheRead: 0.3 },
      "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01 },
      "claude-haiku-4-5": { input: 1, output: 5, cacheWrite: 1.25, cacheWrite1h: 2, cacheRead: 0.1 },
      "gpt-5.3-codex": { input: 1.75, output: 14, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0.175 },
      "gpt-5-codex": { input: 1.25, output: 10, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0.125 },
    } as Record<string, { input: number; output: number; cacheWrite: number; cacheWrite1h: number; cacheRead: number }>,
  },
  shortcuts: {
    bindings: {} as Record<string, unknown>,
  },
  templates: [] as Template[],
  snippets: [] as Snippet[],
};
export type Config = typeof DEFAULTS;

let current: Config = DEFAULTS;
export const cfg = () => current;
export function setConfig(c: Config) { current = c; }

// --- JSONC ------------------------------------------------------------------------------------------------

/** Removes // and /* *\/ comments and trailing commas, outside strings. Every removed character becomes a space
 *  (newlines are kept), so positions and line numbers in JSON.parse errors still match the file. */
export function stripJsonc(text: string): string {
  const out = text.split("");
  const n = text.length;
  // index of the next character that isn't whitespace or inside a comment
  const nextSignificant = (i: number): number => {
    while (i < n) {
      if (/\s/.test(text[i])) i++;
      else if (text.startsWith("//", i)) { while (i < n && text[i] !== "\n") i++; }
      else if (text.startsWith("/*", i)) { const e = text.indexOf("*/", i + 2); i = e < 0 ? n : e + 2; }
      else return i;
    }
    return n;
  };
  const blank = (from: number, to: number) => { for (let k = from; k < to; k++) if (text[k] !== "\n" && text[k] !== "\r") out[k] = " "; };
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < n && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      i++;
    } else if (text.startsWith("//", i)) {
      const e = text.indexOf("\n", i);
      const end = e < 0 ? n : e;
      blank(i, end);
      i = end;
    } else if (text.startsWith("/*", i)) {
      const e = text.indexOf("*/", i + 2);
      const end = e < 0 ? n : e + 2;
      blank(i, end);
      i = end;
    } else if (c === ",") {
      const j = nextSignificant(i + 1);
      if (text[j] === "}" || text[j] === "]") out[i] = " ";
      i++;
    } else i++;
  }
  return out.join("");
}

const lineOf = (text: string, pos: number) => text.slice(0, pos).split("\n").length;

// --- validation ---------------------------------------------------------------------------------------------

/** `explicit`: every dotted path the file itself sets (theme import keeps those over the theme's values). */
type Result = { ok: true; config: Config; warnings: string[]; explicit: string[] } | { ok: false; error: string };

function paths(x: unknown, prefix = ""): string[] {
  if (typeof x !== "object" || x === null || Array.isArray(x)) return [];
  return Object.entries(x).flatMap(([k, v]) => [prefix + k, ...paths(v, prefix + k + ".")]);
}
class ConfigError extends Error {}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
export const ENUMS: Record<string, readonly string[]> = {
  "terminal.cursorStyle": ["block", "bar", "underline"],
  "sidebar.chatTree": ["expanded", "collapsed", "off"],
  "sidebar.collapsed": ["rail", "hidden"],
  "app.theme": ["dark", "light", "pink", "orange", "lime", "blue"],
  "notifications.sound": ["off", "soft", "chime"],
  "app.newWorkspacePlacement": ["end", "afterCurrent"],
};
const RANGES: Record<string, [number, number, boolean?]> = {
  "terminal.fontSize": [6, 72],
  "terminal.lineHeight": [0.5, 3],
  "terminal.scrollback": [0, 1_000_000, true],
  "agents.activityDays": [1, 365, true],
  "sidebar.width": [120, 800, true],
  "notifications.phone.awaySeconds": [10, 3600, true],
};

function check(path: string, v: unknown, def: unknown, warnings: string[]): unknown {
  const fail = (msg: string): never => { throw new ConfigError(`${path}: ${msg}`); };
  if (path === "templates" || path === "snippets") {
    try {
      return path === "templates" ? parseTemplates(v) : parseSnippets(v);
    } catch (e) {
      fail((e as Error).message);
    }
  }
  if (path === "app.closeToTray") {
    if (v !== null && typeof v !== "boolean") fail("expected true, false or null");
    return v;
  }
  if (path === "terminal.shell") {
    if (v === null) return null;
    if (typeof v !== "string") fail("expected a path string or null");
    return (v as string).trim() || null;
  }
  if (path === "terminal.theme") {
    if (v === null || v === "") return null;
    if (v !== "ghostty" && !(typeof v === "string" && /^windows-terminal:.+/.test(v))) fail('expected null, "ghostty" or "windows-terminal:<scheme name>"');
    return v;
  }
  if (path === "notifications.phone.topic") {
    if (v === null || v === "") return null;
    if (typeof v !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(v)) fail("expected null or a topic of letters, digits, - and _");
    return v;
  }
  if (path === "notifications.phone.server") {
    if (typeof v !== "string" || !/^https?:\/\/[^\s?#]+$/.test(v.trim())) fail('expected an http(s) address like "https://ntfy.sh"');
    return (v as string).trim().replace(/\/+$/, "");
  }
  if (path === "app.defaultWorkspacePath") {
    if (v === null || v === "") return null;
    if (typeof v !== "string") fail("expected a folder path or null");
    return (v as string).trim() || null;
  }
  if (path === "app.globalHotkey") {
    if (v === null || v === "" || v === "none") return null;
    if (typeof v !== "string" || !parseKey(v)) fail('expected a key like "ctrl+alt+shift+." or null');
    return v;
  }
  if (path === "usage.prices") {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail("expected an object of model id → prices");
    for (const [m, pr] of Object.entries(v as Record<string, unknown>)) {
      const o = pr as Record<string, unknown>;
      for (const f of ["input", "output", "cacheWrite", "cacheWrite1h", "cacheRead"]) {
        if (typeof o?.[f] !== "number" || (o[f] as number) < 0) fail(`"${m}".${f}: expected a number ≥ 0 ($ per million tokens)`);
      }
    }
    return v;
  }
  if (path === "shortcuts.bindings") {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail("expected an object of actionId → key");
    return v; // each entry is checked by the action registry (bad ones keep their default, with a warning)
  }
  if (path === "terminal.colors.ansi") {
    if (!Array.isArray(v) || v.length !== 16 || !v.every((x) => typeof x === "string" && HEX.test(x))) fail("expected 16 hex colors");
    return v;
  }
  if (Array.isArray(def)) {
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) fail("expected an array of strings");
    return v;
  }
  if (typeof def === "object" && def !== null) {
    if (typeof v !== "object" || v === null || Array.isArray(v)) fail("expected an object");
    const out: Record<string, unknown> = {};
    for (const [k, d] of Object.entries(def)) {
      const sub = (v as Record<string, unknown>)[k];
      out[k] = sub === undefined ? d : check(`${path}.${k}`, sub, d, warnings);
    }
    for (const k of Object.keys(v as object)) if (!(k in def)) warnings.push(`unknown key "${path}.${k}" (ignored)`);
    return out;
  }
  if (typeof v !== typeof def) fail(`expected a ${typeof def}`);
  if (ENUMS[path] && !ENUMS[path].includes(v as string)) fail(`expected one of ${ENUMS[path].join(", ")}`);
  const r = RANGES[path];
  if (r && ((v as number) < r[0] || (v as number) > r[1] || (r[2] && !Number.isInteger(v)))) fail(`expected ${r[2] ? "an integer" : "a number"} from ${r[0]} to ${r[1]}`);
  if (path.startsWith("terminal.colors.") && !HEX.test(v as string)) fail("expected a hex color like #1e1e1e");
  if (path === "browser.searchUrl" && !(/^https?:\/\//.test(v as string) && (v as string).includes("{query}"))) fail("expected an http(s) URL containing {query}");
  return v;
}

/** Text of muxbird.json → a full config (defaults filled in), or the first error with its line number. */
// 1.7.0 wrote this line into new settings files; left untouched it is not a choice, so the new default applies
const OLD_TREE_LINE = /"chatTree": "expanded"( {11}\/\/ chats under each workspace)/;

export function parseConfig(text: string): Result {
  const stripped = stripJsonc(text.replace(/^﻿/, "").replace(OLD_TREE_LINE, '"chatTree": "collapsed"$1'));
  let raw: unknown;
  try {
    raw = stripped.trim() ? JSON.parse(stripped) : {};
  } catch (e) {
    const msg = (e as Error).message;
    const pos = /position (\d+)/.exec(msg);
    const line = pos ? ` (line ${lineOf(stripped, Number(pos[1]))})` : "";
    return { ok: false, error: msg.replace(/\s*\(line \d+ column \d+\)/, "").replace(/ in JSON at position \d+/, "") + line };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, error: "the file must contain one JSON object { … }" };
  const warnings: string[] = [];
  try {
    const top = raw as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, d] of Object.entries(DEFAULTS)) out[k] = top[k] === undefined ? d : check(k, top[k], d, warnings);
    for (const k of Object.keys(top)) if (!(k in DEFAULTS)) warnings.push(`unknown key "${k}" (ignored)`);
    return { ok: true, config: out as Config, warnings, explicit: paths(top) };
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    // point at the line of the offending key (its last path segment)
    const key = e.message.split(":")[0].split(".").pop()!;
    const at = stripped.indexOf(`"${key}"`);
    return { ok: false, error: e.message + (at >= 0 ? ` (line ${lineOf(stripped, at)})` : "") };
  }
}

/** The explicit paths whose value differs from the built-in default: what the user really changed. The template
 *  writes every key, so "present in the file" alone would let it override an imported theme with the defaults. */
export function changedPaths(config: Config, explicit: string[]): string[] {
  const get = (o: unknown, p: string) => p.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown>)?.[k], o);
  return explicit.filter((p) => JSON.stringify(get(config, p)) !== JSON.stringify(get(DEFAULTS, p)));
}

/** The start folder of a new workspace: app.defaultWorkspacePath if it exists, else undefined (= %USERPROFILE%). */
export const workspaceStartFolder = (setting: string | null, exists: boolean): string | undefined =>
  setting && exists ? setting : undefined;

let defaultFolderExists = false; // checked by the loader on every config load (the folder can't be stat'ed from here)
export function setDefaultFolderExists(v: boolean) { defaultFolderExists = v; }
export const newWorkspaceFolder = () => workspaceStartFolder(cfg().app.defaultWorkspacePath, defaultFolderExists);

/** Extra device pixels per cell so cells are as wide as the font's real advance. xterm makes a cell
 *  floor(charWidth × dpr) device px wide; Windows Terminal rounds up. At 125% Cascadia Mono 14px is 10.25 → 10, so
 *  every glyph was squeezed and the cursor sat against (or over) the previous letter. 1 = round up like WT. */
export const cellSpacingFix = (charWidthCss: number, dpr: number) => {
  const device = charWidthCss * dpr;
  return device - Math.floor(device) > 0.01 ? 1 : 0;
};

/** The configured font family + "Segoe UI Symbol" before the generic family, so symbols such as ❯ and ⏵ always
 *  find a glyph (also for config files that set fontFamily explicitly). */
export function withSymbolFallback(family: string): string {
  if (/segoe ui symbol/i.test(family)) return family;
  const parts = family.split(",").map((s) => s.trim()).filter(Boolean);
  const generic = parts.length && /^(monospace|serif|sans-serif)$/i.test(parts[parts.length - 1]) ? parts.pop()! : null;
  return [...parts, "Segoe UI Symbol", ...(generic ? [generic] : [])].join(", ");
}

/** The cell width Windows' built-in ConPTY gives a code point (measured on Windows 11): the emoji blocks
 *  U+1F000–1FAFF are 2; everything else is its Unicode 11 width, but never 0: ConPTY gives combining marks,
 *  ZWJ and the emoji variation selector U+FE0F a cell of their own. xterm must use exactly these widths, or text
 *  after such a character lands in the wrong cell (Claude Code's emoji lines got garbled / duplicated). */
export const conptyWidth = (cp: number, unicode11: (cp: number) => number): 1 | 2 =>
  cp >= 0x1f000 && cp <= 0x1faff ? 2 : (Math.max(1, unicode11(cp)) as 1 | 2);

/** Calls `send` at most once per `ms`, always ending with the last value (a resize storm → one redraw per 100 ms). */
/** A minimized or not-yet-laid-out window can measure next to nothing: fitting to that would make ConPTY (and the
 *  agent drawing in it) reflow to a few columns. */
export const canFit = (width: number, height: number) => width >= 80 && height >= 40;

/** Passes a terminal size on only when it is usable and differs from the last one sent. */
export function sizeGate(first: { cols: number; rows: number }, send: (s: { cols: number; rows: number }) => void) {
  let last = `${first.cols}x${first.rows}`;
  return ({ cols, rows }: { cols: number; rows: number }) => {
    if (cols < 10 || rows < 3 || `${cols}x${rows}` === last) return;
    last = `${cols}x${rows}`;
    send({ cols, rows });
  };
}

export function throttleLatest<T>(ms: number, send: (v: T) => void, now = () => Date.now(), timer = setTimeout) {
  let last = -Infinity;
  let pending: { v: T } | null = null;
  let scheduled = false;
  return (v: T) => {
    pending = { v };
    if (scheduled) return;
    const wait = Math.max(0, last + ms - now());
    scheduled = true;
    timer(() => {
      scheduled = false;
      last = now();
      const p = pending!;
      pending = null;
      send(p.v);
    }, wait);
  };
}

// --- template -----------------------------------------------------------------------------------------------

/** The commented file written on first launch: every setting at its default, every shortcut listed. */
export function template(actions: { id: string; title: string; keys: string }[]): string {
  const j = (v: unknown) => JSON.stringify(v);
  const d = DEFAULTS;
  const ansi = d.terminal.colors.ansi.map((c, i) => `        ${j(c)}, // ${ANSI_NAMES[i]}`).join("\n");
  const width = Math.max(...actions.map((a) => a.id.length)) + 4;
  const binds = actions.map((a) => `      // ${(j(a.id) + ":").padEnd(width)} ${j(a.keys || null)}, // ${a.title}`).join("\n");
  return `// Muxbird settings. JSON with // comments and trailing commas allowed.
// Saved changes apply within ~2 s (Ctrl+Alt+Shift+, reloads now). A mistake shows a red banner and the
// previous settings stay active. Delete this file to get a fresh copy with every default.
{
  "terminal": {
    "fontFamily": ${j(d.terminal.fontFamily)},
    "fontSize": ${d.terminal.fontSize},          // 6–72
    "lineHeight": ${d.terminal.lineHeight},
    "scrollback": ${d.terminal.scrollback},       // lines kept per terminal
    "cursorBlink": ${d.terminal.cursorBlink},
    "cursorStyle": ${j(d.terminal.cursorStyle)},   // "block" | "bar" | "underline"
    "copyOnSelect": ${d.terminal.copyOnSelect},
    "theme": null,             // null = built-in | "ghostty" (your Ghostty config) | "windows-terminal:<scheme name>"; mb list-themes shows them
    "shell": null,             // null = pwsh.exe if installed, else powershell.exe; or "powershell" | "pwsh" | "cmd" | "gitbash" | "wsl:<distro>", or a path to an exe
    "shellArgs": [],           // extra arguments for the shell (new terminals only)
    "colors": {
      "background": ${j(d.terminal.colors.background)},
      "foreground": ${j(d.terminal.colors.foreground)},
      "cursor": ${j(d.terminal.colors.cursor)},
      "selection": ${j(d.terminal.colors.selection)},
      "ansi": [
${ansi}
      ],
    },
  },
  "tabs": {
    "alwaysShow": ${d.tabs.alwaysShow},          // every pane shows its tab bar, even with one tab (false: only with 2+)
  },
  "sidebar": {
    "width": ${d.sidebar.width},              // px
    "visible": ${d.sidebar.visible},           // Ctrl+Shift+B toggles it
    "collapsed": "${d.sidebar.collapsed}",      // what hiding it leaves: "rail" (workspace squares) or "hidden"
    "showBranch": true,
    "showPorts": true,
    "showStatus": true,          // mb set-status pills
    "showProgress": true,        // mb set-progress bar
    "showLog": true,             // mb log line
    "showNotificationMessage": true,
    "showChatName": true,        // the Claude chat name under the workspace name (▸ name +N)
    "showUsage": false,          // a line "⟡ 182k tok · ~$1.40" per workspace (tokens of its agents; $ = estimate)
    "chatTree": "collapsed"          // chats under each workspace: "expanded", "collapsed" or "off"
  },
  "notifications": {
    "toast": true,               // Windows toasts
    "suppressWhenAppFocused": false, // no toast while Muxbird is the active window
    "reorderOnNotification": false,  // true = a workspace with a new notification moves to the top
    "taskbarBadge": true,        // unread count on the taskbar button
    "trayBadge": true,           // tray icon with a dot while there is unread
    "sound": "off",              // a short sound when an agent starts waiting: "off", "soft" or "chime"
    // Phone alerts (ntfy, free app, no account): "<agent> needs you — <workspace>" when an agent waits while you're
    // away from Muxbird. Off by default; Settings → Notifications sets it up (topic + QR code).
    "phone": {
      "enabled": false,
      "server": "https://ntfy.sh",  // or your own ntfy server
      "topic": null,                // your private topic; anyone who knows it can read your alerts
      "awaySeconds": 60,            // only after Muxbird has been in the background this long
      "includeMessage": false,      // true = also send the agent's message text (privacy: off)
    },
  },
  "browser": {
    "searchUrl": ${j(d.browser.searchUrl)},
    "openLocalLinksInApp": true, // terminal links to these hosts open in the built-in browser
    "hostsToOpenInApp": ${j(d.browser.hostsToOpenInApp)},
  },
  "app": {
    "theme": "${d.app.theme}",          // "dark" | "light" | "pink" | "orange" | "lime" | "blue" (terminal.colors you set yourself win)
    "newWorkspacePlacement": "end", // "end" | "afterCurrent"
    "autoResumeAgents": true,       // resume the coding agents that were running (claude --resume, codex resume --last, …)
    "confirmQuitWithRunning": true,  // ask before quitting while an agent works or a command runs
    "checkForUpdates": false,       // at startup, ask GitHub whether a newer version exists (off: only "Check for updates" does)
    "closeToTray": null,            // the × button: true = hide to tray, false = quit, null = ask once
    "startMinimized": false,
    "defaultWorkspacePath": null,   // where new workspaces start, e.g. "D:\\\\Projects"; null = your user folder
    "globalHotkey": "ctrl+alt+shift+.", // show/hide Muxbird from any app; null = off
  },
  "agents": {
    // resume after a restart, per agent (false = don't). OpenCode and Amp have no documented resume.
    "resume": { "claude": true, "codex": true, "gemini": true, "qwen": true, "aider": true, "copilot": true, "cursor": true, "goose": true, "opencode": true, "amp": true, "agy": true, "hermes": true },
    "activityDays": 30,   // days of the agent activity log kept (local file, never sent anywhere)
  },
  "usage": {
    // $ per million tokens for the cost ESTIMATE (sidebar, Ctrl+Shift+A, mb usage). Matched by model id: exact, else
    // the longest id it starts with. Edit freely; a model missing here shows tokens without $.
    // Anthropic: list prices as of 2026-11-03 (cache writes 1.25× / 2× input for 5 min / 1 h).
    // OpenAI: gpt-5.3-codex from the OpenAI pricing page, gpt-5-codex as commonly listed, both as of 2026-12-01.
    // A subscription (Claude Pro/Max, ChatGPT) is billed differently: this is what the same tokens cost via the API.
    "prices": {
      "claude-fable-5-2": { "input": 8, "output": 40, "cacheWrite": 10, "cacheWrite1h": 16, "cacheRead": 0.2 },
      "claude-fable-5-1": { "input": 10, "output": 50, "cacheWrite": 12.5, "cacheWrite1h": 20, "cacheRead": 1 },
      "claude-fable-5": { "input": 10, "output": 50, "cacheWrite": 12.5, "cacheWrite1h": 20, "cacheRead": 1 },
      "claude-opus-5-5": { "input": 4, "output": 20, "cacheWrite": 5, "cacheWrite1h": 8, "cacheRead": 0.2 },
      "claude-opus-5": { "input": 5, "output": 25, "cacheWrite": 6.25, "cacheWrite1h": 10, "cacheRead": 0.5 },
      "claude-opus-4-8": { "input": 5, "output": 25, "cacheWrite": 6.25, "cacheWrite1h": 10, "cacheRead": 0.5 },
      "claude-opus-4-7": { "input": 5, "output": 25, "cacheWrite": 6.25, "cacheWrite1h": 10, "cacheRead": 0.5 },
      "claude-opus-4-6": { "input": 5, "output": 25, "cacheWrite": 6.25, "cacheWrite1h": 10, "cacheRead": 0.5 },
      "claude-sonnet-5-5": { "input": 2, "output": 10, "cacheWrite": 2.5, "cacheWrite1h": 4, "cacheRead": 0.1 },
      "claude-sonnet-5": { "input": 2, "output": 10, "cacheWrite": 2.5, "cacheWrite1h": 4, "cacheRead": 0.2 },
      "claude-sonnet-4-6": { "input": 3, "output": 15, "cacheWrite": 3.75, "cacheWrite1h": 6, "cacheRead": 0.3 },
      "claude-haiku-5-5": { "input": 0.1, "output": 0.5, "cacheWrite": 0.125, "cacheWrite1h": 0.2, "cacheRead": 0.01 },
      "claude-haiku-4-5": { "input": 1, "output": 5, "cacheWrite": 1.25, "cacheWrite1h": 2, "cacheRead": 0.1 },
      "gpt-5.3-codex": { "input": 1.75, "output": 14, "cacheWrite": 0, "cacheWrite1h": 0, "cacheRead": 0.175 },
      "gpt-5-codex": { "input": 1.25, "output": 10, "cacheWrite": 0, "cacheWrite1h": 0, "cacheRead": 0.125 },
    },
  },
  // Saved workspaces (palette: "Save workspace as template") and texts to paste (Ctrl+Alt+Shift+S)
  "templates": [],
  "snippets": [],
  "shortcuts": {
    // Uncomment a line to change it. A key looks like "ctrl+shift+t", "ctrl+alt+shift+]", "alt+1", "f5".
    // ["ctrl+b", "c"] is a chord: press ctrl+b, then c. null unbinds. Shown below: the defaults.
    "bindings": {
${binds}
    },
  },
}
`;
}
