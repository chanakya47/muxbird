import { Terminal, type IUnicodeVersionProvider } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { SerializeAddon } from "@xterm/addon-serialize";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { invoke, Channel } from "@tauri-apps/api/core";
import { OutputFlow } from "./flow";
import { fire, logError } from "./log";
import { luminance } from "./apptheme";
import { loadShells, resolveShell } from "./shells";
import { openUrl } from "@tauri-apps/plugin-opener";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { isDeviceAttributesReply, parseOsc7, parseOsc9, parseOsc777, parseOsc99, dropText, pasteAction } from "./osc";
import { ANSI_NAMES, cfg, cellSpacingFix, conptyWidth, canFit, sizeGate, throttleLatest, withSymbolFallback } from "./configmodel";

// Ctrl+Shift+=/-: one font size for all terminals, not saved (Ctrl+Shift+0 or a new config fontSize resets it)
let fontOverride: number | null = null;
export const currentFontSize = () => fontOverride ?? cfg().terminal.fontSize;
export function setFontSize(n: number | null) {
  fontOverride = n === null ? null : Math.min(32, Math.max(8, Math.round(n)));
}

/** xterm options from the config (terminal.*); applied at creation and again on every config reload. */
export function terminalOptions() {
  const t = cfg().terminal;
  const theme: Record<string, string> = {
    background: t.colors.background, foreground: t.colors.foreground, cursor: t.colors.cursor, selectionBackground: t.colors.selection,
  };
  ANSI_NAMES.forEach((n, i) => { theme[n] = t.colors.ansi[i]; });
  return {
    fontFamily: withSymbolFallback(t.fontFamily), fontSize: currentFontSize(), lineHeight: t.lineHeight, scrollback: t.scrollback,
    cursorBlink: t.cursorBlink, cursorStyle: t.cursorStyle, theme,
    // light backgrounds: agent TUIs (Claude Code, Codex) draw pale text for dark screens; xterm lifts it to 4.5:1
    minimumContrastRatio: luminance(t.colors.background) > 0.4 ? 4.5 : 1,
    letterSpacing: cellSpacingFix(charWidth(withSymbolFallback(t.fontFamily), currentFontSize()), devicePixelRatio),
  };
}

const measure = document.createElement("canvas").getContext("2d")!;
/** The font's advance in CSS px, measured like xterm does (the width of "W"). */
function charWidth(fontFamily: string, fontSize: number) {
  measure.font = `${fontSize}px ${fontFamily}`;
  return measure.measureText("W").width;
}

// Keys the app owns (set from actions.ts; injected to avoid an import cycle). xterm must not swallow them.
let isAppKey: (e: KeyboardEvent) => boolean = () => false;
export function setAppKeyFilter(fn: (e: KeyboardEvent) => boolean) { isAppKey = fn; }

/** http(s) links to these hosts open in the built-in browser (browser.openLocalLinksInApp / hostsToOpenInApp). */
export function isLocalUrl(uri: string): boolean {
  const b = cfg().browser;
  if (!b.openLocalLinksInApp) return false;
  try {
    const u = new URL(uri);
    return /^https?:$/.test(u.protocol) && b.hostsToOpenInApp.map((h) => h.toLowerCase()).includes(u.hostname);
  } catch {
    return false;
  }
}

// The Unicode 11 table from the official addon (its provider, taken without a terminal), wrapped by conptyWidth.
let unicode11: IUnicodeVersionProvider | null = null;
new Unicode11Addon().activate({ unicode: { register: (p: IUnicodeVersionProvider) => { unicode11 = p; } } } as unknown as Terminal);
const conptyWidths: IUnicodeVersionProvider = {
  version: "conpty",
  wcwidth: (cp) => conptyWidth(cp, (c) => unicode11!.wcwidth(c)),
  charProperties: (cp) => conptyWidths.wcwidth(cp) << 1, // xterm's encoding: width in bits 1–2; never joins with the previous char
};

export interface TermHandle {
  term: Terminal;
  fitAddon: FitAddon;
  ptyId: string;
  fit(): void;
  /** Load/unload the WebGL renderer; only visible panes hold a WebGL context. */
  setWebgl(on: boolean): void;
  /** The screen + the last `lines` of scrollback with colours, for session restore. */
  serialize(lines: number): string;
  search: SearchAddon;
  /** Ctrl+Shift+K: the screen goes into scrollback and the shell redraws its prompt (Ctrl+L). */
  clearScreen(): void;
  dispose(): void;
}

// Tauri clipboard plugin, not navigator.clipboard: WebView2 shows a permission prompt for reads.
export async function copySelection(term: Terminal) {
  const text = term.getSelection();
  if (text) await writeText(text);
}

export async function paste(term: Terminal) {
  const text = await readText().catch(() => ""); // rejects when the clipboard holds no text
  if (text) term.paste(text);
}

export interface TermHooks {
  onCwd(cwd: string): void;
  onNotify(title: string, body: string): void;
  onOutput?(bytes: number): void; // for the agent "working" state (output activity)
  onTitle(title: string): void;
  onLocalLink(url: string): void;
  onInput?(): void; // the user typed or pasted (not the terminal's own replies)
}

/** @xterm/addon-webgl 0.19 never disposes its cursor-blink timer (WebglRenderer creates _cursorBlinkStateManager
 *  without _register), so every disposed renderer, and with it its whole closed terminal, stayed alive.
 *  src/webglleak.test.ts fails when an addon update changes this, so the workaround can be removed. */
function disposeWebgl(w: WebglAddon) {
  (w as unknown as { _renderer?: { _cursorBlinkStateManager?: { dispose(): void } } })._renderer?._cursorBlinkStateManager?.dispose();
  w.dispose();
}

export async function createTerminal(
  el: HTMLElement, webglOn: boolean, cwd: string | undefined, workspaceId: string, surfaceId: string,
  shellSpec: string | null, // see shells.ts; null = terminal.shell from the config
  hooks: TermHooks,
  restoreText?: string, // session restore: shown before the new shell starts
): Promise<TermHandle> {
  // OSC 8 hyperlinks (a program can print a link whose text differs from its address): only http(s) is ever
  // activated, and through the same route as plain URLs. xterm's default would confirm() and window.open() the address.
  const linkHandler = {
    allowNonHttpProtocols: false,
    activate: (_e: MouseEvent, uri: string) => {
      if (!/^https?:\/\//i.test(uri)) return;
      isLocalUrl(uri) ? hooks.onLocalLink(uri) : openUrl(uri).catch(() => {});
    },
  };
  const term = new Terminal({ ...terminalOptions(), allowProposedApi: true, linkHandler });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  const serializeAddon = new SerializeAddon();
  term.loadAddon(serializeAddon);
  // Cell widths exactly as ConPTY uses them (see conptyWidth). xterm's default Unicode 6 table gave emoji
  // (✨ ✅ 📝 🚀) 1 cell instead of 2, so text after them was misplaced (missing ❯, duplicated status lines).
  term.unicode.register(conptyWidths);
  term.unicode.activeVersion = "conpty";
  const search = new SearchAddon();
  term.loadAddon(search);
  // localhost links open in the built-in browser, everything else in the system browser
  term.loadAddon(new WebLinksAddon((_e, uri) => { isLocalUrl(uri) ? hooks.onLocalLink(uri) : openUrl(uri); }));
  term.open(el);
  let webgl: WebglAddon | undefined;
  const setWebgl = (on: boolean) => {
    if (!on) {
      if (webgl) disposeWebgl(webgl);
      webgl = undefined;
      return;
    }
    if (webgl) return;
    try {
      const w = new WebglAddon();
      w.onContextLoss(() => {
        disposeWebgl(w);
        if (webgl === w) webgl = undefined;
      });
      term.loadAddon(w);
      webgl = w;
    } catch {
      // keep the default DOM renderer
    }
  };
  setWebgl(webglOn);
  const fit = () => { if (canFit(el.clientWidth, el.clientHeight)) fitAddon.fit(); };
  fit();

  // Agent awareness. The bell (BEL) is deliberately not a notification.
  term.parser.registerOscHandler(7, (d) => {
    const c = parseOsc7(d);
    if (c) hooks.onCwd(c);
    return true;
  });
  term.parser.registerOscHandler(9, (d) => {
    const r = parseOsc9(d);
    if (r && "cwd" in r) hooks.onCwd(r.cwd);
    else if (r) hooks.onNotify("", r.body);
    return true;
  });
  term.parser.registerOscHandler(777, (d) => {
    const n = parseOsc777(d);
    if (n) hooks.onNotify(n.title, n.body);
    return true;
  });
  term.parser.registerOscHandler(99, (d) => {
    hooks.onNotify("", parseOsc99(d));
    return true;
  });
  term.onTitleChange((t) => hooks.onTitle(t));
  // while Ctrl+Shift+K runs: the shell's clear-screen scrolls into scrollback, and "erase scrollback" (ED3) is ignored
  let keepScrollback = false;
  term.parser.registerCsiHandler({ final: "J" }, (params) => keepScrollback && params[0] === 3);
  // ConPTY asks for win32-input-mode (ESC[?9001h) at start: then it understands full key records, which is the
  // only way to tell it "Enter with Shift held" (plain VT input has no Shift+Enter). xterm ignores the mode itself.
  let win32Input = false;
  const mode = (on: boolean) => (p: (number | number[])[]) => { if (p.includes(9001)) win32Input = on; return false; };
  term.parser.registerCsiHandler({ prefix: "?", final: "h" }, mode(true));
  term.parser.registerCsiHandler({ prefix: "?", final: "l" }, mode(false));
  term.onSelectionChange(() => { if (cfg().terminal.copyOnSelect && term.hasSelection()) copySelection(term); });

  term.attachCustomKeyEventHandler((e) => {
    if (isAppKey(e)) return false; // bubbles to the window keydown handler
    // Plain Ctrl+V pastes, as in Windows Terminal. xterm would turn it into the byte 0x16 and cancel the key, so
    // the browser never fires a paste event: only programs that read the clipboard themselves (PSReadLine) pasted.
    if (e.code === "KeyV" && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey) {
      if (e.type === "keydown") {
        e.preventDefault();
        ctrlV();
      }
      return false;
    }
    if (e.key === "Enter" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
      if (e.type === "keydown") {
        e.preventDefault();
        shiftEnter();
      }
      return false;
    }
    if (e.ctrlKey && e.shiftKey && (e.code === "KeyC" || e.code === "KeyV")) {
      if (e.type === "keydown") {
        e.preventDefault();
        if (e.code === "KeyC") copySelection(term);
        else { hooks.onInput?.(); paste(term); }
      }
      return false;
    }
    return true;
  });

  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (term.hasSelection()) {
      copySelection(term);
      term.clearSelection();
    } else {
      hooks.onInput?.();
      paste(term);
    }
  });

  if (restoreText) term.write(restoreText);
  // Registered before the spawn: ConPTY (PSEUDOCONSOLE_INHERIT_CURSOR) asks where the cursor is (ESC[6n) as it
  // starts. xterm's reply must reach it, or it paints from the top and overwrites restored scrollback.
  let spawned: string | null = null;
  const early: string[] = [];
  let held: string[] | null = null; // keys typed while Shift+Enter is being encoded wait, so they can't overtake it
  const startedAt = Date.now();
  const write = (data: string) => {
    // ConPTY's startup probe is answered by xterm; once the shell reads keys that reply would show up as a "c"
    if (isDeviceAttributesReply(data) && Date.now() - startedAt < 4000) return;
    if (held) held.push(data);
    else if (spawned) fire("pty_write", { id: spawned, data });
    else early.push(data);
  };
  term.onData(write);
  term.onKey(() => hooks.onInput?.());
  /** Shift+Enter = a new line, not "submit": CSI u for Claude Code (which reads VT keys), a real Shift+Enter key
   *  record for everything else under ConPTY (PSReadLine: AddLine, as in Windows Terminal), plain Enter otherwise. */
  /** Plain text, an image for the agent, or copied files: see pasteAction. */
  async function ctrlV() {
    hooks.onInput?.();
    const text = await readText().catch(() => ""); // rejects when the clipboard holds no text
    const clip = await invoke<{ image: boolean; files: string[] }>("clipboard_probe").catch(() => ({ image: false, files: [] }));
    if (text && !clip.image) return term.paste(text);
    if (!spawned) return text ? term.paste(text) : undefined;
    const kind = (await invoke<Record<string, string>>("pty_agents").catch(() => ({} as Record<string, string>)))[spawned];
    const act = pasteAction(text, clip.image, clip.files, kind === "claude" || kind === "codex" ? kind : null);
    if ("text" in act) term.paste(act.text);
    else if ("paths" in act) term.paste(dropText(act.paths));
    else write(act.key);
  }

  async function shiftEnter() {
    if (!spawned) return write("\r");
    held = [];
    try {
      const claude = await invoke<boolean>("pty_runs_claude", { id: spawned }).catch(() => false);
      const seq = claude ? "\x1b[13;2u" : win32Input ? "\x1b[13;28;13;1;16;1_\x1b[13;28;13;0;16;1_" : "\r";
      await invoke("pty_write", { id: spawned, data: seq });
    } catch (e) {
      logError("shift+enter", e, "warn"); // a failed write must not leave every later key waiting in `held`
    } finally {
      const rest = held;
      held = null;
      for (const d of rest ?? []) write(d);
    }
  }
  const onData = new Channel<ArrayBuffer>();
  // flow control (flow.ts): the shell side waits for acknowledgements, so output never piles up in the page
  const flow = new OutputFlow((bytes) => { if (!spawned) return false; fire("pty_ack", { id: spawned, bytes }); return true; }, () => document.hidden);
  const onHidden = () => { if (document.hidden) flow.becameHidden(); };
  document.addEventListener("visibilitychange", onHidden);
  onData.onmessage = (buf) => {
    term.write(new Uint8Array(buf), flow.arrive(buf.byteLength));
    hooks.onOutput?.(buf.byteLength);
  };
  const { shell, shellArgs } = resolveShell(shellSpec ?? cfg().terminal.shell, cfg().terminal.shellArgs, await loadShells());
  let ptyId: string;
  try {
    ptyId = await invoke<string>("pty_spawn", {
      cols: term.cols, rows: term.rows, cwd: cwd || null, workspaceId, surfaceId, onData, shell, shellArgs,
    });
  } catch (e) {
    // no shell: release what was built (the terminal, its WebGL context, the channel) instead of leaving it open for ever
    onData.onmessage = () => {};
    (onData as unknown as { cleanupCallback(): void }).cleanupCallback();
    document.removeEventListener("visibilitychange", onHidden);
    setWebgl(false);
    term.dispose();
    throw e;
  }
  spawned = ptyId;
  for (const data of early.splice(0)) fire("pty_write", { id: ptyId, data });

  // dragging a divider or the window border resizes many times a second: ConPTY (and Claude) redraw on every
  // resize, so stacked partial frames appeared. At most one resize per 100 ms, always ending with the final size.
  const resizePty = throttleLatest<{ cols: number; rows: number }>(100, (s) => {
    invoke("pty_resize", { id: ptyId, ...s }).catch(() => {});
  });
  term.onResize(sizeGate({ cols: term.cols, rows: term.rows }, resizePty));
  // the window came back (restore after minimize): fit once the layout is back, and repaint what was skipped
  const shown = () => {
    if (document.visibilityState !== "visible") return;
    requestAnimationFrame(() => { fit(); term.refresh(0, term.rows - 1); });
  };
  document.addEventListener("visibilitychange", shown);

  let timer: number | undefined;
  const observer = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = window.setTimeout(fit, 120);
  });
  observer.observe(el);

  return {
    term,
    fitAddon,
    ptyId,
    fit,
    setWebgl,
    serialize: (lines) => serializeAddon.serialize({ scrollback: lines }),
    search,
    clearScreen() {
      // shortcut: needs a shell that redraws on Ctrl+L (PowerShell/PSReadLine, bash); cmd.exe ignores it
      keepScrollback = true;
      term.options.scrollOnEraseInDisplay = true;
      fire("pty_write", { id: ptyId, data: "\x0c" });
      setTimeout(() => {
        keepScrollback = false;
        term.options.scrollOnEraseInDisplay = false;
      }, 500);
    },
    dispose() {
      clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", shown); // or the closed terminal would stay in memory
      fire("pty_kill", { id: ptyId });
      setWebgl(false); // before term.dispose(), which would dispose the addon without stopping its blink timer
      term.dispose();
      // Tauri keeps a channel's callback (and everything it references: this terminal and its buffers) registered
      // until an "end" message arrives, which a killed pty may never send: release it here.
      onData.onmessage = () => {};
      (onData as unknown as { cleanupCallback(): void }).cleanupCallback();
      document.removeEventListener("visibilitychange", onHidden);
    },
  };
}
