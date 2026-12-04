# Privacy

Muxbird has **no telemetry and no account**. It doesn't collect, send or sell anything about you or your work.

## Network access

Muxbird itself makes no network calls, except:

- **Web pages you open** in its built-in browser (like any browser).
- **Update check** (opt-in): off by default. It runs only when you press "Check for updates" (palette or About) or
  turn on "Check for updates when Muxbird starts" (welcome screen or Settings). It is one HTTPS request to
  `github.com/<owner>/muxbird/releases/latest/download/latest.json` (a small file with the newest version number and
  download link). Like any web request it tells GitHub your IP address; the request itself carries your Muxbird
  version and Windows type (x64), nothing else. An update is downloaded and installed only when you click "Install
  and restart" (your session is saved first), and its signature is checked against a key built into Muxbird. A
  portable copy never installs anything: it only tells you a new ZIP exists.
- **Phone alerts** (opt-in, Settings → Notifications): off unless you turn them on. When an agent waits for you
  (or a notification arrives) and Muxbird has been in the background for a while (default 60 s), Muxbird sends
  **one HTTPS POST** to the ntfy server you chose (default `https://ntfy.sh`), at most one per terminal every 2 minutes.
  Exactly what is sent:
  - your topic (a random name like `muxbird-k3x9…`, made on your PC);
  - a title: `<agent> needs you — <workspace name> / <chat name>`;
  - the text "Open Muxbird to see it.", or — only if you turn on "Include the agent's message text" — the agent's
    notification text (for example "Claude needs your permission to use Bash").

  Nothing else: no file contents, no folders, no account, no device ID. ntfy.sh is a public service run by a third
  party; anyone who knows your topic can read these alerts, so keep it private (or use your own ntfy server).

The programs you run in its terminals (shells, coding agents) make their own network calls; Muxbird doesn't see or change those.

## Where your data stays

Everything stays on your PC:

| What | Where |
|---|---|
| Settings and the saved session (layout, folders, scrollback) | `%APPDATA%\Muxbird\` |
| Built-in browser profile (cookies, logins), log files | `%LOCALAPPDATA%\Muxbird-data\` |
| The program itself | `%LOCALAPPDATA%\Muxbird\` |

Uninstalling removes the program and keeps your data folders. Delete them yourself if you want them gone.

## Other programs' settings

Muxbird only changes another program's settings (for example Claude Code's `~/.claude/settings.json`, to get
"needs your input" notifications) when you click to allow it. It makes a backup first and shows what will change.

## Problem reports

If you report a problem, you choose what to send. `mb diagnostics` prints the details on your screen first.
