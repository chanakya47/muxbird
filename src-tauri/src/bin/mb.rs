// mb: command-line client for the running Muxbird app (talks over \\.\pipe\muxbird).
// Plain console program: std + serde_json only.
use serde_json::{Map, Value, json};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::mpsc;
use std::time::Duration;
use std::os::windows::process::CommandExt;

#[path = "../paths.rs"]
mod paths;

// test builds set MUXBIRD_TEST_PIPE when compiling; the constant itself is never edited
const PIPE: &str = match option_env!("MUXBIRD_TEST_PIPE") { Some(p) => p, None => r"\\.\pipe\muxbird" };
/// Child processes (reg, where) must not flash a console window when the app runs mb.exe in the background.
const NO_WINDOW: u32 = 0x0800_0000;

const USAGE: &str = "mb - control the running Muxbird app

workspaces:
  mb list [--json]                        workspaces > panes > tabs
  mb usage [--json]                       tokens + estimated cost per workspace and agent
  mb usage [--days N|--all] [--by agent|model|project] [--json]   from all history (default 7 days, by model)
  mb spawn N AGENT 'PROMPT' [--base B] [--name P]   N agents (claude|codex|gemini|qwen) on N new git worktrees
                                           of this repo, side by side in a new workspace (+ a Review tab)
  mb review [--name P]                    the Review tab (diff + merge) for this repo's spawned worktrees
  mb dispatch GOAL --part TITLE=AGENT[:MODEL] … (--code|--no-code) [--chef AGENT[:MODEL]] [--layout NAME]
                                           split one goal across 1-8 agents (each uses its own quota: N agents = N x the usage)
  mb dispatch list|status [--json]         the Dispatch board: each part's state and result
  mb current-workspace [--json]
  mb new [--cwd PATH] [--name NAME]       new workspace
  mb new --template NAME                  new workspace from a saved template (runs its commands)
  mb queue add TEXT [--surface ID]        prompts sent one by one when the agent has finished
  mb queue list|clear|pause|resume [--surface ID] [--json]
  mb queue start --at HH:MM [--surface ID]
  mb select-workspace --workspace ID
  mb close-workspace [--workspace ID]
  mb rename NAME [--workspace ID]
panes and tabs:
  mb split right|down|left|up [--pane ID] [--command \"CMD\"]
  mb new-tab [--pane ID] [--cwd PATH] [--name NAME]
  mb close-tab [--surface ID]
  mb rename-tab NAME [--surface ID]       (empty NAME clears it)
  mb focus ID                             a workspace, pane or tab id
  mb identify [--json]                    the ids of the terminal you run it in
input:
  mb send TEXT [--surface ID] [--enter]   TEXT understands \\r \\n \\t \\e \\\\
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
  mb snapshot save|open|delete NAME | list [--replace]   named session snapshots (Settings > Snapshots)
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
  mb layout NAME [--workspace ID]         side-by-side, stacked, one-two, two-one, grid, columns (moves tabs, closes none)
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
exit codes: 0 ok, 1 error from the app, 2 Muxbird not running, 3 bad usage";

fn main() {
    std::process::exit(run(std::env::args().skip(1).collect()));
}

enum Failure {
    App(String),
    NotRunning,
    Usage(String),
}

fn run(args: Vec<String>) -> i32 {
    match args.first().map(String::as_str) {
        None => fail(Failure::Usage(String::new())),
        Some("--help" | "-h" | "help") => {
            println!("{USAGE}");
            0
        }
        Some("claude-hook") => {
            agent_hook("claude", args.get(1).map(String::as_str).unwrap_or(""));
            0 // never disturb Claude
        }
        Some("agent-hook") => {
            agent_hook(args.get(1).map(String::as_str).unwrap_or(""), args.get(2).map(String::as_str).unwrap_or(""));
            0 // never disturb the agent
        }
        Some(c @ ("install-hooks" | "uninstall-hooks")) => match hooks_cmd(c == "install-hooks", &args[1..]) {
            Ok(()) => 0,
            Err(e) => fail(Failure::App(e)),
        },
        Some("hooks-status") => {
            hooks_status(args.iter().any(|a| a == "--json"));
            0
        }
        Some("completion") => match args.get(1).map(String::as_str) {
            Some("powershell") => {
                print!("{}", completion_powershell());
                0
            }
            _ => fail(Failure::Usage("mb completion needs: powershell".into())),
        },
        Some("diagnostics") => {
            let report = args.iter().any(|a| a == "--report");
            print!("{}", diagnostics(if report { 30 } else { 50 }));
            0
        }
        Some("install-claude-hooks") => match hooks_cmd(true, &["claude".to_string()]) {
            Ok(()) => 0,
            Err(e) => fail(Failure::App(e)),
        },
        Some(_) => {
            // cmux's names and flags work too (also through the optional `cmux` shim)
            let shim = std::env::var_os("MUXBIRD_CMUX").is_some();
            let mut args = cmux_translate(&args, shim);
            if args.iter().any(|a| a.split_once(':').is_some_and(|(k, n)| matches!(k, "workspace" | "surface" | "pane" | "panel" | "tab") && n.parse::<u32>().is_ok())) {
                match request(&json!({ "cmd": "list", "args": {}, "caller_pane": caller_surface() })) {
                    Ok(resp) if resp["ok"] == true => {
                        if let Err(e) = resolve_refs(&mut args, &resp["data"]) {
                            return fail(Failure::App(e));
                        }
                    }
                    Ok(resp) => return fail(Failure::App(resp["error"].as_str().unwrap_or("error").to_string())),
                    Err(f) => return fail(f),
                }
            }
            match command(&args[0], &args[1..]) {
                Ok(()) => 0,
                Err(f) => fail(f),
            }
        }
    }
}

fn fail(f: Failure) -> i32 {
    match f {
        Failure::App(e) => {
            eprintln!("mb: {e}");
            1
        }
        Failure::NotRunning => {
            eprintln!("mb: Muxbird is not running");
            2
        }
        Failure::Usage(msg) => {
            if !msg.is_empty() {
                eprintln!("mb: {msg}\n");
            }
            eprintln!("{USAGE}");
            3
        }
    }
}

/// Splits `args` into positionals and `--flag value` / boolean flags. `--` ends the options.
/// Unknown flags are a usage error.
fn parse(args: &[String], valued: &[&str], boolean: &[&str]) -> Result<(Vec<String>, HashMap<String, String>), Failure> {
    let (mut pos, mut flags) = (Vec::new(), HashMap::new());
    let mut it = args.iter();
    while let Some(a) = it.next() {
        if a == "--" {
            pos.extend(it.by_ref().cloned());
            break;
        }
        if let Some(name) = a.strip_prefix("--") {
            if boolean.contains(&name) {
                flags.insert(name.to_string(), String::new());
            } else if valued.contains(&name) {
                let v = it.next().ok_or_else(|| Failure::Usage(format!("--{name} needs a value")))?;
                let key = if name == "tab" { "surface" } else { name }; // --tab = --surface
                // --part may repeat (mb dispatch): the values are joined with a separator no one types
                match flags.get_mut(key) {
                    Some(old) if key == "part" => { old.push('\u{1f}'); old.push_str(v); }
                    _ => { flags.insert(key.to_string(), v.clone()); }
                }
            } else {
                return Err(Failure::Usage(format!("unknown option --{name}")));
            }
        } else {
            pos.push(a.clone());
        }
    }
    Ok((pos, flags))
}

/// (valued flags, boolean flags, positional names, how many positionals are required)
type Spec = (&'static [&'static str], &'static [&'static str], &'static [&'static str], usize);

const SURF: &[&str] = &["surface", "tab", "pane"];

fn spec(cmd: &str) -> Option<Spec> {
    Some(match cmd {
        "ping" | "clear-notifications" | "reload-config" => (&[], &[], &[], 0),
        "identify" | "list" | "current-workspace" | "list-notifications" => (&[], &["json"], &[], 0),
        "usage" => (&["days", "by"], &["json", "all"], &[], 0),
        "select-workspace" | "close-workspace" | "clear-progress" | "clear-log" => (&["workspace"], &[], &[], 0),
        "new" => (&["cwd", "name", "template"], &[], &[], 0),
        "queue" => (&["surface", "tab", "pane", "at"], &["json"], &["action", "text"], 1),
        "new-tab" => (&["pane", "cwd", "name"], &[], &[], 0),
        "close-tab" => (SURF, &[], &[], 0),
        "rename-tab" => (SURF, &[], &["name"], 1),
        "split" => (&["pane", "command"], &[], &["dir"], 1),
        "send" => (SURF, &["enter"], &["text"], 1),
        "send-key" => (SURF, &[], &["key"], 1),
        "focus" => (&[], &[], &["id"], 1),
        "spawn" => (&["base", "name", "cwd"], &[], &["n", "agent", "prompt"], 3),
        "review" => (&["name", "cwd"], &[], &[], 0),
        "dispatch" => (&["part", "chef", "layout", "cwd"], &["code", "no-code", "json"], &["goal"], 1),
        "snapshot" => (&[], &["json", "replace"], &["action", "name"], 1),
        "rename" => (&["workspace"], &[], &["name"], 1),
        "layout" => (&["workspace"], &[], &["name"], 1),
        "notify" => (&["title", "subtitle", "body", "surface", "tab", "pane"], &[], &["body"], 0),
        "set-status" => (&["icon", "color", "priority", "workspace"], &[], &["key", "text"], 2),
        "clear-status" => (&["workspace"], &[], &["key"], 1),
        "list-status" | "sidebar-state" => (&["workspace"], &["json"], &[], 0),
        "set-progress" => (&["label", "workspace"], &[], &["value"], 1),
        "log" => (&["level", "source", "workspace"], &[], &["text"], 1),
        "list-log" => (&["limit", "workspace"], &["json"], &[], 0),
        "restore-session" => (&["from", "export"], &["force"], &[], 0),
        "config-path" | "palette" => (&[], &[], &[], 0),
        "list-themes" => (&[], &["json"], &[], 0),
        "set-color" => (&["workspace"], &[], &["color"], 1),
        "move-workspace" => (&["workspace"], &[], &["to"], 1),
        "zoom-pane" => (&["pane"], &[], &[], 0),
        "equalize" => (&["workspace"], &[], &[], 0),
        "font-size" => (&[], &[], &["value"], 1),
        _ => return None,
    })
}

fn number(s: &str, what: &str) -> Result<Value, Failure> {
    s.parse::<f64>().map(|n| json!(n)).map_err(|_| Failure::Usage(format!("{what} must be a number")))
}

const BROWSER_VALUED: &[&str] = &[
    "surface", "tab", "load-state", "selector", "text", "url-contains", "function", "timeout-ms", "dy", "dx", "out",
    "attr", "property", "name", "nth", "max-depth", "script", "domain", "path",
];
const BROWSER_BOOL: &[&str] =
    &["json", "snapshot-after", "interactive", "compact", "full-page", "hard", "down", "first", "last", "all"];
const BROWSER_SUBS: &[&str] = &[
    "open", "open-split", "identify", "navigate", "back", "forward", "reload", "url", "focus-webview", "zoom", "devtools",
    "wait", "click", "dblclick", "hover", "focus", "check", "uncheck", "scroll-into-view", "type", "fill", "press",
    "keydown", "keyup", "select", "scroll", "snapshot", "screenshot", "get", "is", "find", "highlight", "eval",
    "addinitscript", "addscript", "addstyle", "cookies", "storage", "tab", "console", "errors", "dialog",
];

/** `mb browser [--surface ID] SUB …` → {"sub", "pos", "flags"} for the app. */
fn parse_browser(rest: &[String]) -> Result<Value, Failure> {
    let (pos, flags) = parse(rest, BROWSER_VALUED, BROWSER_BOOL)?;
    let Some((sub, args)) = pos.split_first() else {
        return Err(Failure::Usage("mb browser needs a subcommand".into()));
    };
    if !BROWSER_SUBS.contains(&sub.as_str()) {
        return Err(Failure::Usage(format!("unknown browser subcommand '{sub}'")));
    }
    let mut args = args.to_vec();
    let mut flags: Map<String, Value> = flags.into_iter().map(|(k, v)| (k, json!(v))).collect();
    if sub == "eval" && let Some(file) = flags.remove("script") {
        let file = file.as_str().unwrap_or_default().to_string();
        let code = std::fs::read_to_string(&file).map_err(|e| Failure::App(format!("can't read {file}: {e}")))?;
        args = vec![code];
    }
    if let Some(out) = flags.get("out").and_then(Value::as_str).map(str::to_string) {
        // the app writes the file: make the path absolute from where mb runs
        let abs = std::path::absolute(&out).map_err(|e| Failure::App(format!("bad --out path: {e}")))?;
        flags.insert("out".into(), json!(abs.to_string_lossy()));
    }
    Ok(json!({ "sub": sub, "pos": args, "flags": flags }))
}

fn browser(rest: &[String]) -> Result<(), Failure> {
    let args = parse_browser(rest)?;
    let as_json = args["flags"].get("json").is_some();
    let data = call("browser", args)?;
    if as_json {
        println!("{}", ascii_json(&data["data"]));
    } else if let Some(text) = data["text"].as_str().filter(|t| !t.is_empty()) {
        println!("{text}");
    }
    Ok(())
}

// --- cmux compatibility: cmux's command names and flags, mapped onto ours (`cmux.cmd` runs `mb` with MUXBIRD_CMUX=1) ---

/// cmux's command line → ours (names, flags, keys). Refs like workspace:2 are resolved later (they need the app).
/// `shim`: called as `cmux` (then `send` text's \n means Enter, as in cmux).
fn cmux_translate(args: &[String], shim: bool) -> Vec<String> {
    let Some(first) = args.first() else { return vec![] };
    // --x=y → --x y; options cmux has that we don't need: --window, --socket, --id-format
    let mut rest: Vec<String> = Vec::new();
    let mut it = args[1..].iter();
    while let Some(a) = it.next() {
        let (flag, inline) = match a.strip_prefix("--").and_then(|f| f.split_once('=')) {
            Some((f, v)) => (format!("--{f}"), Some(v.to_string())),
            None => (a.clone(), None),
        };
        if matches!(flag.as_str(), "--window" | "--socket" | "--id-format") {
            if inline.is_none() {
                it.next();
            }
            continue;
        }
        rest.push(if flag == "--panel" { "--surface".into() } else { flag });
        rest.extend(inline);
    }
    let cmd = match first.as_str() {
        "new-workspace" => "new",
        "list-workspaces" | "list-panels" | "list-pane-surfaces" | "list-surfaces" => "list",
        "new-split" => "split",
        "focus-panel" | "focus-surface" => "focus",
        c => c,
    };
    match cmd {
        // split targets a pane (a tab id works too)
        "split" => {
            for a in rest.iter_mut() {
                if a == "--surface" {
                    *a = "--pane".into();
                }
            }
        }
        // focus-panel --panel X → focus X
        "focus" => {
            if let Some(i) = rest.iter().position(|a| a == "--surface") {
                if i + 1 < rest.len() {
                    let id = rest.remove(i + 1);
                    rest.remove(i);
                    rest.insert(0, id);
                }
            }
        }
        // ctrl+c → ctrl-c
        "send-key" => {
            for a in rest.iter_mut().filter(|a| !a.starts_with("--")) {
                *a = a.replace('+', "-");
            }
        }
        "send" if shim => {
            let mut skip = false;
            for a in rest.iter_mut() {
                if skip {
                    skip = false;
                    continue;
                }
                if a.starts_with("--") {
                    skip = a == "--surface" || a == "--tab" || a == "--pane";
                    continue;
                }
                *a = a.replace("\\n", "\\r").replace('\n', "\r"); // cmux: \n = press Enter
            }
        }
        _ => {}
    }
    std::iter::once(cmd.to_string()).chain(rest).collect()
}

/// workspace:N / surface:N / pane:N (cmux refs, 1-based) → our ids, using `mb list --json` data. surface:N and
/// pane:N count in the workspace given with --workspace, else the active one. Other values pass through.
fn resolve_refs(args: &mut [String], list: &Value) -> Result<(), String> {
    let wss: Vec<&Value> = list["workspaces"].as_array().map(|a| a.iter().collect()).unwrap_or_default();
    let ws_ref = |r: &str| -> Option<&Value> {
        let n: usize = r.strip_prefix("workspace:")?.parse().ok()?;
        wss.iter().copied().find(|w| w["index"].as_u64() == Some(n as u64))
    };
    let target_ws = args.windows(2).find(|w| w[0] == "--workspace").and_then(|w| ws_ref(&w[1]).or_else(|| wss.iter().copied().find(|x| x["id"] == w[1].as_str())))
        .or_else(|| wss.iter().copied().find(|w| w["active"] == true));
    for a in args.iter_mut() {
        let Some((kind, n)) = a.split_once(':') else { continue };
        let Ok(n) = n.parse::<usize>() else { continue };
        let id = match kind {
            "workspace" => ws_ref(a).and_then(|w| w["id"].as_str()),
            "pane" => target_ws.and_then(|w| w["panes"].as_array()?.get(n.checked_sub(1)?)?["id"].as_str()),
            "surface" | "panel" | "tab" => target_ws.and_then(|w| {
                w["panes"].as_array()?.iter().flat_map(|p| p["surfaces"].as_array().into_iter().flatten()).nth(n.checked_sub(1)?)?["id"].as_str()
            }),
            _ => continue,
        };
        *a = id.ok_or_else(|| format!("no {a} here"))?.to_string();
    }
    Ok(())
}

fn command(cmd: &str, rest: &[String]) -> Result<(), Failure> {
    if cmd == "browser" {
        return browser(rest);
    }
    let (args, flags) = build_args(cmd, rest)?;
    let data = call(cmd, Value::Object(args))?;
    print_result(cmd, &data, &flags);
    Ok(())
}

/// The request's `args` for a command line (no I/O except making paths absolute), plus the parsed flags.
fn build_args(cmd: &str, rest: &[String]) -> Result<(Map<String, Value>, HashMap<String, String>), Failure> {
    let usage = |m: &str| Failure::Usage(m.to_string());
    let Some((valued, boolean, names, required)) = spec(cmd) else {
        return Err(usage(&format!("unknown command '{cmd}'")));
    };
    let (pos, flags) = parse(rest, valued, boolean)?;
    if pos.len() < required {
        return Err(usage(&format!("{cmd} needs {}", names[..required].join(" ").to_uppercase())));
    }
    if pos.len() > names.len() {
        return Err(usage(&format!("too many arguments for {cmd} (quote text that has spaces)")));
    }
    let mut args = Map::new();
    for (k, v) in &flags {
        if !boolean.contains(&k.as_str()) {
            args.insert(k.clone(), json!(v));
        }
    }
    for (name, v) in names.iter().zip(&pos) {
        if !args.contains_key(*name) {
            args.insert(name.to_string(), json!(v)); // e.g. --body wins over a positional body
        }
    }
    match cmd {
        "notify" if !args.contains_key("body") && !args.contains_key("title") => {
            return Err(usage("notify needs a body or --title"));
        }
        "split" if !["right", "down", "left", "up"].contains(&pos[0].as_str()) => {
            return Err(usage("split needs right, down, left or up"));
        }
        "move-workspace" if !["up", "down", "top", "bottom"].contains(&pos[0].as_str()) => {
            return Err(usage("move-workspace needs up, down, top or bottom"));
        }
        "font-size" if pos[0] != "reset" && pos[0].trim_start_matches(['+', '-']).parse::<u32>().is_err() => {
            return Err(usage("font-size needs +N, -N, reset or a size N"));
        }
        "send" => {
            let mut text = unescape(&pos[0]);
            if flags.contains_key("enter") {
                text.push('\r');
            }
            args.insert("text".into(), json!(text));
        }
        "set-progress" => {
            args.insert("value".into(), number(&pos[0], "VALUE")?);
        }
        "spawn" | "review" => {
            if cmd == "spawn" && !matches!(pos[0].parse::<u32>(), Ok(1..=8)) {
                return Err(usage("spawn needs N from 1 to 8, e.g. mb spawn 2 claude \"add a README line\""));
            }
            if cmd == "spawn" {
                args.insert("n".into(), json!(pos[0].parse::<u32>().unwrap_or(0)));
            }
            // the repo is the folder mb runs in (the shell's current folder), unless --cwd says otherwise
            let cwd = flags.get("cwd").cloned().map(std::path::PathBuf::from).or_else(|| std::env::current_dir().ok());
            if let Some(c) = cwd.and_then(|c| std::path::absolute(c).ok()) {
                args.insert("cwd".into(), json!(c.to_string_lossy()));
            }
        }
        "dispatch" => {
            if pos[0] == "list" || pos[0] == "status" {
                args.insert("action".into(), json!("status"));
            } else {
                if flags.contains_key("code") == flags.contains_key("no-code") {
                    return Err(usage("dispatch needs exactly one of --code or --no-code"));
                }
                args.insert("code".into(), json!(flags.contains_key("code")));
                let parts: Vec<&str> = flags.get("part").map(|p| p.split('\u{1f}').collect()).unwrap_or_default();
                if parts.is_empty() || parts.len() > 8 || parts.iter().any(|p| !p.contains('=')) {
                    return Err(usage("dispatch needs 1 to 8 --part \"title=agent:model\""));
                }
                args.insert("parts".into(), json!(parts));
                args.remove("part");
                let cwd = flags.get("cwd").cloned().map(std::path::PathBuf::from).or_else(|| std::env::current_dir().ok());
                if let Some(c) = cwd.and_then(|c| std::path::absolute(c).ok()) {
                    args.insert("cwd".into(), json!(c.to_string_lossy()));
                }
            }
        }
        "snapshot" => {
            let act = pos[0].as_str();
            if !["save", "list", "open", "delete"].contains(&act) {
                return Err(usage("snapshot needs save, list, open or delete"));
            }
            if act != "list" && pos.len() < 2 {
                return Err(usage(&format!("snapshot {act} needs a NAME")));
            }
            if flags.contains_key("replace") {
                args.insert("replace".into(), json!(true));
            }
        }
        "set-status" if flags.contains_key("priority") => {
            args.insert("priority".into(), number(&flags["priority"], "--priority")?);
        }
        "restore-session" => {
            // the app reads/writes these files: make them absolute from where mb runs
            for key in ["from", "export"] {
                if let Some(p) = flags.get(key) {
                    let abs = std::path::absolute(p).map_err(|e| Failure::App(format!("bad path {p}: {e}")))?;
                    args.insert(key.into(), json!(abs.to_string_lossy()));
                }
            }
            if flags.contains_key("force") {
                args.insert("force".into(), json!(true));
            }
        }
        // boolean flags are not forwarded on their own
        "usage" if flags.contains_key("all") => {
            args.insert("all".into(), json!(true));
        }
        "list-log" if flags.contains_key("limit") => {
            args.insert("limit".into(), number(&flags["limit"], "--limit")?);
        }
        _ => {}
    }
    Ok((args, flags))
}

fn print_result(cmd: &str, data: &Value, flags: &HashMap<String, String>) {
    let data = data.clone();
    let json_flag = flags.contains_key("json");
    match cmd {
        "list" if !json_flag => print_tree(&data),
        "usage" if !json_flag && data.get("rows").is_some() => print_report(&data),
        "usage" if !json_flag => print_usage(&data),
        "queue" if !json_flag => {
            if let Some(p) = data["paused"].as_str() {
                println!("paused ({p})");
            }
            if let Some(at) = data["startAt"].as_str() {
                println!("starts {at}");
            }
            for (i, item) in data["items"].as_array().into_iter().flatten().enumerate() {
                println!("{:>2}  {:<8} {}", i + 1, item["status"].as_str().unwrap_or(""), item["text"].as_str().unwrap_or("").replace('\n', " "));
            }
        }
        "ping" => println!("pong"),
        "reload-config" => println!("muxbird.json reloaded"),
        "config-path" => println!("{}", data["path"].as_str().unwrap_or_default()),
        "list-themes" if !json_flag => print_themes(&data),
        "font-size" => println!("font size {}", data["fontSize"]),
        "zoom-pane" => println!("{}", if data["zoomed"].as_bool() == Some(true) { "zoomed" } else { "unzoomed" }),
        "new" | "new-tab" | "split" => println!("{}", ascii_json(&data)),
        "spawn" if !json_flag => {
            println!("spawned {} worktree(s) from {} in {}:", data["worktrees"].as_array().map_or(0, Vec::len), data["base"].as_str().unwrap_or("?"), data["root"].as_str().unwrap_or("?"));
            for w in data["worktrees"].as_array().into_iter().flatten() {
                println!("  {}  {}", w["branch"].as_str().unwrap_or("?"), w["path"].as_str().unwrap_or("?"));
            }
            println!("note: an agent may ask to trust each new folder the first time; answer in its pane (Muxbird never answers for you)");
            println!("review and merge in the workspace's \"Review\" tab (or: mb review)");
        }
        "review" => println!("opened the Review tab"),
        "dispatch" if !json_flag && data["dispatches"].is_array() => {
            for d in data["dispatches"].as_array().into_iter().flatten() {
                println!("{}  {}  ({})", d["pill"].as_str().unwrap_or(""), d["goal"].as_str().unwrap_or(""), d["summary"].as_str().unwrap_or(""));
                for p in d["parts"].as_array().into_iter().flatten() {
                    println!("  {:<10} {:<22} {}", p["state"].as_str().unwrap_or(""), p["title"].as_str().unwrap_or(""), p["result"].as_str().unwrap_or(""));
                }
            }
        }
        "dispatch" if !json_flag => println!("dispatch started: {} part(s); watch it with `mb dispatch status` or the Dispatch board", data["parts"]),
        "snapshot" if !json_flag => {
            if let Some(list) = data["snapshots"].as_array() {
                for s in list {
                    println!("{:<30} {} workspace(s)  {}", s["name"].as_str().unwrap_or(""), s["workspaces"], s["saved_at"].as_str().unwrap_or(""));
                }
            } else if let Some(n) = data["workspacesAdded"].as_u64() {
                println!("added {n} workspace(s)");
            } else {
                println!("ok");
            }
        }
        "restore-session" => match (data["exported"].as_str(), data["workspacesAdded"].as_u64()) {
            (Some(p), _) => println!("exported the current session to {p}"),
            (_, Some(n)) => println!("added {n} workspace(s)"),
            _ => {}
        },
        _ if json_flag => println!("{}", ascii_json(&data)),
        "identify" | "current-workspace" | "list-notifications" | "list-status" | "list-log" | "sidebar-state" => {
            println!("{}", serde_json::to_string_pretty(&data).unwrap_or_default())
        }
        _ => {}
    }
}

fn tok(n: u64) -> String {
    match n {
        n if n >= 1_000_000 => format!("{:.1}M", n as f64 / 1e6),
        n if n >= 1000 => format!("{}k", (n as f64 / 1000.0).round()),
        n => n.to_string(),
    }
}

/// `mb usage`: tokens per workspace and agent (from the agents' own session files) + the estimated cost.
/// `mb usage --days N --by …`
fn print_report(data: &Value) {
    let days = data["days"].as_u64().unwrap_or(0);
    let period = if days == 0 { "all time".to_string() } else { format!("last {days} day(s)") };
    println!("{period} by {} (estimate; cost at API list prices)", data["by"].as_str().unwrap_or(""));
    let line = |name: &str, r: &Value| {
        // a split Claude does not record is left out, not printed as 0
        let cost = r["cost"].as_f64().unwrap_or(0.0);
        match r["input"].as_u64() {
            Some(input) => println!("{:<44} in {:>11}  out {:>10}  cache {:>12}  ~${:.2}", name, input, r["output"].as_u64().unwrap_or(0), r["cacheRead"].as_u64().unwrap_or(0) + r["cacheWrite"].as_u64().unwrap_or(0), cost),
            None => println!("{:<44} tokens {:>13}  ~${:.2}", name, r["tokens"].as_u64().unwrap_or(0), cost),
        }
    };
    for r in data["rows"].as_array().into_iter().flatten() {
        let name: String = r["name"].as_str().unwrap_or("").chars().take(44).collect();
        line(&name, r);
    }
    line("total", &data["total"]);
}

fn print_usage(d: &Value) {
    let mut any = false;
    for ws in d["workspaces"].as_array().into_iter().flatten() {
        let agents: Vec<&Value> = ws["agents"].as_array().into_iter().flatten().filter(|a| a["tokens"].as_u64().unwrap_or(0) > 0).collect();
        if agents.is_empty() {
            continue;
        }
        any = true;
        println!("{}  {} tok  ~${:.2}", ws["name"].as_str().unwrap_or("?"), tok(ws["tokens"].as_u64().unwrap_or(0)), ws["cost"].as_f64().unwrap_or(0.0));
        for a in agents {
            let name = a["chatName"].as_str().map(|c| format!(" \"{c}\"")).unwrap_or_default();
            println!("  {}{}  {} tok  ~${:.2}", a["agent"].as_str().unwrap_or("?"), name, tok(a["tokens"].as_u64().unwrap_or(0)), a["cost"].as_f64().unwrap_or(0.0));
            for (model, t) in a["byModel"].as_object().into_iter().flatten() {
                let n = |k: &str| tok(t[k].as_u64().unwrap_or(0));
                println!("    {model}: in {}  out {}  cache write {}+{}(1h)  cache read {}", n("input"), n("output"), n("cacheWrite"), n("cacheWrite1h"), n("cacheRead"));
            }
            for m in a["unpriced"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                println!("    (no price for {m}: add it in usage.prices in muxbird.json)");
            }
        }
    }
    if any {
        println!("cost = estimate at API list prices (usage.prices in muxbird.json); subscriptions are billed differently");
    } else {
        println!("no usage yet (Claude Code and Codex sessions report it; start one in a Muxbird terminal)");
    }
}

/// `mb list-themes`: what terminal.theme can use, and the exact lines to put into muxbird.json.
fn print_themes(d: &Value) {
    match d["ghostty"]["config"].as_str() {
        Some(p) => println!("Ghostty config: {p}"),
        None => println!("Ghostty config: not found"),
    }
    match d["windowsTerminal"]["settings"].as_str() {
        Some(p) => println!("Windows Terminal settings: {p}"),
        None => println!("Windows Terminal settings: not found"),
    }
    let schemes: Vec<&str> = d["windowsTerminal"]["schemes"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    println!("Windows Terminal schemes: {}", if schemes.is_empty() { "(none in settings.json)".to_string() } else { schemes.join(", ") });
    let lines: Vec<&str> = d["lines"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect()).unwrap_or_default();
    if !lines.is_empty() {
        println!("\nPut one of these into \"terminal\" in muxbird.json (mb config-path shows where it is):");
        for l in lines {
            println!("    {l}");
        }
    }
}

/// Every command `spec()` knows, for `mb completion powershell` (a test checks each one has a spec).
const COMMANDS: &[&str] = &[
    "list", "current-workspace", "new", "select-workspace", "close-workspace", "rename", "split", "new-tab", "close-tab",
    "rename-tab", "focus", "identify", "send", "send-key", "notify", "list-notifications", "clear-notifications",
    "set-status", "clear-status", "list-status", "set-progress", "clear-progress", "log", "clear-log", "list-log",
    "sidebar-state", "restore-session", "reload-config", "config-path", "set-color", "move-workspace", "zoom-pane",
    "equalize", "font-size", "palette", "list-themes", "ping", "usage", "spawn", "review", "queue", "layout", "dispatch",
    "snapshot",
];

/// Fixed positional values the completer offers for a command.
fn choices(cmd: &str) -> &'static [&'static str] {
    match cmd {
        "split" => &["right", "down", "left", "up"],
        "snapshot" => &["save", "list", "open", "delete"],
        "move-workspace" => &["up", "down", "top", "bottom"],
        "font-size" => &["+1", "-1", "reset"],
        "set-color" => &[
            "red", "crimson", "orange", "amber", "olive", "green", "teal", "aqua", "blue", "navy", "indigo", "purple",
            "magenta", "rose", "brown", "charcoal", "none",
        ],
        "send-key" => &[
            "enter", "tab", "escape", "backspace", "delete", "up", "down", "left", "right", "home", "end", "pageup",
            "pagedown", "ctrl-c", "ctrl-d",
        ],
        _ => &[],
    }
}

/// A PowerShell argument completer for mb (subcommands, their flags and fixed values).
fn completion_powershell() -> String {
    let quote = |w: &str| format!("'{}'", w.replace('\'', "''"));
    let list = |words: Vec<String>| words.iter().map(|w| quote(w)).collect::<Vec<_>>().join(", ");
    let mut table = String::new();
    for cmd in COMMANDS {
        let (valued, boolean, _, _) = spec(cmd).expect("every listed command has a spec");
        let words = choices(cmd).iter().map(|s| s.to_string()).chain(valued.iter().chain(boolean).map(|f| format!("--{f}")));
        table += &format!("    {} = @({})\n", quote(cmd), list(words.collect()));
    }
    let browser_flags = BROWSER_VALUED.iter().chain(BROWSER_BOOL).map(|f| format!("--{f}")).collect();
    table += &format!("    'browser' = @({})\n", list(browser_flags));
    table += "    'completion' = @('powershell')\n";
    table += "    'install-claude-hooks' = @()\n";
    table += &format!("    'install-hooks' = @({}, '--all')\n", list(HOOK_AGENTS.iter().map(|s| s.to_string()).collect()));
    table += &format!("    'uninstall-hooks' = @({}, '--all')\n", list(HOOK_AGENTS.iter().map(|s| s.to_string()).collect()));
    table += "    'hooks-status' = @('--json')\n";
    table += "    'diagnostics' = @()\n";
    table += "    'help' = @()\n";
    let subs = list(BROWSER_SUBS.iter().map(|s| s.to_string()).collect());
    format!(
        r#"# Muxbird CLI completion. Add to your PowerShell profile:
#   mb completion powershell | Out-String | Invoke-Expression
Register-ArgumentCompleter -Native -CommandName mb, mb.exe -ScriptBlock {{
  param($wordToComplete, $commandAst, $cursorPosition)
  $commands = @{{
{table}  }}
  $browserSubs = @({subs})
  $words = @($commandAst.CommandElements | Select-Object -Skip 1 | ForEach-Object {{ $_.ToString() }})
  if ($wordToComplete) {{ $words = @($words | Select-Object -First ($words.Count - 1)) }}
  if ($words.Count -eq 0) {{ $candidates = $commands.Keys }}
  elseif ($words[0] -eq 'browser' -and @($words | Where-Object {{ $_ -notlike '-*' }}).Count -eq 1) {{ $candidates = $browserSubs + $commands['browser'] }}
  else {{ $candidates = $commands[$words[0]] }}
  $candidates | Where-Object {{ $_ -like "$wordToComplete*" }} | Sort-Object | ForEach-Object {{
    [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_)
  }}
}}
"#
    )
}

/// The terminal mb runs in: MUXBIRD_SURFACE_ID, or the older MUXBIRD_PANE_ID.
fn caller_surface() -> Option<String> {
    ["MUXBIRD_SURFACE_ID", "MUXBIRD_PANE_ID", "CMUX_SURFACE_ID"].iter().find_map(|k| std::env::var(k).ok().filter(|s| !s.is_empty()))
}

/// One request/response over the pipe. Returns `data` on ok.
/// Everything needed to report a problem. Works without the app (it reads files and the registry itself).
/// Everything needed to report a problem, with the user's folder and name replaced by `<user>`.
/// `lines` = how many log lines (50 for `mb diagnostics`, 30 for a GitHub report).
fn diagnostics(lines_wanted: usize) -> String {
    let reg = |key: &str, value: &str| -> String {
        let out = std::process::Command::new("reg").args(["query", key, "/v", value]).creation_flags(NO_WINDOW).output();
        out.ok()
            .and_then(|o| String::from_utf8_lossy(&o.stdout).lines().find(|l| l.contains("REG_")).map(|l| l.split_whitespace().skip(2).collect::<Vec<_>>().join(" ")))
            .unwrap_or_else(|| "?".into())
    };
    let nt = r"HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    const WV2: &str = r"Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
    let webview2 = [format!(r"HKLM\SOFTWARE\WOW6432Node\{WV2}"), format!(r"HKCU\Software\{WV2}")]
        .iter()
        .map(|k| reg(k, "pv"))
        .find(|v| v != "?")
        .unwrap_or_else(|| "?".into());
    let env = |k: &str| std::env::var(k).unwrap_or_default();
    let log = paths::local_dir().unwrap_or_default().join(r"logs\muxbird.log");
    let running = request(&json!({ "cmd": "ping", "args": {}, "caller_pane": null })).is_ok();
    let mut s = format!(
        "Muxbird {}\nOS: {} (build {}.{})\nWebView2: {webview2}\nmb.exe: {}\napp running: {running}\nconfig: {}\nlog: {}\n",
        env!("CARGO_PKG_VERSION"),
        // ProductName still says "Windows 10" on Windows 11; the build number tells them apart
        match reg(nt, "CurrentBuild").parse::<u32>() {
            Ok(b) if b >= 22000 => reg(nt, "ProductName").replace("Windows 10", "Windows 11"),
            _ => reg(nt, "ProductName"),
        },
        reg(nt, "CurrentBuild"),
        u32::from_str_radix(reg(nt, "UBR").trim_start_matches("0x"), 16).map(|n| n.to_string()).unwrap_or_else(|_| "?".into()),
        std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default(),
        paths::config_dir().unwrap_or_default().join("muxbird.json").display(),
        log.display(),
    );
    match std::fs::read_to_string(&log) {
        Ok(text) => {
            let lines: Vec<&str> = text.lines().collect();
            s += &format!("--- last {} log lines ---\n", lines.len().min(lines_wanted));
            for l in &lines[lines.len().saturating_sub(lines_wanted)..] {
                s += l;
                s.push('\n');
            }
        }
        Err(_) => s += "--- no log file yet (no errors or warnings so far) ---\n",
    }
    redact(&s, &env("USERPROFILE"), &env("USERNAME"))
}

/// Replaces the user's folder (any case, either slash) and their user name with `<user>`, so a report can be
/// shared. The folder goes first, so `C:\Users\Zoë\x` becomes `<user>\x`.
fn redact(text: &str, home: &str, user: &str) -> String {
    let mut out = text.to_string();
    for pattern in [home.to_string(), home.replace('\\', "/")] {
        if pattern.len() < 4 {
            continue;
        }
        out = replace_ci(&out, &pattern, "<user>");
    }
    if user.chars().count() >= 3 {
        out = replace_ci(&out, user, "<user>");
    }
    out
}

/// Case-insensitive replace (char-boundary safe: compares lowercase char by char).
fn replace_ci(text: &str, pat: &str, with: &str) -> String {
    let lower_pat: Vec<char> = pat.chars().flat_map(char::to_lowercase).collect();
    let chars: Vec<char> = text.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0;
    while i < chars.len() {
        let mut j = 0;
        let mut k = i;
        while j < lower_pat.len() && k < chars.len() {
            let lc: Vec<char> = chars[k].to_lowercase().collect();
            if lower_pat[j..].starts_with(&lc) {
                j += lc.len();
                k += 1;
            } else {
                break;
            }
        }
        if j == lower_pat.len() && !lower_pat.is_empty() {
            out.push_str(with);
            i = k;
        } else {
            out.push(chars[i]);
            i += 1;
        }
    }
    out
}

fn call(cmd: &str, args: Value) -> Result<Value, Failure> {
    let req = json!({ "cmd": cmd, "args": args, "caller_pane": caller_surface() });
    let resp = request(&req)?;
    if resp["ok"] == true {
        Ok(resp.get("data").cloned().unwrap_or(Value::Null))
    } else {
        Err(Failure::App(resp["error"].as_str().unwrap_or("unknown error").to_string()))
    }
}

fn request(req: &Value) -> Result<Value, Failure> {
    let mut pipe = open_pipe()?;
    let line = serde_json::to_string(req).map_err(|e| Failure::App(e.to_string()))? + "\n";
    pipe.write_all(line.as_bytes()).map_err(|e| Failure::App(format!("write failed: {e}")))?;
    let mut resp = String::new();
    BufReader::new(pipe).read_line(&mut resp).map_err(|e| Failure::App(format!("read failed: {e}")))?;
    serde_json::from_str(&resp).map_err(|_| Failure::App("bad response from Muxbird".into()))
}

/// Access denied (5) means Muxbird IS running, as another Windows user: "not running" would send people the wrong way.
fn open_failure(code: Option<i32>) -> Failure {
    match code {
        Some(5) => Failure::App("Muxbird is running as a different Windows user; run mb as the same user that started Muxbird".into()),
        _ => Failure::NotRunning,
    }
}

fn open_pipe() -> Result<std::fs::File, Failure> {
    // ERROR_PIPE_BUSY (231): all instances are taken for a moment, so retry briefly.
    for _ in 0..40 {
        match std::fs::OpenOptions::new().read(true).write(true).open(PIPE) {
            Ok(f) => return Ok(f),
            Err(e) if e.raw_os_error() == Some(231) => std::thread::sleep(Duration::from_millis(50)),
            Err(e) => return Err(open_failure(e.raw_os_error())),
        }
    }
    Err(Failure::App("Muxbird is busy".into()))
}

/// `\r \n \t \e \\` → the real characters; other backslashes stay as they are.
fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            out.push(c);
            continue;
        }
        match chars.next() {
            Some('r') => out.push('\r'),
            Some('n') => out.push('\n'),
            Some('t') => out.push('\t'),
            Some('e') => out.push('\x1b'),
            Some('\\') => out.push('\\'),
            Some(o) => {
                out.push('\\');
                out.push(o);
            }
            None => out.push('\\'),
        }
    }
    out
}

/// JSON with non-ASCII escaped as \uXXXX, so Windows PowerShell 5.1 pipes can't garble it.
fn ascii_json(v: &Value) -> String {
    let mut out = String::new();
    for c in serde_json::to_string(v).unwrap_or_default().chars() {
        if c.is_ascii() {
            out.push(c);
        } else {
            let mut buf = [0u16; 2];
            for unit in c.encode_utf16(&mut buf) {
                out.push_str(&format!("\\u{unit:04x}"));
            }
        }
    }
    out
}

fn short_home(path: &str) -> String {
    let Ok(home) = std::env::var("USERPROFILE") else { return path.to_string() };
    // ASCII-only lowercasing keeps byte offsets equal, so the slice below stays on a char boundary
    let (p, h) = (path.to_ascii_lowercase(), home.trim_end_matches('\\').to_ascii_lowercase());
    if p == h {
        "~".into()
    } else if p.starts_with(&(h.clone() + "\\")) {
        format!("~{}", &path[h.len()..])
    } else {
        path.to_string()
    }
}

fn print_tree(data: &Value) {
    let empty = vec![];
    let star = |v: &Value| if v["active"] == true { "*" } else { " " };
    let id8 = |v: &Value| v["id"].as_str().map(|s| s.get(..8).unwrap_or(s).to_string()).unwrap_or_default();
    let unread = |v: &Value| v["unread"].as_u64().filter(|n| *n > 0).map(|n| format!("  ●{n}")).unwrap_or_default();
    for ws in data["workspaces"].as_array().unwrap_or(&empty) {
        let mut line = format!("{} {} {}", ws["index"], star(ws), ws["name"].as_str().unwrap_or(""));
        if let Some(c) = ws["cwd"].as_str().filter(|c| !c.is_empty()) {
            line += &format!("  {}", short_home(c));
        }
        if let Some(b) = ws["branch"].as_str() {
            line += &format!("  ⎇ {b}");
        }
        let ports: Vec<String> = ws["ports"].as_array().unwrap_or(&empty).iter().map(|p| format!(":{p}")).collect();
        if !ports.is_empty() {
            line += &format!("  {}", ports.join(" "));
        }
        println!("{line}{}", unread(ws));
        for p in ws["panes"].as_array().unwrap_or(&empty) {
            println!("{}{}", format!("  - pane {} {}", id8(p), star(p)).trim_end(), unread(p));
            for s in p["surfaces"].as_array().unwrap_or(&empty) {
                let label = [&s["name"], &s["title"]].iter().find_map(|v| v.as_str().filter(|t| !t.is_empty())).unwrap_or("");
                let tab = format!("      · {} {} {}  {}", id8(s), star(s), label, short_home(s["cwd"].as_str().unwrap_or("")));
                println!("{}{}", tab.trim_end(), unread(s));
            }
        }
    }
}

// --- agent hooks (Claude Code, Gemini CLI, Codex, Aider, Antigravity CLI, Hermes; see BUILD_LOG 12.1, 20.7) --------------------

/// The agents Muxbird can integrate with, and the file each integration changes.
const HOOK_AGENTS: [&str; 6] = ["claude", "gemini", "codex", "aider", "agy", "hermes"];
/// Ends every line Muxbird adds to a TOML/YAML file, so uninstall removes exactly those lines.
const MARK: &str = "# added by Muxbird";

fn agent_title(agent: &str) -> &'static str {
    match agent {
        "claude" => "Claude",
        "gemini" => "Gemini",
        "codex" => "Codex",
        "aider" => "Aider",
        "agy" => "Antigravity",
        "hermes" => "Hermes",
        _ => "Agent",
    }
}

/// Called by an agent's hook (`mb agent-hook <agent> <event>`; Claude's older hooks call `mb claude-hook <event>`).
/// Prints nothing and never fails: outside Muxbird, or when the app isn't running, it's a silent no-op.
/// Everything (stdin included) is capped at 2s.
fn agent_hook(agent: &str, event: &str) {
    // Antigravity reads a JSON answer from every hook, inside Muxbird or not (antigravity.google/docs/hooks)
    if let Some(answer) = hook_answer(agent, event) {
        println!("{answer}");
    }
    let Some(surface) = caller_surface() else { return };
    if !HOOK_AGENTS.contains(&agent) {
        return;
    }
    let (agent, event) = (agent.to_string(), event.to_string());
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        let mut input = String::new();
        // Claude/Gemini pipe a JSON object; Aider's notifications-command gets no stdin (it would be the terminal)
        if agent != "aider" {
            let _ = std::io::stdin().take(1 << 20).read_to_string(&mut input);
        }
        let hook: Value = serde_json::from_str(&input).unwrap_or(Value::Null);
        let title = agent_title(&agent);
        let action = match event.as_str() {
            "notification" | "waiting" => {
                let body = hook["message"].as_str().filter(|m| !m.is_empty()).map(str::to_string);
                Some(("notify", json!({ "title": title, "body": body.unwrap_or(format!("{title} needs your input")) })))
            }
            "stop" => Some(("notify", json!({ "title": title, "body": format!("{title} finished") }))),
            "prompt" => Some(("mark-prompted", json!({}))), // for Ctrl+Alt+Shift+B
            "session-start" | "session-end" | "working" => None,
            _ => return,
        };
        // the agent's state for the sidebar/navigator, and its session id (resume after a restart);
        // session-end = the user quit the agent normally, so it must not be resumed
        let session = if hook["session_id"].is_null() { &hook["conversationId"] } else { &hook["session_id"] };
        let who = json!({ "kind": agent, "sessionId": session, "cwd": hook["cwd"] }); // where the hook really belongs (see hookSurface)
        let args = json!({ "kind": agent, "event": event, "sessionId": session, "cwd": hook["cwd"], "hook": who });
        if !idle_reminder(&agent, &event, &hook) {
            let _ = request(&json!({ "cmd": "agent-event", "args": args, "caller_pane": surface }));
        }
        if let Some((cmd, mut args)) = action {
            args["hook"] = who;
            let _ = request(&json!({ "cmd": cmd, "args": args, "caller_pane": surface }));
        }
        let _ = tx.send(());
    });
    let _ = rx.recv_timeout(Duration::from_secs(2));
}

/// Claude also sends a Notification after a while of idling ("Claude is waiting for your input"): it still notifies,
/// but the agent stays "done" instead of "waiting for an answer".
fn idle_reminder(agent: &str, event: &str, hook: &Value) -> bool {
    agent == "claude" && event == "notification" && hook["message"].as_str().is_some_and(|m| m.ends_with("is waiting for your input"))
}

/// What a hook must print. Only Antigravity needs output: its Stop hook must answer with a `decision` ("continue"
/// would keep the agent running, anything else lets it stop); the others accept an empty object.
fn hook_answer(agent: &str, event: &str) -> Option<&'static str> {
    (agent == "agy").then(|| if event == "stop" { r#"{"decision":"stop"}"# } else { "{}" })
}

fn home() -> Result<PathBuf, String> {
    std::env::var("USERPROFILE").map(PathBuf::from).map_err(|_| "USERPROFILE is not set".to_string())
}

/// The file an agent's integration lives in.
fn hook_file(agent: &str) -> Result<PathBuf, String> {
    let home = home()?;
    Ok(match agent {
        "claude" => home.join(r".claude\settings.json"),
        "gemini" => home.join(r".gemini\settings.json"),
        "codex" => std::env::var_os("CODEX_HOME").map(PathBuf::from).unwrap_or_else(|| home.join(".codex")).join("config.toml"),
        "aider" => home.join(".aider.conf.yml"),
        "agy" => home.join(r".gemini\config\hooks.json"),
        "hermes" => std::env::var_os("HERMES_HOME").map(PathBuf::from).or_else(|| std::env::var_os("LOCALAPPDATA").map(|p| PathBuf::from(p).join("hermes"))).unwrap_or_else(|| home.join(".hermes")).join("config.yaml"),
        _ => return Err(format!("unknown agent '{agent}' (one of: {})", HOOK_AGENTS.join(", "))),
    })
}

/// `mb install-hooks <agent>|--all` / `mb uninstall-hooks <agent>|--all`: backup first, then only our entries change.
fn hooks_cmd(install: bool, targets: &[String]) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| format!("can't find mb.exe: {e}"))?;
    let agents: Vec<&str> = match targets.first().map(String::as_str) {
        Some("--all") => HOOK_AGENTS.to_vec(),
        Some(a) if HOOK_AGENTS.contains(&a) => vec![a],
        Some(a) => return Err(format!("unknown agent '{a}' (one of: {}, or --all)", HOOK_AGENTS.join(", "))),
        None => return Err(format!("which agent? one of: {}, or --all", HOOK_AGENTS.join(", "))),
    };
    let mut failed = Vec::new();
    for agent in agents {
        match change_hooks(agent, install, &exe) {
            Ok(msg) => println!("{agent}: {msg}"),
            Err(e) => {
                println!("{agent}: {e}");
                failed.push(agent);
            }
        }
    }
    if failed.is_empty() { Ok(()) } else { Err(format!("not changed: {}", failed.join(", "))) }
}

fn change_hooks(agent: &str, install: bool, exe: &Path) -> Result<String, String> {
    let path = hook_file(agent)?;
    let exists = path.is_file();
    if !install && !exists {
        return Ok(format!("{} doesn't exist; nothing to remove", path.display()));
    }
    let text = if exists { std::fs::read_to_string(&path).map_err(|e| format!("can't read {}: {e}", path.display()))? } else { String::new() };
    let mut new = hooks_text(agent, &text, install, exe).map_err(|e| format!("{e}; {} was not changed", path.display()))?;
    if !install && exists {
        if let Some(original) = exact_restore(agent, &path, &new, exe) {
            new = original; // byte-identical to the file as it was before install-hooks
        }
    }
    if new == text {
        return Ok(format!("{} already {}", path.display(), if install { "set up" } else { "clean" }));
    }
    if exists {
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let backup = path.with_file_name(format!("{name}.Muxbird-backup-{}", local_timestamp()));
        std::fs::copy(&path, &backup).map_err(|e| format!("backup failed: {e}"))?;
        println!("backup: {}", backup.display());
    } else if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, new).map_err(|e| format!("can't write {}: {e}", path.display()))?;
    Ok(format!("{} {} (restart {} to pick it up)", if install { "set up in" } else { "removed from" }, path.display(), agent_title(agent)))
}

/// Uninstall: when the newest backup made by install-hooks is a file without our entries and what is left after
/// removing ours (`removed`) is exactly that backup's content, the backup text is the file as it was: use it, so the
/// user's own formatting (indent, key order, trailing newline) comes back byte for byte instead of re-serialised.
fn exact_restore(agent: &str, path: &Path, removed: &str, exe: &Path) -> Option<String> {
    let dir = path.parent()?;
    let prefix = format!("{}.Muxbird-backup-", path.file_name()?.to_string_lossy());
    let newest = std::fs::read_dir(dir).ok()?.filter_map(Result::ok).map(|e| e.file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with(&prefix)).max()?;
    let backup = std::fs::read_to_string(dir.join(newest)).ok()?;
    if has_ours(agent, &backup) {
        return None;
    }
    // install + remove on the backup must give what we have now (install may also have dropped an empty `hooks: {}`)
    (hooks_text(agent, &hooks_text(agent, &backup, true, exe).ok()?, false, exe).ok()? == removed).then_some(backup)
}

/// The new text of an agent's file (pure, so it's unit-tested).
fn hooks_text(agent: &str, text: &str, install: bool, exe: &Path) -> Result<String, String> {
    match agent {
        "claude" | "gemini" => {
            let src = if text.trim().is_empty() { "{}" } else { text };
            let mut v: Value = serde_json::from_str(src).map_err(|e| format!("not valid JSON ({e})"))?;
            json_hooks(&mut v, agent, exe, install)?;
            Ok(serde_json::to_string_pretty(&v).map_err(|e| e.to_string())? + "\n")
        }
        "codex" => if install { codex_install(text) } else { Ok(without_ours(text)) },
        "aider" => if install { aider_install(text, exe) } else { Ok(without_ours(text)) },
        "agy" => agy_hooks(text, exe, install),
        "hermes" => if install { hermes_install(text, exe) } else { Ok(without_ours(text)) },
        _ => Err(format!("unknown agent '{agent}'")),
    }
}

/// `mb hooks-status [--json]`: for each agent, its file, whether our integration is in it, and whether the agent is on PATH.
fn hooks_status(json_out: bool) {
    let rows: Vec<Value> = HOOK_AGENTS
        .iter()
        .map(|agent| {
            let path = hook_file(agent).ok();
            let text = path.as_ref().and_then(|p| std::fs::read_to_string(p).ok()).unwrap_or_default();
            let installed = has_ours(agent, &text);
            let found = std::process::Command::new("where").arg(agent_exe(agent)).creation_flags(NO_WINDOW).output().is_ok_and(|o| o.status.success());
            json!({ "agent": agent, "name": agent_title(agent), "file": path.map(|p| p.display().to_string()), "installed": installed, "found": found })
        })
        .collect();
    if json_out {
        println!("{}", Value::Array(rows));
    } else {
        for r in rows {
            let flag = |b: bool, yes: &str, no: &str| if b { yes.to_string() } else { no.to_string() };
            println!("{:<8} {:<14} {:<12} {}", r["agent"].as_str().unwrap_or(""), flag(r["found"].as_bool() == Some(true), "installed", "not on PATH"),
                flag(r["installed"].as_bool() == Some(true), "hooked up", "not hooked"), r["file"].as_str().unwrap_or(""));
        }
    }
}

/// Is our integration in this agent's file? (JSON: any hook entry of ours; TOML/YAML: a line with MARK.)
fn has_ours(agent: &str, text: &str) -> bool {
    match agent {
        "claude" | "gemini" => serde_json::from_str::<Value>(text).is_ok_and(|v| {
            v["hooks"].as_object().is_some_and(|events| {
                events.values().filter_map(Value::as_array).flatten().filter_map(|g| g["hooks"].as_array()).flatten().any(is_ours)
            })
        }),
        "agy" => serde_json::from_str::<Value>(text).is_ok_and(|v| agy_entry_is_ours(&v["muxbird"])),
        _ => text.lines().any(|l| l.trim_end().ends_with(MARK)),
    }
}

fn agent_exe(agent: &str) -> &str {
    agent // the command names are the agent names
}

/// Claude Code: exec form (command = exe, args = [...]), so it works whether Claude uses Git Bash or PowerShell.
const CLAUDE_EVENTS: [(&str, &str); 5] = [
    ("Notification", "notification"),
    ("Stop", "stop"),
    ("UserPromptSubmit", "prompt"),
    ("SessionStart", "session-start"),
    ("SessionEnd", "session-end"),
];
/// Gemini CLI: its documented hook format is a command string (geminicli.com/docs/hooks).
const GEMINI_EVENTS: [(&str, &str); 5] = [
    ("Notification", "notification"),
    ("AfterAgent", "stop"),
    ("BeforeAgent", "prompt"),
    ("SessionStart", "session-start"),
    ("SessionEnd", "session-end"),
];

/// Is this hook entry one of ours (any older mb.exe path, or svs_cmux's svs.exe)?
fn is_ours(hook: &Value) -> bool {
    let cmd = hook["command"].as_str().unwrap_or("").to_lowercase();
    let args = hook["args"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" ")).unwrap_or_default();
    let all = format!("{cmd} {args}");
    (cmd.contains("\\mb.exe") || cmd.contains("\\svs.exe")) && (all.contains("claude-hook") || all.contains("agent-hook"))
}

/// Claude Code's hooks (kept for the existing tests and `install-claude-hooks`).
#[cfg(test)]
fn merge_hooks(settings: &mut Value, exe: &Path) -> Result<(), String> {
    json_hooks(settings, "claude", exe, true)
}

/// Adds (install) or removes our hook entries in a Claude/Gemini settings object; other keys and hooks are kept.
fn json_hooks(settings: &mut Value, agent: &str, exe: &Path, install: bool) -> Result<(), String> {
    let root = settings.as_object_mut().ok_or("settings.json is not a JSON object")?;
    if !install && !root.contains_key("hooks") {
        return Ok(());
    }
    let hooks = root.entry("hooks").or_insert_with(|| Value::Object(Map::new()));
    let hooks = hooks.as_object_mut().ok_or("\"hooks\" in settings.json is not an object")?;
    let events: &[(&str, &str)] = if agent == "gemini" { &GEMINI_EVENTS } else { &CLAUDE_EVENTS };
    for (event, arg) in events {
        if !install && !hooks.contains_key(*event) {
            continue;
        }
        let list = hooks.entry(*event).or_insert_with(|| Value::Array(vec![]));
        let list = list.as_array_mut().ok_or(format!("\"hooks.{event}\" is not an array"))?;
        // drop our old entries; drop a group only if removing ours left it empty
        list.retain_mut(|group| {
            let Some(inner) = group.get_mut("hooks").and_then(Value::as_array_mut) else { return true };
            let before = inner.len();
            inner.retain(|h| !is_ours(h));
            !(inner.is_empty() && before > 0)
        });
        if install {
            list.push(if agent == "gemini" {
                json!({ "hooks": [{ "name": "muxbird", "type": "command", "command": format!("\"{}\" agent-hook gemini {arg}", exe.display()) }] })
            } else {
                json!({ "matcher": "", "hooks": [{ "type": "command", "command": exe.to_string_lossy(), "args": ["claude-hook", arg] }] })
            });
        }
    }
    if !install {
        hooks.retain(|_, v| v.as_array().is_none_or(|a| !a.is_empty()));
        if hooks.is_empty() {
            root.remove("hooks"); // install created it: uninstall gives back the file as it was
        }
    }
    Ok(())
}

/// The text without the lines Muxbird added (each ends with MARK).
fn without_ours(text: &str) -> String {
    let kept: Vec<&str> = text.lines().filter(|l| !l.trim_end().ends_with(MARK)).collect();
    if kept.is_empty() { String::new() } else { kept.join("\n") + "\n" }
}

/// Codex (~/.codex/config.toml): `[tui]` notifications as OSC 9, which Muxbird reads like any terminal notification.
/// Keys the user already set stay theirs.
fn codex_install(text: &str) -> Result<String, String> {
    let base = without_ours(text);
    let lines: Vec<&str> = base.lines().collect();
    let is_header = |l: &str, name: &str| {
        let t = l.trim();
        t.starts_with(&format!("[{name}]")) && t[name.len() + 2..].trim_start().chars().next().is_none_or(|c| c == '#')
    };
    let header = lines.iter().position(|l| is_header(l, "tui"));
    if lines.iter().any(|l| l.trim_start().starts_with("tui") && l.contains('=') && !l.trim_start().starts_with("tui_")) && header.is_none() {
        // `tui = {…}` or `tui.x = …` at the top level: a [tui] table would clash with it
        return Err("its tui settings aren't in a [tui] table; add notifications = [\"agent-turn-complete\", \"approval-requested\"], notification_method = \"osc9\", notification_condition = \"always\" under [tui] by hand".into());
    }
    let section_end = header.map(|h| lines[h + 1..].iter().position(|l| l.trim_start().starts_with('[')).map_or(lines.len(), |i| h + 1 + i));
    let user_has = |key: &str| {
        header.is_some_and(|h| {
            lines[h + 1..section_end.unwrap_or(lines.len())].iter().any(|l| {
                let t = l.trim_start();
                t.strip_prefix(key).is_some_and(|rest| rest.trim_start().starts_with('='))
            })
        })
    };
    let wanted = [
        ("notifications", r#"["agent-turn-complete", "approval-requested"]"#),
        ("notification_method", r#""osc9""#),
        ("notification_condition", r#""always""#),
    ];
    let add: Vec<String> = wanted.iter().filter(|(k, _)| !user_has(k)).map(|(k, v)| format!("{k} = {v}  {MARK}")).collect();
    if add.is_empty() {
        return Ok(base);
    }
    let mut out: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    match header {
        Some(h) => {
            for (i, l) in add.into_iter().enumerate() {
                out.insert(h + 1 + i, l);
            }
        }
        None => {
            if out.last().is_some_and(|l| !l.trim().is_empty()) {
                out.push(String::new());
            }
            out.push(format!("[tui]  {MARK}"));
            out.extend(add);
        }
    }
    Ok(out.join("\n") + "\n")
}

/// Aider (~/.aider.conf.yml): `notifications` + `notifications-command` (aider.chat/docs/usage/notifications.html).
fn aider_install(text: &str, exe: &Path) -> Result<String, String> {
    let base = without_ours(text);
    let user_has = |key: &str| base.lines().any(|l| l.strip_prefix(key).is_some_and(|r| r.trim_start().starts_with(':')));
    if user_has("notifications-command") {
        return Err("you already set notifications-command there; left as it is".into());
    }
    let cmd = format!("\"{}\" agent-hook aider waiting", exe.display()).replace('\'', "''");
    let mut out = base.clone();
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    if !user_has("notifications") {
        out += &format!("notifications: true  {MARK}\n");
    }
    out += &format!("notifications-command: '{cmd}'  {MARK}\n");
    Ok(out)
}

/// Antigravity CLI (~/.gemini/config/hooks.json, antigravity.google/docs/hooks): one named entry, "muxbird".
/// PreInvocation (before every model call) = working, Stop = finished. It documents no "waiting for approval" event.
fn agy_hooks(text: &str, exe: &Path, install: bool) -> Result<String, String> {
    let src = if text.trim().is_empty() { "{}" } else { text };
    let mut v: Value = serde_json::from_str(src).map_err(|e| format!("not valid JSON ({e})"))?;
    let root = v.as_object_mut().ok_or("hooks.json is not a JSON object")?;
    if let Some(entry) = root.get("muxbird") {
        if !agy_entry_is_ours(entry) {
            return Err("it already has a hook named \"muxbird\" that isn't Muxbird's".into());
        }
        root.remove("muxbird");
    }
    if install {
        let run = |arg: &str| json!([{ "type": "command", "command": format!("\"{}\" agent-hook agy {arg}", exe.display()), "timeout": 5 }]);
        root.insert("muxbird".into(), json!({ "PreInvocation": run("working"), "Stop": run("stop") }));
    }
    Ok(serde_json::to_string_pretty(&v).map_err(|e| e.to_string())? + "\n")
}

fn agy_entry_is_ours(entry: &Value) -> bool {
    entry.as_object().is_some_and(|events| events.values().filter_map(Value::as_array).flatten().any(is_ours))
}

/// Hermes Agent (config.yaml `hooks:`, hermes-agent.nousresearch.com/docs/user-guide/features/hooks). Hermes splits
/// the command like a POSIX shell, so the path is written with forward slashes. Hermes asks once before it runs each.
fn hermes_install(text: &str, exe: &Path) -> Result<String, String> {
    const EVENTS: [(&str, &str); 4] =
        [("pre_llm_call", "prompt"), ("post_llm_call", "stop"), ("pre_approval_request", "waiting"), ("on_session_finalize", "session-end")];
    let base = without_ours(text);
    let mut lines: Vec<&str> = base.lines().collect();
    if let Some(i) = lines.iter().position(|l| l.starts_with("hooks:")) {
        if lines[i]["hooks:".len()..].split('#').next().unwrap_or("").trim() != "{}" {
            return Err("you already have a hooks: section there; add Muxbird's commands to it by hand (see the Agents page)".into());
        }
        lines.remove(i); // an empty `hooks: {}`: replaced by ours
    }
    let exe = exe.to_string_lossy().replace('\\', "/").replace('\'', "''");
    let mut out: Vec<String> = lines.iter().map(|l| l.to_string()).collect();
    out.push(format!("hooks:  {MARK}"));
    for (event, arg) in EVENTS {
        out.push(format!("  {event}:  {MARK}"));
        out.push(format!("    - command: '\"{exe}\" agent-hook hermes {arg}'  {MARK}"));
    }
    Ok(out.join("\n") + "\n")
}

#[repr(C)]
#[derive(Default)]
struct SystemTime {
    year: u16,
    month: u16,
    day_of_week: u16,
    day: u16,
    hour: u16,
    minute: u16,
    second: u16,
    millis: u16,
}

unsafe extern "system" {
    fn GetLocalTime(t: *mut SystemTime);
}

/// yyyyMMdd-HHmmss in local time.
fn local_timestamp() -> String {
    let mut t = SystemTime::default();
    unsafe { GetLocalTime(&mut t) };
    format!("{:04}{:02}{:02}-{:02}{:02}{:02}", t.year, t.month, t.day, t.hour, t.minute, t.second)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_pipe_that_refuses_access_is_not_reported_as_not_running() {
        assert!(matches!(open_failure(Some(5)), Failure::App(m) if m.contains("different Windows user")));
        assert!(matches!(open_failure(Some(2)), Failure::NotRunning));
        assert!(matches!(open_failure(None), Failure::NotRunning));
    }

    #[test]
    fn pipe_name_is_the_documented_one() {
        // a test build once shipped with "muxbird-test" (1.8.0)
        if option_env!("MUXBIRD_TEST_PIPE").is_none() { assert_eq!(PIPE, r"\\.\pipe\muxbird"); }
    }


    #[test]
    fn dispatch_and_snapshot_command_lines() {
        let v = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let (args, _) = build_args("dispatch", &v(&["Study", "--part", "Maths=claude:opus", "--part", "Sci=codex", "--no-code", "--chef", "claude:opus"])).ok().unwrap();
        assert_eq!(args["parts"], json!(["Maths=claude:opus", "Sci=codex"]));
        assert_eq!(args["code"], json!(false));
        assert_eq!(args["chef"], json!("claude:opus"));
        let (st, _) = build_args("dispatch", &v(&["status"])).ok().unwrap();
        assert_eq!(st["action"], json!("status"));
        // exactly one of --code / --no-code, 1 to 8 parts of the form title=agent
        assert!(build_args("dispatch", &v(&["g", "--part", "a=claude"])).is_err());
        assert!(build_args("dispatch", &v(&["g", "--part", "a=claude", "--code", "--no-code"])).is_err());
        assert!(build_args("dispatch", &v(&["g", "--code"])).is_err());
        assert!(build_args("dispatch", &v(&["g", "--code", "--part", "noequals"])).is_err());
        let nine: Vec<String> = ["g", "--code"].iter().map(|s| s.to_string()).chain((0..9).flat_map(|i| ["--part".to_string(), format!("p{i}=claude")])).collect();
        assert!(build_args("dispatch", &nine).is_err());
        assert!(build_args("snapshot", &v(&["list"])).is_ok());
        assert!(build_args("snapshot", &v(&["open"])).is_err());
        assert!(build_args("snapshot", &v(&["wipe", "x"])).is_err());
    }

    const EXE: &str = r"C:\apps\mb\mb.exe";

    fn ours(v: &Value, event: &str) -> usize {
        v["hooks"][event].as_array().unwrap().iter()
            .flat_map(|g| g["hooks"].as_array().unwrap().iter())
            .filter(|h| is_ours(h))
            .count()
    }

    #[test]
    fn usage_all_reaches_the_app() {
        let rest = vec!["--all".to_string()];
        let (args, _) = build_args("usage", &rest).unwrap_or_else(|_| panic!("usage --all does not parse"));
        assert_eq!(args.get("all"), Some(&json!(true)));
    }

    #[test]
    fn merge_into_empty_file() {
        let mut v = json!({});
        merge_hooks(&mut v, Path::new(EXE)).unwrap();
        assert_eq!(ours(&v, "Notification"), 1);
        assert_eq!(ours(&v, "Stop"), 1);
        assert_eq!(ours(&v, "SessionStart"), 1);
        assert_eq!(ours(&v, "SessionEnd"), 1);
        assert_eq!(v["hooks"]["SessionEnd"][0]["hooks"][0]["args"], json!(["claude-hook", "session-end"]));
        let h = &v["hooks"]["Stop"][0]["hooks"][0];
        assert_eq!(h["command"], EXE);
        assert_eq!(h["args"], json!(["claude-hook", "stop"]));
    }

    #[test]
    fn keeps_other_settings_and_hooks_in_order() {
        let mut v = json!({
            "theme": "dark",
            "hooks": {
                "Stop": [{ "matcher": "", "hooks": [{ "type": "command", "command": "say done" }] }],
                "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "guard.sh" }] }]
            },
            "model": "opus"
        });
        merge_hooks(&mut v, Path::new(EXE)).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["model"], "opus");
        assert_eq!(v["hooks"]["PreToolUse"][0]["hooks"][0]["command"], "guard.sh");
        assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["command"], "say done");
        assert_eq!(ours(&v, "Stop"), 1);
        let keys: Vec<_> = v.as_object().unwrap().keys().cloned().collect();
        assert_eq!(keys, ["theme", "hooks", "model"]); // preserve_order: user's key order is kept
    }

    #[test]
    fn rerun_replaces_instead_of_duplicating() {
        let mut v = json!({});
        merge_hooks(&mut v, Path::new(r"C:\old\mb.exe")).unwrap();
        // an old shell-form entry from a hand edit, sharing a group with someone else's hook
        v["hooks"]["Notification"].as_array_mut().unwrap().push(json!({ "matcher": "", "hooks": [
            { "type": "command", "command": "\"C:\\older\\mb.exe\" claude-hook notification" },
            { "type": "command", "command": "notify-send hi" }
        ]}));
        merge_hooks(&mut v, Path::new(EXE)).unwrap();
        merge_hooks(&mut v, Path::new(EXE)).unwrap();
        assert_eq!(ours(&v, "Notification"), 1);
        assert_eq!(ours(&v, "Stop"), 1);
        let all = v["hooks"]["Notification"].to_string();
        assert!(all.contains("notify-send hi")); // the other hook in the shared group survives
        assert!(!all.contains("older") && !all.contains(r"C:\\old\\"));
        assert_eq!(v["hooks"]["Stop"][0]["hooks"][0]["command"], EXE);
    }

    #[test]
    fn adds_prompt_hook_once() {
        let mut v = json!({ "hooks": { "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "mine.sh" }] }] } });
        merge_hooks(&mut v, Path::new(EXE)).unwrap();
        merge_hooks(&mut v, Path::new(EXE)).unwrap();
        assert_eq!(ours(&v, "UserPromptSubmit"), 1);
        assert_eq!(v["hooks"]["UserPromptSubmit"][0]["hooks"][0]["command"], "mine.sh");
        let h = v["hooks"]["UserPromptSubmit"].as_array().unwrap().last().unwrap()["hooks"][0].clone();
        assert_eq!(h["args"], json!(["claude-hook", "prompt"]));
    }

    #[test]
    fn parses_flags_aliases_and_double_dash() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let (pos, f) = parse(&a(&["hi", "--tab", "ab12", "--enter"]), &["surface", "tab"], &["enter"]).ok().unwrap();
        assert_eq!(pos, ["hi"]);
        assert_eq!(f["surface"], "ab12"); // --tab is --surface
        assert!(f.contains_key("enter"));
        let (pos, _) = parse(&a(&["--level", "error", "--", "--not-a-flag"]), &["level"], &[]).ok().unwrap();
        assert_eq!(pos, ["--not-a-flag"]);
        assert!(parse(&a(&["--bogus"]), &[], &[]).is_err());
        assert!(parse(&a(&["--title"]), &["title"], &[]).is_err()); // missing value
    }

    #[test]
    fn counts_arguments() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(matches!(command("set-status", &a(&["only-key"])), Err(Failure::Usage(_))));
        assert!(matches!(command("focus", &a(&["a", "b"])), Err(Failure::Usage(_))));
        assert!(matches!(command("split", &a(&["sideways"])), Err(Failure::Usage(_))));
        assert!(matches!(command("set-progress", &a(&["lots"])), Err(Failure::Usage(_))));
        assert!(matches!(command("nope", &a(&[])), Err(Failure::Usage(_))));
    }

    #[test]
    fn parses_browser_commands() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let v = parse_browser(&a(&["--surface", "ab12", "fill", "@e4", "hello world", "--snapshot-after"])).ok().unwrap();
        assert_eq!(v["sub"], "fill");
        assert_eq!(v["pos"], json!(["@e4", "hello world"]));
        assert_eq!(v["flags"]["surface"], "ab12");
        assert_eq!(v["flags"]["snapshot-after"], "");
        let v = parse_browser(&a(&["wait", "--text", "Done", "--timeout-ms", "500"])).ok().unwrap();
        assert_eq!(v["flags"]["text"], "Done");
        assert_eq!(v["flags"]["timeout-ms"], "500");
        let v = parse_browser(&a(&["tab", "switch", "2", "--tab", "cd34"])).ok().unwrap(); // --tab = --surface
        assert_eq!(v["pos"], json!(["switch", "2"]));
        assert_eq!(v["flags"]["surface"], "cd34");
        let v = parse_browser(&a(&["eval", "--", "-1 + 2"])).ok().unwrap();
        assert_eq!(v["pos"], json!(["-1 + 2"]));
        let v = parse_browser(&a(&["screenshot", "--out", "s.png"])).ok().unwrap();
        assert!(Path::new(v["flags"]["out"].as_str().unwrap()).is_absolute());
        assert!(matches!(parse_browser(&a(&[])), Err(Failure::Usage(_))));
        assert!(matches!(parse_browser(&a(&["fly"])), Err(Failure::Usage(_))));
        assert!(matches!(parse_browser(&a(&["click", "--bogus"])), Err(Failure::Usage(_))));
    }

    #[test]
    fn rejects_non_object() {
        assert!(merge_hooks(&mut json!([]), Path::new(EXE)).is_err());
        assert!(merge_hooks(&mut json!({ "hooks": [] }), Path::new(EXE)).is_err());
    }

    #[test]
    fn unescapes() {
        assert_eq!(unescape(r"echo hi\r"), "echo hi\r");
        assert_eq!(unescape(r"a\tb\nc\e[0m\\d\q"), "a\tb\nc\x1b[0m\\d\\q");
    }

    #[test]
    fn ascii_json_escapes_non_ascii() {
        assert_eq!(ascii_json(&json!({ "n": "é🚀" })), r#"{"n":"\u00e9\ud83d\ude80"}"#);
    }

    #[test]
    fn completion_covers_every_command() {
        for cmd in COMMANDS {
            assert!(spec(cmd).is_some(), "{cmd} has no spec");
        }
        let s = completion_powershell();
        assert!(s.contains("Register-ArgumentCompleter -Native -CommandName mb, mb.exe"));
        assert!(s.contains("'split' = @('right', 'down', 'left', 'up', '--pane', '--command')"));
        assert!(s.contains("'font-size' = @('+1', '-1', 'reset')"));
        assert!(s.contains("'snapshot'"));
        assert!(!s.contains("{{"));
    }

    #[test]
    fn gemini_hooks_install_and_uninstall() {
        let exe = Path::new(EXE);
        let mine = r#"{ "theme": "dark", "hooks": { "BeforeTool": [{ "matcher": "x", "hooks": [{ "type": "command", "command": "my.sh" }] }] } }"#;
        let on = hooks_text("gemini", mine, true, exe).unwrap();
        let v: Value = serde_json::from_str(&on).unwrap();
        assert_eq!(v["theme"], "dark");
        assert_eq!(v["hooks"]["BeforeTool"][0]["hooks"][0]["command"], "my.sh");
        assert_eq!(v["hooks"]["AfterAgent"][0]["hooks"][0]["command"], format!("\"{EXE}\" agent-hook gemini stop"));
        assert_eq!(hooks_text("gemini", &on, true, exe).unwrap(), on); // idempotent
        let off: Value = serde_json::from_str(&hooks_text("gemini", &on, false, exe).unwrap()).unwrap();
        assert_eq!(off, serde_json::from_str::<Value>(mine).unwrap()); // only ours removed, nothing else
        // a file without hooks gets no leftover empty "hooks": {} after install + uninstall
        let plain = r#"{ "theme": "Dracula" }"#;
        let back = hooks_text("gemini", &hooks_text("gemini", plain, true, exe).unwrap(), false, exe).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&back).unwrap(), serde_json::from_str::<Value>(plain).unwrap());
    }

    #[test]
    fn codex_toml_install_and_uninstall() {
        // a [tui] table of the user's: our keys go in it; the user's own key stays theirs
        let mine = "model = \"gpt-5\"\n\n[tui]\nnotification_method = \"bel\"\n\n[mcp_servers.x]\ncommand = \"y\"\n";
        let on = codex_install(mine).unwrap();
        assert!(on.contains("[tui]\nnotifications = [\"agent-turn-complete\", \"approval-requested\"]  # added by Muxbird"));
        assert!(on.contains("notification_condition = \"always\"  # added by Muxbird"));
        assert!(!on.contains("notification_method = \"osc9\""), "the user's own method is kept");
        assert_eq!(codex_install(&on).unwrap(), on); // idempotent
        assert_eq!(without_ours(&on), mine);
        // no [tui] yet: a new table at the end (valid TOML after other tables)
        let on2 = codex_install("model = \"x\"\n").unwrap();
        assert!(on2.ends_with("[tui]  # added by Muxbird\nnotifications = [\"agent-turn-complete\", \"approval-requested\"]  # added by Muxbird\nnotification_method = \"osc9\"  # added by Muxbird\nnotification_condition = \"always\"  # added by Muxbird\n"));
        assert_eq!(without_ours(&on2), "model = \"x\"\n\n");
        assert!(codex_install("").unwrap().starts_with("[tui]"));
        // dotted/inline tui keys at the top level: refuse instead of writing a clashing table
        assert!(codex_install("tui.notifications = true\n").is_err());
        assert!(codex_install("tui = { notifications = true }\n").is_err());
    }

    #[test]
    fn claudes_idle_reminder_is_not_a_question() {
        let m = |t: &str| json!({ "message": t });
        assert!(idle_reminder("claude", "notification", &m("Claude is waiting for your input")));
        assert!(!idle_reminder("claude", "notification", &m("Claude needs your permission to use Bash")));
        assert!(!idle_reminder("gemini", "notification", &m("Claude is waiting for your input")));
    }

    #[test]
    fn antigravity_hooks_install_and_uninstall() {
        let exe = Path::new(EXE);
        let mine = r#"{ "lint": { "PostToolUse": [{ "matcher": "run_command", "hooks": [{ "command": "x.cmd" }] }] } }"#;
        let on = hooks_text("agy", mine, true, exe).unwrap();
        let v: Value = serde_json::from_str(&on).unwrap();
        assert_eq!(v["muxbird"]["Stop"][0]["command"], format!("\"{EXE}\" agent-hook agy stop"));
        assert_eq!(v["muxbird"]["PreInvocation"][0]["command"], format!("\"{EXE}\" agent-hook agy working"));
        assert!(v["lint"].is_object() && has_ours("agy", &on) && !has_ours("agy", mine));
        assert_eq!(hooks_text("agy", &on, true, exe).unwrap(), on); // idempotent
        let off: Value = serde_json::from_str(&hooks_text("agy", &on, false, exe).unwrap()).unwrap();
        assert!(off["lint"].is_object() && off.get("muxbird").is_none());
        assert!(hooks_text("agy", r#"{ "muxbird": { "Stop": [{ "command": "other.cmd" }] } }"#, true, exe).is_err());
        // a Stop answer must never ask Antigravity to continue
        assert_eq!(hook_answer("agy", "stop"), Some(r#"{"decision":"stop"}"#));
        assert_eq!(hook_answer("agy", "working"), Some("{}"));
        assert_eq!(hook_answer("claude", "stop"), None);
    }

    #[test]
    fn hermes_yaml_install_and_uninstall() {
        let exe = Path::new(r"C:\a b\mb.exe");
        let on = hooks_text("hermes", "model: x\nhooks: {}\nhooks_auto_accept: false\n", true, exe).unwrap();
        assert!(on.starts_with("model: x\nhooks_auto_accept: false\nhooks:  # added by Muxbird\n"), "{on}");
        assert!(on.contains("    - command: '\"C:/a b/mb.exe\" agent-hook hermes waiting'  # added by Muxbird\n"), "{on}");
        assert!(has_ours("hermes", &on));
        assert_eq!(hooks_text("hermes", &on, true, exe).unwrap(), on); // idempotent
        assert_eq!(hooks_text("hermes", &on, false, exe).unwrap(), "model: x\nhooks_auto_accept: false\n");
        // the user's own hooks section is never rewritten
        assert!(hooks_text("hermes", "hooks:\n  pre_llm_call:\n    - command: mine.sh\n", true, exe).is_err());
    }

    #[test]
    fn aider_yaml_install_and_uninstall() {
        let exe = Path::new(EXE);
        let on = aider_install("model: sonnet\n", exe).unwrap();
        assert_eq!(on, format!("model: sonnet\nnotifications: true  # added by Muxbird\nnotifications-command: '\"{EXE}\" agent-hook aider waiting'  # added by Muxbird\n"));
        assert_eq!(aider_install(&on, exe).unwrap(), on);
        assert_eq!(without_ours(&on), "model: sonnet\n");
        // the user's own notifications setting stays; their own command blocks ours
        assert!(!aider_install("notifications: false\n", exe).unwrap().contains("notifications: true"));
        assert!(aider_install("notifications-command: say hi\n", exe).is_err());
    }

    #[test]
    fn status_sees_our_entries() {
        let on = hooks_text("claude", r#"{"a":1}"#, true, Path::new(EXE)).unwrap();
        assert!(has_ours("claude", &on));
        // reformatted by hand (one line): still ours
        let compact = serde_json::to_string(&serde_json::from_str::<Value>(&on).unwrap()).unwrap();
        assert!(has_ours("claude", &compact));
        assert!(!has_ours("claude", r#"{"a":1}"#));
        assert!(has_ours("codex", &codex_install("").unwrap()));
        assert!(!has_ours("aider", "model: x\n"));
    }

    #[test]
    fn old_and_new_hook_commands_are_ours() {
        assert!(is_ours(&json!({ "command": "C:\\a\\mb.exe", "args": ["claude-hook", "stop"] })));
        assert!(is_ours(&json!({ "command": "\"C:\\a b\\mb.exe\" agent-hook gemini stop" })));
        assert!(is_ours(&json!({ "command": "C:\\old\\svs.exe", "args": ["claude-hook", "stop"] })));
        assert!(!is_ours(&json!({ "command": "C:\\x\\climb.exe", "args": ["claude-hook"] })));
        assert!(!is_ours(&json!({ "command": "C:\\a\\mb.exe list" })));
    }

    #[test]
    fn reports_hide_the_users_folder_and_name() {
        let text = "log: C:\\Users\\Zoë Test\\AppData\\x.log\nmb.exe: c:/users/zoë test/bin\nwho: Zoë Test said hi\nother: C:\\Windows";
        let r = redact(text, "C:\\Users\\Zoë Test", "Zoë Test");
        assert_eq!(r, "log: <user>\\AppData\\x.log\nmb.exe: <user>/bin\nwho: <user> said hi\nother: C:\\Windows");
        assert_eq!(redact("abc", "", ""), "abc"); // no home / user: unchanged
        assert_eq!(redact("Bob and bobcat", "C:\\Users\\Bob", "Bob"), "<user> and <user>cat"); // short names still match (3+ chars)
    }

    /// Each cmux command line (as scripts write it) → the `mb` request it becomes.
    #[test]
    fn cmux_command_lines_map_onto_mb_requests() {
        let a = |s: &[&str]| s.iter().map(|x| x.to_string()).collect::<Vec<String>>();
        // (cmux command line, via the shim?, expected mb command, expected request args)
        let table: Vec<(Vec<String>, bool, &str, Value)> = vec![
            (a(&["new-workspace"]), false, "new", json!({})),
            (a(&["select-workspace", "--workspace", "1234abcd"]), false, "select-workspace", json!({"workspace": "1234abcd"})),
            (a(&["close-workspace", "--workspace=1234abcd"]), false, "close-workspace", json!({"workspace": "1234abcd"})),
            (a(&["current-workspace", "--json"]), false, "current-workspace", json!({})),
            (a(&["list-workspaces", "--json"]), false, "list", json!({})),
            (a(&["list-panels", "--id-format", "uuids"]), false, "list", json!({})),
            (a(&["new-split", "right"]), false, "split", json!({"dir": "right"})),
            (a(&["new-split", "down", "--command", "npm run dev"]), false, "split", json!({"dir": "down", "command": "npm run dev"})),
            (a(&["new-split", "left", "--surface", "abcd1234"]), false, "split", json!({"dir": "left", "pane": "abcd1234"})),
            (a(&["focus-panel", "--panel", "abcd1234"]), false, "focus", json!({"id": "abcd1234"})),
            (a(&["send", "echo hi\\n"]), true, "send", json!({"text": "echo hi\r"})),
            (a(&["send", "--surface", "abcd1234", "ls"]), true, "send", json!({"surface": "abcd1234", "text": "ls"})),
            (a(&["send", "echo hi\\n"]), false, "send", json!({"text": "echo hi\n"})), // plain mb: \n stays a line feed
            (a(&["send-key", "ctrl+c"]), false, "send-key", json!({"key": "ctrl-c"})),
            (a(&["send-key", "--surface", "abcd1234", "enter"]), false, "send-key", json!({"surface": "abcd1234", "key": "enter"})),
            (a(&["notify", "--title", "T", "--subtitle", "S", "--body", "B"]), false, "notify", json!({"title": "T", "subtitle": "S", "body": "B"})),
            (a(&["list-notifications", "--json"]), false, "list-notifications", json!({})),
            (a(&["clear-notifications"]), false, "clear-notifications", json!({})),
            (a(&["set-status", "build", "compiling", "--icon", "hammer", "--color", "#ff9500", "--priority", "80"]), false, "set-status",
                json!({"key": "build", "text": "compiling", "icon": "hammer", "color": "#ff9500", "priority": 80.0})),
            (a(&["clear-status", "build"]), false, "clear-status", json!({"key": "build"})),
            (a(&["set-progress", "0.5", "--label", "Building..."]), false, "set-progress", json!({"value": 0.5, "label": "Building..."})),
            (a(&["clear-progress"]), false, "clear-progress", json!({})),
            (a(&["log", "--level", "error", "--source", "build", "Compilation failed"]), false, "log", json!({"level": "error", "source": "build", "text": "Compilation failed"})),
            (a(&["sidebar-state", "--workspace", "1234abcd"]), false, "sidebar-state", json!({"workspace": "1234abcd"})),
            (a(&["ping", "--window", "w1"]), false, "ping", json!({})),
            (a(&["identify", "--json"]), false, "identify", json!({})),
        ];
        for (line, shim, want_cmd, want_args) in table {
            let t = cmux_translate(&line, shim);
            assert_eq!(t[0], want_cmd, "{line:?}");
            let (args, _) = build_args(&t[0], &t[1..]).unwrap_or_else(|_| panic!("{line:?} → {t:?} doesn't parse"));
            assert_eq!(Value::Object(args), want_args, "{line:?}");
        }
        // browser subcommands are the same in both
        assert_eq!(cmux_translate(&a(&["browser", "open", "https://example.com"]), true), a(&["browser", "open", "https://example.com"]));
    }

    #[test]
    fn cmux_refs_resolve_to_ids() {
        let list = json!({"workspaces": [
            {"id": "w-one", "index": 1, "active": false, "panes": [{"id": "p-1", "surfaces": [{"id": "s-1"}]}]},
            {"id": "w-two", "index": 2, "active": true, "panes": [{"id": "p-2", "surfaces": [{"id": "s-2"}, {"id": "s-3"}]}, {"id": "p-3", "surfaces": [{"id": "s-4"}]}]},
        ]});
        let mut v: Vec<String> = ["set-status", "k", "v", "--workspace", "workspace:1"].iter().map(|s| s.to_string()).collect();
        resolve_refs(&mut v, &list).unwrap();
        assert_eq!(v[4], "w-one");
        let mut v: Vec<String> = ["focus", "surface:3"].iter().map(|s| s.to_string()).collect();
        resolve_refs(&mut v, &list).unwrap(); // the active workspace: s-2, s-3, s-4
        assert_eq!(v[1], "s-4");
        let mut v: Vec<String> = ["split", "down", "--pane", "pane:1", "--workspace", "workspace:1"].iter().map(|s| s.to_string()).collect();
        resolve_refs(&mut v, &list).unwrap();
        assert_eq!((v[3].as_str(), v[5].as_str()), ("p-1", "w-one"));
        let mut v: Vec<String> = ["focus", "surface:9"].iter().map(|s| s.to_string()).collect();
        assert!(resolve_refs(&mut v, &list).is_err());
        let mut v: Vec<String> = ["send", "a:b"].iter().map(|s| s.to_string()).collect();
        resolve_refs(&mut v, &list).unwrap(); // not a ref: unchanged
        assert_eq!(v[1], "a:b");
    }
    #[test]
    fn uninstall_restores_the_original_file_byte_for_byte() {
        let dir = std::env::temp_dir().join(format!("mb-restore-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("settings.json");
        // the user's own formatting: tabs, odd key order, no trailing newline
        let original = "{
	\"theme\": \"dark\",
	\"hooks\": {\"Stop\": [{\"hooks\": [{\"type\": \"command\", \"command\": \"say done\"}]}]}
}";
        std::fs::write(dir.join("settings.json.Muxbird-backup-20260101-000000"), original).unwrap();
        let installed = hooks_text("claude", original, true, Path::new(EXE)).unwrap();
        let removed = hooks_text("claude", &installed, false, Path::new(EXE)).unwrap();
        assert_ne!(removed, original, "plain removal re-serialises the file");
        assert_eq!(exact_restore("claude", &file, &removed, Path::new(EXE)).as_deref(), Some(original));
        // the user changed the file after install: never put the old backup back over it
        let mut edited: Value = serde_json::from_str(&installed).unwrap();
        edited["model"] = json!("x");
        let removed = hooks_text("claude", &edited.to_string(), false, Path::new(EXE)).unwrap();
        assert_eq!(exact_restore("claude", &file, &removed, Path::new(EXE)), None);
        // a backup that already contained our entries is not a clean original
        std::fs::write(dir.join("settings.json.Muxbird-backup-20260202-000000"), &installed).unwrap();
        let removed = hooks_text("claude", &installed, false, Path::new(EXE)).unwrap();
        assert_eq!(exact_restore("claude", &file, &removed, Path::new(EXE)), None);
        // Hermes: install replaces an empty `hooks: {}`; uninstall brings the file back with it
        let yaml = dir.join("config.yaml");
        let original = "model: x\nhooks: {}\n";
        std::fs::write(dir.join("config.yaml.Muxbird-backup-20260101-000000"), original).unwrap();
        let installed = hooks_text("hermes", original, true, Path::new(EXE)).unwrap();
        let removed = hooks_text("hermes", &installed, false, Path::new(EXE)).unwrap();
        assert_eq!(exact_restore("hermes", &yaml, &removed, Path::new(EXE)).as_deref(), Some(original));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
