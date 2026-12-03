// Pure parsers for the OSC payloads we handle (the part after "ESC ] <n> ;").

/** OSC 7 `file://host/C:/Work/proj` → `C:\Work\proj`. */
export function parseOsc7(data: string): string | null {
  const m = /^file:\/\/[^/]*(\/.*)$/.exec(data);
  if (!m) return null;
  let path: string;
  try {
    path = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  return path.replace(/^\//, "").replace(/\//g, "\\");
}

/** OSC 9: `9;"C:\path"` is a cwd (Windows Terminal), other `<digits>;` are ConEmu subcommands, the rest is a message. */
export function parseOsc9(data: string): { cwd: string } | { body: string } | null {
  const cwd = /^9;(.*)$/s.exec(data);
  if (cwd) return { cwd: cwd[1].replace(/^"(.*)"$/, "$1") };
  if (/^\d+;/.test(data)) return null;
  return { body: data };
}

/** OSC 777 `notify;<title>;<body>` (body may contain `;`). */
export function parseOsc777(data: string): { title: string; body: string } | null {
  const [kind, title = "", ...rest] = data.split(";");
  return kind === "notify" ? { title, body: rest.join(";") } : null;
}

/** OSC 99 (kitty) `<metadata>;<payload>`. shortcut: ignores kitty chunking/ids; upgrade if a tool needs it. */
export function parseOsc99(data: string): string {
  const i = data.indexOf(";");
  return i < 0 ? data : data.slice(i + 1);
}

/** `<home>\code` → `~\code` (case-insensitive, like Windows paths). */
export function shortenHome(path: string, home: string): string {
  if (!home) return path;
  const p = path.toLowerCase(), h = home.replace(/\\$/, "").toLowerCase();
  if (p === h) return "~";
  if (p.startsWith(h + "\\")) return "~" + path.slice(h.length);
  return path;
}

/** Dropped files → what gets typed: each path, in double quotes when it contains a space, separated by spaces. */
export const dropText = (paths: string[]) => paths.map((p) => (/\s/.test(p) ? `"${p}"` : p)).join(" ");

/** xterm's answer to a device-attributes query (`ESC[?1;2c`, `ESC[>0;276;0c`). ConPTY asks one as it starts; a
 *  reply that lands after the shell began reading keys is typed into the prompt as a stray "c". */
export const isDeviceAttributesReply = (data: string) => /^\x1b\[[?>][0-9;]*c$/.test(data);
