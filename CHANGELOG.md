# Changelog

All notable changes to Muxbird are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

## [1.11.1] — Bug fixes

### Fixed
- After updating from 1.10, the window showed two title bars (two sets of minimise, maximise and close buttons, and
  the title twice): Muxbird restored the old Windows frame from its saved window position. The frame is no longer
  saved or restored.

## [1.11.0] — UI refresh

### Changed
- **A fresh look.** Two designed themes, Dark and Light (the other four keep working and share the new shapes and spacing),
  one accent colour, rounded cards for every dialog and panel, one set of buttons, one type scale, one icon set (Lucide)
  and small 150 ms fades that respect Windows "reduce animations".
- **A menu bar in the title bar** (File, Edit, View, Panes, Agents, Browser, Help), each item with its shortcut. `Alt`
  opens it; arrows, Enter and Esc work. Every item runs something Muxbird already did.
- **Sidebar workspaces are soft rounded pills** with a colour dot, a calm attention badge and the folder's own name at
  the end of the path.
- **Big clear numbers** in the usage dashboard, and empty lists (usage, activity, notifications) say what to do next
  with one button.
- Rounded window corners on Windows 11.

### Fixed
- **A notification, its badge and the chat title could appear on the wrong workspace** when several workspaces ran
  Claude in different folders: chats run by Claude's background service report the terminal that started the service.
  Muxbird now uses the hook's own session and folder to find the right terminal.
- A `muxbird.json` or session file saved with a UTF-8 byte-order mark (PowerShell 5, some editors) is read normally
  instead of being ignored.

## [1.10.1] — Fixes

### Fixed
- Fast or many terminals printing at once no longer grow memory without limit or freeze the window and `mb`: output is
  now paced to what the window has drawn, with a bounded backlog while the window is minimised.
- Palette commands that open nothing (layouts, font size, tab commands and others) no longer leave the keyboard focus
  nowhere, so typing is not lost.
- "Check for updates" now shows its answer at once, even while the Claude-hooks notice is open (it came back after OK).
- A new blank browser tab no longer shows a spinner for ever.
- Dropping a tab onto a top-row tab strip now moves or reorders it, instead of always snapping to the window edge.
- A session file that is not valid UTF-8 is now kept as `session.corrupt-…` instead of being skipped and overwritten.
- Git no longer shows non-English file names in quotes, a session from a newer Muxbird is kept on downgrade, a folder
  with an apostrophe no longer breaks the PowerShell integration, an uninstalled custom shell no longer breaks restoring
  the other workspaces (the pane says why it could not start), a rejected browser address no longer shows an error banner,
  dragging a tab or a workspace row is no longer cancelled by agent updates or Alt+Tab, folders like "C# stuff" open
  correctly, double-clicking Spawn no longer starts two spawns, and a shell that stops reading its input no longer
  blocks the other terminals.
- An npm-installed `claude.cmd` is found by Dispatch; the palette, find bar and settings no longer fail on a full
  storage, an empty number box or a closed terminal.

## [1.10.0] — Simple Dispatch

### Added
- **A simpler Dispatch**: the shortcut, the "+" menu and the palette now open one small box: describe what you want, pick
  the agents (chips with their own model list, 1 to 8, remembered), press Start. A cheap planner (Claude Haiku, then Sonnet,
  then just your own comma/line parts) splits the goal into one part per agent and writes a short shared plan that every
  agent receives, so file and element names match. A one-glance preview ("part → agent", Edit, Go) comes before anything
  starts. Code or no code is chosen for you (code only when the folder itself is a Git project with a commit). "Customize"
  opens the detailed view of 1.9.0.
- **A floating Dispatch window** replaces the board: one line per part (starting, ready, working, needs you, done, probably
  done, didn't start), click a line to jump to its pane, "Send task" in the window and as a banner in the pane for agents
  that aren't auto-sent, "Combine selected" for finished parts (stops at the first clash, says which parts changed the same
  file, "Open the file" and "Undo this combine", never resolves anything), "Open result", an optional summary agent. It
  minimises to a `⇶ 2/3` pill, remembers where you left it and comes back after a restart. "Review changes" (palette)
  reopens the review tab.
- **Real model lists**: Claude (aliases and your settings), Codex (its model cache and config), Antigravity (`agy models`) and
  OpenCode (`opencode models`, including the free ones), cached for 24 hours; "other…" still takes any name. Chosen models
  are passed with each agent's own flag (`--model` for Claude and Antigravity, `-m` for Codex and OpenCode).

### Fixed
- A folder without its own Git project no longer uses a parent project that happens to contain it, and nothing ever suggests
  stashing. The preview offers "Make this folder a project" (shows the commands) or runs without code.
- "no branch or commit called main" in a project with nothing saved in it yet is now a plain sentence, with a
  "Save a first version" button (its tooltip shows the Git commands it runs).
- A part whose agent is asking "Do you trust this folder?" (Claude and Codex do in every new copy) now says "needs you"
  instead of "ready" or "didn't start", and Muxbird never offers to paste into that question.
- "Combine selected" is there as soon as one part is done (it used to wait for every part), "Open result" finds `index.html`
  in a sub-folder and folds the window into its pill so the page isn't hidden behind it.
- Starting the same goal twice no longer fails with a Git message (the copies are named `…-2`, `…-3`), and the box starts
  empty after Start. With no connection the planner gives up after a minute (it was four).
- "Open the file" on a conflict never runs a program or script from the project: those are only shown in Explorer. Making a
  folder a project is refused for folders with over 20,000 files and no longer freezes the window.
- Model lists: OpenCode's list no longer includes embedding, speech and image models; "Opus" is capitalised.

## [1.9.0] — Split a goal across agents

### Added
- **Dispatch** (Ctrl+Alt+Shift+Space, palette "Dispatch…", the "+" menu, `mb dispatch`): type a goal and its parts, choose which
  installed agent and model does each, pick Code (one git worktree and branch per part) or No code (each part writes
  `dispatch/<goal>/<part>.md`, never overwriting a file), and Muxbird opens a pane per part, starts the agents. Claude (with
  Muxbird's hooks, which the dialog offers to install) gets its task pasted once it reports ready; every other agent
  waits for your "Send task" click, because a trust or login prompt must never receive a paste. A part whose agent only
  went quiet shows "probably done", never "done". "Suggest parts" asks a one-off Claude with no tools for a split; you edit it before
  starting. An optional head chef agent combines the results. Starting N agents uses about N times the usage of one
  chat; the dialog says so. Muxbird never answers an agent's questions.
- **Dispatch board** (palette): each part's agent, state, time and result, with a jump button, a `⇶ 2/4 done` mark on the
  workspace, and one notification when every part has ended. It survives a restart; nothing is re-sent.
- **Snapshots**: save the whole setup under a name (palette, Settings → Snapshots, `mb snapshot`), open it next to your
  workspaces or replace them (asks first). A snapshot from another PC only types its resume commands.
- **Activity** (Ctrl+Alt+Shift+Y): a timeline of when each agent started, worked, waited (with its question's first line),
  finished or closed, plus dispatch and queue events. Local only, kept 30 days (`agents.activityDays`).

### Fixed
- 1.8.0 shipped with a test name for the `mb` pipe (`muxbird-test`). It is `\\.\pipe\muxbird` again, and CI now fails if a
  test-only name appears in source; test builds set the pipe name at build time instead.
- A Claude chat that Claude's agents view doesn't list is now named from its `/rename` title in the transcript.
- The Light theme is softer (off-white background, darker greys) and, on light backgrounds, low-contrast agent text is
  lifted to a readable contrast.
- The first-run welcome box no longer sits on top of your work: an app shortcut (new workspace, split…) closes it and runs.
- A Dispatch part could stay "working" after its Claude had finished (the finish signal lasted a fraction of a second between two polls); it is now remembered. The head chef's FINAL.md or final branch now counts as its result.

## [1.8.0] — Move things around

### Added
- The sidebar hides and shows with a button or Ctrl+Shift+B. Hidden, it leaves a narrow strip of workspace squares
  (or nothing: `sidebar.collapsed`). Drag its edge to resize it; double-click the edge for the default width.
- Every pane has a tab bar, even with one tab (`tabs.alwaysShow`). Its "+" menu opens a terminal, a shell, a browser,
  an agent, a split, a layout or a template. Middle-click on the empty bar opens a terminal.
- Drag a tab to snap it: onto the edge of a pane to split it, onto the outer edge of the window to split the whole
  workspace, onto the middle of a pane to make it a tab there, onto a workspace in the sidebar to move it. A preview
  shows where it lands; Esc cancels. Nothing is closed or recreated: shells and pages keep running.
- Layouts: 2 side by side, 2 stacked, 1 + 2, 2 + 1, 2 × 2, 3 columns, from the "+" menu, the palette, or
  `mb layout NAME`. Existing tabs are moved in, empty slots get a new terminal, extras stay as tabs.
- Ctrl+Tab opens a list of recently used tabs across all workspaces (hold Ctrl, press Tab; release to jump; Esc cancels).
- Themes: Dark, Light, Pink, Orange, Lime, Blue (Settings → Appearance, "Change theme…", `app.theme`). Every colour
  pair passes WCAG AA; terminal colours you set yourself still win.

### Changed
- Next / previous workspace moved to Ctrl+PageDown / Ctrl+PageUp (Ctrl+Tab is the tab switcher now).

## [1.7.3] — Chats keep their names

### Fixed
- A chat opened with `claude attach` (or resumed from a worktree) is named after its entry in Claude Code's agents
  view in the tab, the chat list and the notifications, instead of "Claude Code". An open chat is no longer also
  listed under Recent.

## [1.7.2] — Your chats, and Claude's own numbers

### Fixed
- The chat list under a workspace shows your chats from Claude Code's agents view for that folder, under the same
  names and states, and nothing else. Clicking one runs `claude attach`. (Without an agents view, session history is
  shown and says so; only then are past Codex chats listed.)
- Claude usage now matches Claude Code's `/stats`: totals come from its own records, and chat files are counted the
  way it counts them. Earlier versions showed about a third of those figures. The 7 and 30 day views follow `/stats` too, including its habit of reading only the
  last 100 MB of a very large chat file; the dashboard says when that leaves something out.

### Changed
- The cost line says it is what the API would charge, not your subscription, and gives the once-per-answer figure too.

## [1.7.1] — A simpler chat list

### Changed
- The chat list is closed by default, and "Recent" inside it too. Click to open, click to close;
  Alt+Shift+Right/Left does the same for the active workspace. At most 5 recent chats, then "more…".
- Recent chats follow what Claude Code's own `/resume` list shows: continued copies, headless (`claude -p`) runs and
  sidechain files are gone, and the age is that of the last message. Forks Claude lists separately stay separate.

### Added
- Right-click a recent chat → "Hide from list"; "Show hidden chats" in the command palette.
- "All time" in the usage dashboard, and `mb usage --all`.

### Fixed
- The website is published again for each release.

## [1.7.0] — Chats, usage, queues

### Added
- A chat list under each workspace: open chats, recent chats to resume, and "+ New chat" (Alt+Shift+Up/Down).
- A usage dashboard from the agents' own files (Ctrl+Alt+Shift+M) and `mb usage --days N --by …`. Figures are estimates.
- A queue of prompts per chat, with a start time (Ctrl+Alt+Shift+J, `mb queue`). It sends only when the agent's hook
  says it has finished, and pauses on any question.
- Workspace templates (`mb new --template`), prompt snippets (Ctrl+Alt+Shift+S), an optional sound when an agent
  needs you, and a keyboard shortcuts sheet (Ctrl+Shift+/).
- "Stop all agents" in the tray, and the number of running agents in its tooltip.

### Changed
- The first time you press ×, Muxbird asks whether to stay in the tray or quit.
- New installs ask before quitting while an agent is working.

## [1.6.4] — Fixes

### Fixed
- Ctrl+V attaches an image in Claude Code and Codex even when the clipboard also holds its link or file path.
- A copied image file can be pasted into Claude Code.
- The logo on the project page is no longer cut off.
- Terminals are no longer resized to a tiny or unchanged size while the window is minimized or maximized (a precaution
  for garbled agent screens).

## [1.6.3] — Why the name, guides, a nicer website

### Added
- About Muxbird says where the name comes from.
- How to get in touch (GitHub issues, Discussions, private security reports) is linked from the hobby note.
- Website: step-by-step guides, a page on free ways to run agents, share previews and a "page not found" page.

## [1.6.2] — Antigravity CLI and Hermes Agent

### Added
- Antigravity CLI (`agy`) and Hermes Agent are recognised: status dot, tab mark, agent navigator and resume after a
  restart.
- `mb install-hooks agy` and `mb install-hooks hermes` (also in Settings). These follow the agents' documentation and
  have not yet been tried with a signed-in agent.

## [1.6.1] — Memory leak fixed

### Fixed
- Closed terminals are freed again. A terminal add-on never stopped its cursor-blink timer, so memory grew with every
  closed terminal and every tab or workspace switch.

### Removed
- The one-time copy of data from svs_cmux (the old name) and the offer to uninstall it.

## [1.6.0] — Tested end to end

### Added
- A new website with an animated story page and generated documentation (shortcuts, CLI, agents, settings), built from
  the source so it can't drift from the app.

### Fixed
- Confirm and Alert boxes work again in every page, including the built-in browser (a plugin had replaced them, so
  "Are you sure?" questions were skipped). Choosing a folder now uses Muxbird's own picker.
- `mb uninstall-hooks` puts your agent's settings file back exactly as it was.
- The Review tab shows changes agents committed while it was in the background.
- A session that cannot be saved (read-only or locked file) is logged and shown instead of failing silently.
- Links printed by programs in the terminal open only when they are http or https.
- `mb browser type` appends to a field, and modifier keys can be pressed on their own.

### Known issues
- Opening and closing many terminals in one session slowly grows memory (about 0.5 MB of script memory plus some
  native memory per closed terminal); restart Muxbird after heavy tab churn. Fixed in 1.6.1.

### Changed
- The "thank you" note about the project's hobby nature was reworded everywhere (README, About box, welcome screen).
- The project moved to a new GitHub owner; every link and the update address point to it.

## [1.5.0] — Ready for the public

### Security
- The `mb` pipe now accepts only the Windows user that runs Muxbird (before, other local accounts could see it).
- The app's web view has a strict content-security policy.
- `mb spawn` prompts containing typographic quotes or control characters can no longer break out of the quoted
  command line.
- Releases are built by GitHub Actions from pinned third-party actions; Dependabot watches the dependencies;
  the release build checks its own programs for personal paths.

### Fixed
- A stray `c` no longer appears at the prompt of a restored PowerShell terminal.

### Changed
- The copyright holder and installer publisher are now "The Muxbird Authors" / "Muxbird".

## [1.4.0] — Shipping

### Added
- **Updates:** "Check for updates" (palette and About) asks GitHub for the newest signed version and installs it
  only when you click (your session is saved first). A check at startup is **opt-in** (welcome screen / Settings →
  General, off by default); PRIVACY.md says exactly what the request is.
- **Portable ZIP:** unzip anywhere (even a USB stick) and run `muxbird.exe`; a `portable.txt` next to it keeps
  all data (settings, session, browser profile, logs) in a `data` folder beside the exe and writes nothing to
  AppData. A portable copy only tells you when a new ZIP exists.
- **winget and Scoop:** `winget install Muxbird.Muxbird` (once accepted) and a Scoop bucket in this repository
  (`scoop bucket add muxbird https://github.com/<owner>/muxbird`, then `scoop install muxbird`).
- **Releases are built by CI** (GitHub Actions): installer, portable ZIP, `SHA256SUMS.txt` and the update manifest,
  with the changelog as release notes. Every push runs the type check, the self-checks and the Rust tests.
- About now links to GitHub, the website, donate and the privacy page.

### Changed
- `npm run tauri build` signs the update package and needs the maintainer's key; contributors use the
  unsigned build line in the README.

## [1.3.0] — Standout features

### Added
- **Phone alerts** (opt-in, Settings → Notifications): "<agent> needs you — <workspace>" on your phone through the
  free ntfy app, only while you're away from Muxbird (default 60 s), at most one per terminal every 2 minutes.
  A QR code subscribes your phone; "Send test" checks it. PRIVACY.md lists exactly what is sent.
- **Usage and cost per agent:** tokens from Claude Code's and Codex's own session files (read-only), with an
  **estimated** cost from an editable price table (`usage.prices` in muxbird.json). In Ctrl+Shift+A, optionally
  in the sidebar (`sidebar.showUsage`), and `mb usage [--json]`.
- **`mb spawn N AGENT "PROMPT"`** (and "Spawn agents on git worktrees…" in the palette): N agents on N new git
  worktrees of the repo, side by side in a new workspace, plus a **Review** tab: each worktree's diff against its
  base (j/k files, n/p hunks), "Merge this one" (shows the git commands first, stops on conflicts) and
  "Clean up the others". `mb review` opens it again.
- **cmux-compatible CLI:** `mb` accepts cmux's command names, flags and refs (`new-split`, `focus-panel --panel`,
  `workspace:2`, …); panes get `CMUX_WORKSPACE_ID` / `CMUX_SURFACE_ID`; an optional `cmux` command
  (Settings → General) for scripts written for cmux. Not affiliated with cmux.

## [1.2.0] — Ready for everyone, all agents

### Added
- **Windows 10** (22H2) support: the installer installs WebView2 when it's missing.
- **Every shell:** PowerShell 7, Windows PowerShell, Command Prompt, Git Bash and WSL distributions, from a "+" menu
  in the tab bar or "New tab: …" in the palette. The sidebar follows the current folder in all of them.
- **Welcome screen** on the very first start: shell, start folder, and which coding agents to hook up.
- **Settings screen** (Ctrl+Shift+,): every setting, including shortcuts with conflict warnings. It edits
  `muxbird.json` and keeps your comments; "Open settings file" still opens the file.
- **All coding agents:** Claude Code, Codex, Gemini CLI, Qwen Code, Aider, Copilot CLI, Cursor CLI, OpenCode, Amp
  and Goose are recognised in any terminal, with their state (working / waiting for you / done / idle).
- **Agent navigator** (Ctrl+Shift+A): every agent in every workspace, the ones waiting for you first.
  Ctrl+Shift+U now jumps to a waiting agent first.
- **Notifications for more agents:** `mb install-hooks claude|gemini|codex|aider|--all` (or the Settings / welcome
  screen) hooks an agent up, backup first; `mb uninstall-hooks` removes only what Muxbird added.
- **Resume after a restart for every agent that supports it**, switchable per agent.
- **Problem reports:** if something goes wrong, a banner offers "Copy report" / "Report on GitHub". Nothing is
  sent automatically, and `mb diagnostics` hides your user folder and name.

### Changed
- The old `SVS_CMUX_*` environment variables are gone (use `MUXBIRD_*`).

## [1.1.0] — Muxbird

### Changed
- The app is now called **Muxbird** (it was svs_cmux): `muxbird.exe`, the command-line tool `mb`, the settings
  file `muxbird.json`, the named pipe `\\.\pipe\muxbird`, and `MUXBIRD_*` environment variables in the terminals.
- New logo and icons.

### Added
- On first start, your svs_cmux data (session, settings, window position, browser logins, logs) is **copied**
  to Muxbird's folders. The old folders are left as they were.
- A notice offers to re-point Claude Code hooks from the old `svs.exe` to `mb.exe` (with a backup), and one
  offers to uninstall the old svs_cmux app.
- "About Muxbird" in the command palette, with the open-source credits.
- MIT licence, privacy note, security policy, contributing guide.

### Kept for one release
- The terminals still also get the old `SVS_CMUX_*` environment variables, so hooks installed by svs_cmux keep
  working until they're re-pointed.
