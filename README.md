<p align="center"><img src="assets/logo.svg" alt="Muxbird" width="420"></p>

# Muxbird

**Run every agent. Know who needs you.**

[![CI](https://github.com/Chanakya47/muxbird/actions/workflows/ci.yml/badge.svg)](https://github.com/Chanakya47/muxbird/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/Chanakya47/muxbird)](https://github.com/Chanakya47/muxbird/releases/latest)
[![MIT licence](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)

*Thank you for trying Muxbird. It's a small hobby project, built by one person in their spare time, out of curiosity. It's free and open source. I can't always reply or fix things as quickly as I'd like, and I'm sorry when that happens. If something goes wrong, [I'd be grateful if you told me](https://github.com/Chanakya47/muxbird/issues/new/choose). The easiest way is to open an issue on GitHub. For questions or ideas, use [Discussions](https://github.com/Chanakya47/muxbird/discussions). Security problems: please report them privately (see [Security](SECURITY.md)). I'll do my best. Thank you for understanding.*

<p align="center"><img src="assets/demo.gif" alt="Three coding agents in three workspaces: the one that asks for permission turns amber in the sidebar, the agent list shows it first, a keystroke jumps to it, and the finished ones turn green." width="900"><br><sub>Three agents, one window; the one that is waiting comes first. (The agent output in this demo is simulated.)</sub></p>

A Windows terminal for running many AI coding agents (Claude Code, Codex, Gemini CLI, …) side by side: a vertical
workspace sidebar, split panes with tabs, agent states and notifications, a built-in browser, parallel agents on
git worktrees, and a CLI (`mb`) to drive it all.

**Small and native:** a download under 5 MB, Rust + WebView2 (Tauri 2) with xterm.js and ConPTY. No Electron, no
bundled Chromium. No telemetry, no account.

Website: <https://Chanakya47.github.io/muxbird/> &nbsp;·&nbsp; Inspired by [cmux](https://github.com/manaflow-ai/cmux), a macOS app;
Muxbird brings its layout and workflow to Windows. **Not affiliated with cmux or wmux.** The code is original; some
ideas and command names come from cmux.

## Features

- **Workspaces** in a vertical sidebar: name, folder, git branch, listening ports, unread badge, status pills,
  progress bar and log line (set by agents through the CLI). Drag to reorder, right-click for colors.
- **Split panes and tabs**: nested horizontal/vertical splits, drag dividers, keyboard focus/resize, pane zoom,
  equalize; terminal and browser tabs inside each pane, drag tabs between panes.
- **Agent notifications**: OSC 9 / 99 / 777 and `mb notify` → a glowing pane ring, sidebar badge, Windows toast,
  taskbar badge and tray icon; a notification panel; jump to the latest unread.
- **Every coding agent**: Claude Code, Codex, Gemini CLI, Qwen Code, Aider, Antigravity CLI, Hermes Agent, Copilot CLI,
  Cursor CLI, OpenCode, Amp and Goose are recognised in any terminal with their state (working / waiting for you / done / idle);
  Ctrl+Shift+A lists them all, waiting first. `mb install-hooks` hooks an agent up for "needs you" notifications
  (backup first), and agents are resumed after a restart.
- **Phone alerts** (opt-in): "Claude needs you — Workspace" on your phone through the free ntfy app, only while
  you're away from Muxbird. Settings → Notifications shows a QR code to subscribe. See PRIVACY.md for exactly
  what is sent.
- **Usage and cost**: tokens per agent from Claude Code's and Codex's own session files, with an *estimated*
  cost from an editable price table (`usage.prices`); in Ctrl+Shift+A, optionally in the sidebar, and `mb usage`.
- **Parallel agents on git worktrees**: `mb spawn 3 claude "fix the flaky test"` makes 3 worktrees next to the
  repo, opens them side by side with an agent in each, and adds a **Review** tab: each worktree's diff against
  its base (j/k files, n/p hunks), "Merge this one" (shows the git commands first; conflicts stop, never
  auto-resolved) and "Clean up the others". (Claude Code and Codex ask to trust each new worktree folder the
  first time; answer in each pane. Muxbird never answers an agent's prompts for you.)
- **cmux-compatible CLI**: `mb` also understands cmux's command names (`new-split`, `focus-panel`, `send`, …) and
  refs like `workspace:2`; panes get `CMUX_WORKSPACE_ID` / `CMUX_SURFACE_ID`. An optional `cmux` command
  (Settings → General) lets scripts written for cmux run unchanged. Muxbird is not affiliated with cmux; this is
  only compatibility.
- **Built-in browser** (WebView2): address bar, devtools, localhost links from terminals open in it, and full
  automation from the CLI (`mb browser …`: navigate, click, type, wait, snapshot, screenshot, eval, cookies …).
- **Session restore**: layout, folders, scrollback, browser pages and window position survive a restart.
- **Command palette**, workspace switcher, find in terminal, font size, a JSON config file with live reload and
  rebindable shortcuts (including tmux-style chords), Ghostty / Windows Terminal theme import.
- **App level**: single instance, tray icon, global show/hide hotkey, "Open in Muxbird" in Explorer.

## Install

Windows 10 (22H2) or 11, x64. Pick one:

| | How |
|---|---|
| **Installer** | Download `Muxbird-setup.exe` from the [latest release](https://github.com/Chanakya47/muxbird/releases/latest) and run it (per-user, no admin rights). |
| **Portable ZIP** | Download `Muxbird-portable.zip`, unzip it anywhere (a USB stick works) and run `muxbird.exe`. Everything it saves goes into the `data` folder next to it; nothing is written to AppData. Delete `portable.txt` to switch back to the normal locations. |
| **winget** | `winget install Muxbird.Muxbird` (once the package has been accepted into the winget repository). |
| **Scoop** | `scoop bucket add muxbird https://github.com/Chanakya47/muxbird` then `scoop install muxbird` (the portable build; updates keep your settings). |

Every release lists `SHA256SUMS.txt`. Windows may say "Windows protected your PC" the first time you run a new
download, because the installer isn't signed with a paid certificate yet: choose "More info" → "Run anyway", or
compare the checksum first.

**Updates:** Settings → General → "Check for updates when Muxbird starts" (off by default), or "Check for updates" in
the command palette or About, any time. An update is signed, and only installs when you click it ([what the check
sends](PRIVACY.md)). A portable copy only tells you when a new ZIP exists.

The installer puts Muxbird in `%LOCALAPPDATA%\Muxbird`, adds a Start-menu entry and the "Open in Muxbird" Explorer
menu, and optionally adds `mb` to your user PATH (inside Muxbird panes `mb` always works).

Your data lives elsewhere and survives uninstalls and upgrades:
- settings and session: `%APPDATA%\Muxbird\` (`muxbird.json`, `session.json`)
- browser profile, logs: `%LOCALAPPDATA%\Muxbird-data\`
- (portable: all of it in the `data` folder next to `muxbird.exe`)

## Build from source

Prerequisites: Windows 10/11, Rust stable (MSVC toolchain), Visual Studio 2022 Build Tools with "Desktop development
with C++", Node.js 20+ (24 to run the TypeScript self-checks), the WebView2 runtime (part of Windows 11).

```powershell
npm install
npm run tauri dev      # run in development
npm run tauri build -- --config "{\"bundle\":{\"createUpdaterArtifacts\":false}}"   # installer → src-tauri\target\release\bundle\nsis\
```

(`npm run tauri build` alone also signs the update package, which needs the maintainer's private update key in
`TAURI_SIGNING_PRIVATE_KEY`; the line above builds an installer without it. Releases are built by CI with
`scripts/package.ps1`: see `docs/signing.md`.)

Tests: `cd src-tauri; cargo test`, and the TypeScript self-checks with `node src\<name>.test.ts`.

## Settings

`Ctrl+Shift+,` opens `muxbird.json` (JSON with comments; every key is listed with its default). It reloads on save.
Shortcuts are rebound under `shortcuts.bindings` by action id (`null` unbinds, `["ctrl+b","c"]` is a chord).

## Keyboard shortcuts

Generated from the action registry (`src/actions.ts`); all of them are also in the command palette
(`Ctrl+Alt+Shift+P`). Plain `Ctrl+<letter>` always goes to the shell.

| Action | Keys |
|---|---|
| New workspace | `Ctrl+Shift+N` |
| Open folder… | `Ctrl+Shift+O` |
| Quit Muxbird | `Ctrl+Alt+Shift+Q` |
| Open log folder | palette only |
| About Muxbird | palette only |
| Close workspace | `Ctrl+Alt+Shift+W` |
| Rename workspace | `Ctrl+Alt+Shift+R` |
| Next workspace | `Ctrl+PageDown` |
| Previous workspace | `Ctrl+PageUp` |
| Go to workspace 1 | `Ctrl+1` |
| Go to workspace 2 | `Ctrl+2` |
| Go to workspace 3 | `Ctrl+3` |
| Go to workspace 4 | `Ctrl+4` |
| Go to workspace 5 | `Ctrl+5` |
| Go to workspace 6 | `Ctrl+6` |
| Go to workspace 7 | `Ctrl+7` |
| Go to workspace 8 | `Ctrl+8` |
| Go to last workspace | `Ctrl+9` |
| Split right | `Ctrl+Shift+D` |
| Split down | `Ctrl+Shift+E` |
| Focus pane left | `Ctrl+Alt+Left` |
| Focus pane right | `Ctrl+Alt+Right` |
| Focus pane up | `Ctrl+Alt+Up` |
| Focus pane down | `Ctrl+Alt+Down` |
| New tab | `Ctrl+Shift+T` |
| Close tab | `Ctrl+Shift+W` |
| Reopen closed tab | `Ctrl+Alt+Shift+T` |
| Next tab | `Ctrl+Alt+Shift+]` |
| Previous tab | `Ctrl+Alt+Shift+[` |
| Go to tab 1 | `Alt+1` |
| Go to tab 2 | `Alt+2` |
| Go to tab 3 | `Alt+3` |
| Go to tab 4 | `Alt+4` |
| Go to tab 5 | `Alt+5` |
| Go to tab 6 | `Alt+6` |
| Go to tab 7 | `Alt+7` |
| Go to tab 8 | `Alt+8` |
| Go to last tab | `Alt+9` |
| Rename tab | `Ctrl+Shift+R` |
| Move tab to the pane left | `Ctrl+Alt+Shift+Left` |
| Move tab to the pane right | `Ctrl+Alt+Shift+Right` |
| Move tab to the pane up | `Ctrl+Alt+Shift+Up` |
| Move tab to the pane down | `Ctrl+Alt+Shift+Down` |
| Jump to latest unread | `Ctrl+Shift+U` |
| Show notifications | `Ctrl+Shift+I` |
| Toggle unread on this tab | `Ctrl+Alt+Shift+U` |
| Jump to the last prompted tab | `Ctrl+Alt+Shift+B` |
| Bigger font (all terminals) | `Ctrl+Shift+=` |
| Smaller font (all terminals) | `Ctrl+Shift+-` |
| Reset font size | `Ctrl+Shift+0` |
| Clear screen (keep scrollback) | `Ctrl+Shift+K` |
| Zoom pane (toggle) | `Ctrl+Alt+Shift+Enter` |
| Equalize splits | `Ctrl+Alt+Shift+=` |
| Resize pane: divider left | `Alt+Shift+H` |
| Resize pane: divider right | `Alt+Shift+L` |
| Resize pane: divider up | `Alt+Shift+K` |
| Resize pane: divider down | `Alt+Shift+J` |
| Focus pane 1 | `Ctrl+Alt+1` |
| Focus pane 2 | `Ctrl+Alt+2` |
| Focus pane 3 | `Ctrl+Alt+3` |
| Focus pane 4 | `Ctrl+Alt+4` |
| Focus pane 5 | `Ctrl+Alt+5` |
| Focus pane 6 | `Ctrl+Alt+6` |
| Focus pane 7 | `Ctrl+Alt+7` |
| Focus pane 8 | `Ctrl+Alt+8` |
| Focus pane 9 | `Ctrl+Alt+9` |
| Toggle sidebar | `Ctrl+Shift+B` |
| Move workspace up | `Ctrl+Alt+Shift+Pageup` |
| Move workspace down | `Ctrl+Alt+Shift+Pagedown` |
| Mark oldest unread read, jump to the next | `Ctrl+Alt+U` |
| Find in terminal | `Ctrl+Shift+F` |
| Find next | `Ctrl+Shift+G` |
| Find previous | `Ctrl+Alt+Shift+G` |
| Command palette | `Ctrl+Alt+Shift+P` |
| Switch workspace… | `Ctrl+Shift+P` |
| Reload settings (muxbird.json) | `Ctrl+Alt+Shift+,` |
| Open settings (muxbird.json) | `Ctrl+Shift+,` |
| Reopen previous session | `Ctrl+Alt+Shift+O` |
| New browser tab | `Ctrl+Alt+Shift+L` |
| Split browser right | `Ctrl+Alt+Shift+D` |
| Split browser down | `Ctrl+Alt+Shift+E` |
| Focus address bar | `Ctrl+Shift+L` |
| Back | `Ctrl+Shift+[` / `Alt+Left` |
| Forward | `Ctrl+Shift+]` / `Alt+Right` |
| Reload page | `F5` / `Ctrl+Shift+R` |
| Hard reload page | `Ctrl+F5` |
| Zoom in (page) | `Ctrl+Shift+=` |
| Zoom out (page) | `Ctrl+Shift+-` |
| Reset zoom (page) | `Ctrl+Shift+0` |
| Developer tools | `Ctrl+Alt+Shift+I` / `F12` |
| JavaScript console | `Ctrl+Alt+Shift+C` |

## CLI reference

`mb` talks to the running app over the named pipe `\\.\pipe\muxbird`. Inside a pane it targets that pane by
default.

```
mb - control the running Muxbird app

workspaces:
  mb list [--json]                        workspaces > panes > tabs
  mb usage [--json]                       tokens + estimated cost per workspace and agent
  mb spawn N AGENT 'PROMPT' [--base B] [--name P]   N agents (claude|codex|gemini|qwen) on N new git worktrees
                                           of this repo, side by side in a new workspace (+ a Review tab)
  mb review [--name P]                    the Review tab (diff + merge) for this repo's spawned worktrees
  mb current-workspace [--json]
  mb new [--cwd PATH] [--name NAME]       new workspace
  mb select-workspace --workspace ID
  mb close-workspace [--workspace ID]
  mb rename NAME [--workspace ID]
panes and tabs:
  mb split right|down|left|up [--pane ID] [--command "CMD"]
  mb new-tab [--pane ID] [--cwd PATH] [--name NAME]
  mb close-tab [--surface ID]
  mb rename-tab NAME [--surface ID]       (empty NAME clears it)
  mb focus ID                             a workspace, pane or tab id
  mb identify [--json]                    the ids of the terminal you run it in
input:
  mb send TEXT [--surface ID] [--enter]   TEXT understands \r \n \t \e \\
  mb send-key KEY [--surface ID]          enter tab escape backspace delete up down left right
                                           home end pageup pagedown ctrl-c ctrl-d
notifications:
  mb notify [BODY] [--title T] [--subtitle S] [--body B] [--surface ID]
  mb list-notifications [--json]
  mb clear-notifications
sidebar:
  mb set-status KEY TEXT [--icon X] [--color #hex] [--priority N] [--workspace ID]
  mb clear-status KEY [--workspace ID]
  mb list-status [--workspace ID] [--json]
  mb set-progress VALUE [--label L] [--workspace ID]     VALUE 0.0-1.0
  mb clear-progress [--workspace ID]
  mb log [--level info|progress|success|warning|error] [--source S] [--] MESSAGE
  mb clear-log [--workspace ID]
  mb list-log [--limit N] [--workspace ID] [--json]
  mb sidebar-state [--workspace ID] [--json]
browser (mb browser [--surface ID] SUBCOMMAND …; TARGET = CSS selector or snapshot ref like @e12):
  open URL | open-split URL [--down] | identify | navigate URL | back | forward | reload [--hard] | url
  focus-webview | zoom in|out|reset | devtools
  wait [--load-state complete] [--selector S] [--text T] [--url-contains U] [--function JS] [--timeout-ms N]
  click|dblclick|hover|focus|check|uncheck|scroll-into-view TARGET | type TARGET TEXT | fill TARGET TEXT
  press|keydown|keyup KEY (Enter, Control+a, …) | select TARGET VALUE | scroll [--dy N] [--dx N] [--selector S]
  snapshot [--interactive] [--compact] [--selector S] [--max-depth N] | screenshot --out PATH [--full-page]
  get title|url|text|html|value|attr|count|box|styles [TARGET] [--attr A] [--property P]
  is visible|enabled|checked TARGET | find role|text|label|placeholder|alt|title|testid VALUE [--name N] [--first|--last|--nth N]
  highlight TARGET | eval EXPR | eval --script FILE | addinitscript JS | addscript JS | addstyle CSS
  cookies get [--name N] | cookies set NAME VALUE [--domain D] [--path P] | cookies clear [--name N | --all]
  storage local|session get [KEY] | set KEY VALUE | clear
  tab list | tab new [URL] | tab switch INDEX|ID | tab close [ID]
  console list|clear | errors list|clear | dialog accept [TEXT] | dialog dismiss
  --json for JSON output; --snapshot-after on actions prints a fresh interactive snapshot
session:
  mb restore-session                      add the previous session's workspaces (= Ctrl+Alt+Shift+O)
  mb restore-session --from PATH          add workspaces from a session file (Claude resume is typed, not run)
  mb restore-session --export PATH [--force]   write the current session to a file
other:
  mb reload-config                        re-read muxbird.json and apply it (= Ctrl+Alt+Shift+,)
  mb config-path                          where muxbird.json is
  mb diagnostics                          version, OS, WebView2, paths and the last 50 log lines (to report a bug)
  mb list-themes [--json]                 Windows Terminal schemes + Ghostty config for terminal.theme
  mb set-color COLOR|none [--workspace ID]   red crimson orange amber olive green teal aqua blue navy
                                           indigo purple magenta rose brown charcoal, or #rrggbb
  mb move-workspace up|down|top|bottom [--workspace ID]
  mb zoom-pane [--pane ID]                toggle pane zoom (= Ctrl+Alt+Shift+Enter)
  mb equalize [--workspace ID]            equal space for the panes (= Ctrl+Alt+Shift+=)
  mb font-size +N|-N|reset|N              all terminals (not saved)
  mb palette                              open the command palette
  mb completion powershell                print a PowerShell completer; add to your profile:
                                             mb completion powershell | Out-String | Invoke-Expression
  mb ping
agents:
  mb install-hooks claude|gemini|codex|aider|agy|hermes|--all  let Muxbird show 'needs you' / 'finished' for that agent
                                           (changes the agent's own settings file; a backup is made first)
  mb uninstall-hooks AGENT|--all          removes only what install-hooks added (backup first)
  mb hooks-status [--json]                which agents are installed and hooked up
  mb agent-hook AGENT EVENT               (called by the agents' hooks; silent)
  mb install-claude-hooks                 = mb install-hooks claude

IDs can be shortened to a unique prefix of 4+ characters. --tab is an alias of --surface,
and --pane also accepts a tab id. Without a target, the terminal you run mb in is used.
exit codes: 0 ok, 1 error from the app, 2 Muxbird not running, 3 bad usage
```

## Known limitations

- Windows 10 (22H2) and 11, x64, one window. Windows 10 support has been built (the installer adds WebView2 when
  it is missing) but not yet tried on a real Windows 10 PC. No Authenticode code signing yet (SmartScreen may warn
  on a new download); updates themselves are signed.
- Live processes are not kept across restarts: shells start fresh; coding agents that have a resume command are
  resumed (Claude Code, Codex, Gemini CLI, Qwen Code, Aider, Antigravity CLI, Hermes Agent,
  Copilot CLI, Cursor CLI, Goose).
- Browser surfaces: back/forward history isn't restored; no frames/downloads automation; Tauri's
  `window.__TAURI_INTERNALS__` global is visible in pages, but they have no access to any app command.
- Current-folder tracking works in PowerShell, Command Prompt, Git Bash and WSL; WSL has not been tried on a real
  distribution yet.
- Windows Terminal's built-in color schemes (Campbell, One Half …) aren't readable; only schemes in your
  Windows Terminal `settings.json` can be imported.
- Emoji newer than the emoji blocks U+1F000–1FAFF may be measured differently by ConPTY and the terminal.

## Troubleshooting

`mb diagnostics` prints the version, OS, WebView2 version, paths and the last 50 log lines. The palette action
"Open log folder" opens `%LOCALAPPDATA%\Muxbird-data\logs`.

## Support

Muxbird is free. If it helps you, you can [support it on GitHub Sponsors](https://github.com/sponsors/Chanakya47)
(optional, never expected). A star or a kind bug report helps just as much.

## Licence

MIT: see [LICENSE](LICENSE). Also: [Privacy](PRIVACY.md) · [Security](SECURITY.md) ·
[Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Code signing](docs/signing.md).
