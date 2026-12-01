// The shells on this PC (shells_list in Rust: PowerShell 7, Windows PowerShell, cmd, Git Bash, WSL distros) and
// what a "shell spec" means: a detected id ("cmd", "gitbash", "wsl:Ubuntu"), a path to an exe, or null = the
// default (terminal.shell in muxbird.json, else PowerShell 7 if installed, else Windows PowerShell).
import { invoke } from "@tauri-apps/api/core";

export type ShellInfo = { id: string; name: string; program: string; args: string[] };

let list: ShellInfo[] = [];
let loading: Promise<ShellInfo[]> | null = null;

/** Detected once per app start (detection runs `where` and `wsl -l`). */
export function loadShells(): Promise<ShellInfo[]> {
  loading ??= invoke<ShellInfo[]>("shells_list").then((l) => (list = l)).catch(() => list);
  return loading;
}

/** The last detected list (empty until loadShells resolved). */
export const shellsNow = () => list;

/** spec → what pty_spawn runs. A detected id brings its own arguments; a path uses `pathArgs` (terminal.shellArgs). */
export function resolveShell(spec: string | null | undefined, pathArgs: string[], l = list) {
  const s = spec || null;
  const hit = s ? l.find((x) => x.id === s) : undefined;
  if (hit) return { shell: hit.program, shellArgs: hit.args };
  return { shell: s, shellArgs: pathArgs };
}

/** The menu label for a spec (a detected shell's name, or the exe's file name). */
export function shellName(spec: string | null, l = list): string {
  if (!spec) return "Default shell";
  return l.find((x) => x.id === spec)?.name ?? spec.split(/[\\/]/).pop() ?? spec;
}
