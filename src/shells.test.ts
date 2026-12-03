// Self-check for shell specs. Run: node src/shells.test.ts
import assert from "node:assert/strict";
import { resolveShell, shellName, type ShellInfo } from "./shells.ts";

const l: ShellInfo[] = [
  { id: "powershell", name: "Windows PowerShell", program: "powershell.exe", args: [] },
  { id: "cmd", name: "Command Prompt", program: "cmd.exe", args: [] },
  { id: "wsl:Ubuntu", name: "WSL: Ubuntu", program: "wsl.exe", args: ["-d", "Ubuntu"] },
];
// a detected id brings its own program and arguments (the config's shellArgs don't apply to it)
assert.deepEqual(resolveShell("wsl:Ubuntu", ["-x"], l), { shell: "wsl.exe", shellArgs: ["-d", "Ubuntu"] });
assert.deepEqual(resolveShell("cmd", ["-x"], l), { shell: "cmd.exe", shellArgs: [] });
// a path (or an id that isn't on this PC) is used as given, with terminal.shellArgs
assert.deepEqual(resolveShell("C:\\tools\\nu.exe", ["-l"], l), { shell: "C:\\tools\\nu.exe", shellArgs: ["-l"] });
assert.deepEqual(resolveShell("gitbash", [], l), { shell: "gitbash", shellArgs: [] });
// null/empty = the default shell (Rust picks pwsh or powershell)
assert.deepEqual(resolveShell(null, ["-a"], l), { shell: null, shellArgs: ["-a"] });
assert.deepEqual(resolveShell("", [], l), { shell: null, shellArgs: [] });
assert.equal(shellName("cmd", l), "Command Prompt");
assert.equal(shellName("C:\\tools\\nu.exe", l), "nu.exe");
assert.equal(shellName(null, l), "Default shell");
console.log("shells self-check: all assertions passed");
