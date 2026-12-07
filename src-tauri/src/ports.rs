use std::collections::{HashMap, HashSet};
use std::os::windows::process::CommandExt;
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
use tauri::State;

use crate::pty::PtyState;

/// Listening TCP ports per ptyId, for the shell and all its descendants.
#[tauri::command(async)]
pub fn pty_ports(state: State<PtyState>) -> HashMap<String, Vec<u16>> {
    let shells = state.shell_pids(); // copy out so the lock isn't held while we scan
    let mut out = HashMap::new();
    if shells.is_empty() {
        return out;
    }
    let Some(children) = process_children() else { return out };
    let listening = listening_ports();
    for (id, shell_pid) in shells {
        let mut ports = Vec::new();
        for pid in tree(&children, shell_pid) {
            if let Some(p) = listening.get(&pid) {
                ports.extend(p);
            }
        }
        ports.sort_unstable();
        ports.dedup();
        out.insert(id, ports);
    }
    out
}

/// Surfaces whose shell is running something (it has child processes), for confirmQuitWithRunning.
#[tauri::command(async)]
pub fn pty_busy(state: State<PtyState>) -> Vec<String> {
    let shells = state.shell_pids();
    let Some(children) = process_children() else { return Vec::new() };
    shells.into_iter().filter(|(_, pid)| children.get(pid).is_some_and(|c| !c.is_empty())).map(|(id, _)| id).collect()
}

/// Is Claude Code running under this terminal's shell? (Shift+Enter is encoded differently for it.)
/// The native install is claude.exe; an npm install is node.exe running @anthropic-ai/claude-code.
#[tauri::command(async)]
pub fn pty_runs_claude(state: State<PtyState>, id: String) -> bool {
    let Some(shell) = state.shell_pids().into_iter().find(|(i, _)| *i == id).map(|(_, pid)| pid) else { return false };
    let Ok(mut sys) = System::new() else { return false };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, p) in sys.processes() {
        if let Some(parent) = p.parent() {
            children.entry(parent.as_u32()).or_default().push(pid.as_u32());
        }
    }
    tree(&children, shell).into_iter().filter(|&pid| pid != shell).any(|pid| {
        sys.process(sysinfo::Pid::from_u32(pid)).is_some_and(|p| {
            let name = p.name().to_string_lossy().to_ascii_lowercase();
            name == "claude.exe"
                || (name == "node.exe" && p.cmd().iter().any(|a| a.to_string_lossy().contains("claude-code")))
        })
    })
}

/// The coding agent running under each terminal's shell (ptyId → kind), from process names and command lines
/// (see BUILD_LOG 12.1). Terminals without an agent are left out.
#[tauri::command(async)]
pub fn pty_agents(state: State<PtyState>) -> HashMap<String, String> {
    let mut out = HashMap::new();
    let shells = state.shell_pids();
    if shells.is_empty() {
        return out;
    }
    let Ok(mut sys) = System::new() else { return out };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, p) in sys.processes() {
        if let Some(parent) = p.parent() {
            children.entry(parent.as_u32()).or_default().push(pid.as_u32());
        }
    }
    for (id, shell) in shells {
        let found = tree(&children, shell).into_iter().filter(|&pid| pid != shell).find_map(|pid| {
            let p = sys.process(sysinfo::Pid::from_u32(pid))?;
            let name = p.name().to_string_lossy().to_ascii_lowercase();
            let cmd = p.cmd().iter().map(|a| a.to_string_lossy()).collect::<Vec<_>>().join(" ").to_ascii_lowercase();
            agent_kind(&name, &cmd)
        });
        if let Some(kind) = found {
            out.insert(id, kind.to_string());
        }
    }
    out
}

/// The chat a `claude` command line names: `claude attach <id|name>`, `--resume <id>`, `-r <id>`, `--session-id <id>`.
pub fn chat_ref(args: &[String]) -> Option<String> {
    let ok = |s: &str| !s.is_empty() && s.len() <= 100 && !s.starts_with('-');
    if args.get(1).is_some_and(|a| a == "attach") {
        return args.get(2).filter(|s| ok(s)).cloned();
    }
    for (i, a) in args.iter().enumerate() {
        if matches!(a.as_str(), "--resume" | "-r" | "--session-id") {
            return args.get(i + 1).filter(|s| ok(s)).cloned();
        }
        if let Some(v) = a.strip_prefix("--resume=").filter(|s| ok(s)) {
            return Some(v.to_string());
        }
    }
    None
}

#[derive(serde::Serialize, Default)]
pub struct ChatNames {
    jobs: Vec<crate::history::Job>,
    refs: HashMap<String, String>, // ptyId → the chat its `claude` was started on
}

/// Claude's agents-view records, and which chat each terminal's `claude` is attached to / resumed.
#[tauri::command(async)]
pub fn chat_names(state: State<PtyState>) -> ChatNames {
    let mut out = ChatNames { jobs: crate::history::jobs_all(), refs: HashMap::new() };
    let shells = state.shell_pids();
    if shells.is_empty() || out.jobs.is_empty() {
        return out;
    }
    let Ok(mut sys) = System::new() else { return out };
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing().with_cmd(UpdateKind::OnlyIfNotSet));
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, p) in sys.processes() {
        if let Some(parent) = p.parent() {
            children.entry(parent.as_u32()).or_default().push(pid.as_u32());
        }
    }
    for (id, shell) in shells {
        let found = tree(&children, shell).into_iter().filter(|&pid| pid != shell).find_map(|pid| {
            let p = sys.process(sysinfo::Pid::from_u32(pid))?;
            if !p.name().to_string_lossy().to_ascii_lowercase().starts_with("claude") {
                return None;
            }
            chat_ref(&p.cmd().iter().map(|a| a.to_string_lossy().into_owned()).collect::<Vec<_>>())
        });
        if let Some(r) = found {
            out.refs.insert(id, r);
        }
    }
    out
}

/// Which agent a process is: its exe name, or (for node/python launchers) its command line.
pub fn agent_kind(name: &str, cmd: &str) -> Option<&'static str> {
    let exe = name.trim_end_matches(".exe");
    let by_name = match exe {
        "claude" => Some("claude"),
        "codex" => Some("codex"),
        "gemini" => Some("gemini"),
        "qwen" => Some("qwen"),
        "aider" => Some("aider"),
        "copilot" => Some("copilot"),
        "cursor-agent" => Some("cursor"),
        "opencode" => Some("opencode"),
        "amp" => Some("amp"),
        "goose" => Some("goose"),
        "agy" => Some("agy"),
        "hermes" => Some("hermes"),
        _ => None,
    };
    if by_name.is_some() {
        return by_name;
    }
    let has = |s: &str| cmd.contains(s);
    match exe {
        "node" | "bun" => [
            ("claude-code", "claude"),
            ("@openai", "codex"),
            ("gemini-cli", "gemini"),
            ("qwen-code", "qwen"),
            ("@github", "copilot"),
            ("cursor-agent", "cursor"),
            ("opencode", "opencode"),
            ("@sourcegraph", "amp"),
        ]
        .into_iter()
        .find(|(needle, _)| has(needle) && (*needle != "@openai" || has("codex")) && (*needle != "@github" || has("copilot")) && (*needle != "@sourcegraph" || has("amp")))
        .map(|(_, k)| k),
        "python" | "python3" | "pythonw" | "py" if has("aider") => Some("aider"),
        "python" | "python3" | "pythonw" => (has("hermes-agent") || has("hermes_cli")).then_some("hermes"),
        _ => None,
    }
}

/// parent pid → child pids, for every process on the machine.
fn process_children() -> Option<HashMap<u32, Vec<u32>>> {
    let mut sys = System::new().ok()?;
    sys.refresh_processes_specifics(ProcessesToUpdate::All, true, ProcessRefreshKind::nothing());
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pid, p) in sys.processes() {
        if let Some(parent) = p.parent() {
            children.entry(parent.as_u32()).or_default().push(pid.as_u32());
        }
    }
    Some(children)
}

/// The process and all its descendants.
fn tree(children: &HashMap<u32, Vec<u32>>, root: u32) -> Vec<u32> {
    let mut seen = HashSet::new();
    let mut stack = vec![root];
    while let Some(pid) = stack.pop() {
        if !seen.insert(pid) {
            continue; // guards against PID-reuse cycles
        }
        if let Some(c) = children.get(&pid) {
            stack.extend(c);
        }
    }
    seen.into_iter().collect()
}

fn listening_ports() -> HashMap<u32, Vec<u16>> {
    let mut map: HashMap<u32, Vec<u16>> = HashMap::new();
    for proto in ["TCP", "TCPv6"] {
        let Ok(o) = std::process::Command::new("netstat")
            .args(["-ano", "-p", proto])
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output()
        else {
            continue;
        };
        for (pid, port) in parse_netstat(&String::from_utf8_lossy(&o.stdout)) {
            map.entry(pid).or_default().push(port);
        }
    }
    map
}

/// `  TCP    [::]:8123    [::]:0    LISTENING    1234` → (1234, 8123).
fn parse_netstat(text: &str) -> Vec<(u32, u16)> {
    text.lines()
        .filter_map(|line| {
            let f: Vec<&str> = line.split_whitespace().collect();
            if f.len() != 5 || !f[0].starts_with("TCP") || f[3] != "LISTENING" {
                return None;
            }
            let port = f[1].rsplit(':').next()?.parse().ok()?;
            Some((f[4].parse().ok()?, port))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::agent_kind;

    #[test]
    fn parses_netstat() {
        let text = "\nActive Connections\n\n  Proto  Local Address          Foreign Address        State           PID\n  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING       1180\n  TCP    127.0.0.1:5173         0.0.0.0:0              LISTENING       42\n  TCP    192.168.1.5:50000      1.2.3.4:443            ESTABLISHED     42\n  TCP    [::]:8123              [::]:0                 LISTENING       7\n  TCP    [fe80::1%5]:9000       [::]:0                 LISTENING       7\n";
        assert_eq!(super::parse_netstat(text), vec![(1180, 135), (42, 5173), (7, 8123), (7, 9000)]);
    }

    #[test]
    fn finds_agents() {
        assert_eq!(agent_kind("claude.exe", ""), Some("claude"));
        assert_eq!(agent_kind("node.exe", r"node c:\npm\node_modules\@anthropic-ai\claude-code\cli.js"), Some("claude"));
        assert_eq!(agent_kind("node.exe", r"node c:\npm\node_modules\@openai\codex\bin\codex.js"), Some("codex"));
        assert_eq!(agent_kind("codex.exe", ""), Some("codex"));
        assert_eq!(agent_kind("node.exe", "node c:/x/@google/gemini-cli/dist/index.js"), Some("gemini"));
        assert_eq!(agent_kind("python.exe", r"python -m aider --model x"), Some("aider"));
        assert_eq!(agent_kind("cursor-agent.exe", ""), Some("cursor"));
        assert_eq!(agent_kind("node.exe", "node c:/x/@github/copilot/index.js"), Some("copilot"));
        assert_eq!(agent_kind("agy.exe", ""), Some("agy"));
        assert_eq!(agent_kind("hermes.exe", ""), Some("hermes"));
        assert_eq!(agent_kind("python.exe", r"python.exe c:\x\hermes\hermes-agent\cli.py"), Some("hermes"));
        assert_eq!(agent_kind("pythonw.exe", "pythonw -m hermes_cli.main gateway"), Some("hermes"));
        // not agents
        assert_eq!(agent_kind("python.exe", "python hermes_notes.py"), None);
        assert_eq!(agent_kind("antigravity.exe", ""), None); // the editor, not the CLI
        assert_eq!(agent_kind("node.exe", "node c:/x/@openai/whisper/cli.js"), None);
        assert_eq!(agent_kind("node.exe", "node server.js"), None);
        assert_eq!(agent_kind("python.exe", "python manage.py runserver"), None);
        assert_eq!(agent_kind("pwsh.exe", ""), None);
    }
}

#[cfg(test)]
mod chat_ref_tests {
    use super::chat_ref;
    fn r(a: &[&str]) -> Option<String> { chat_ref(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>()) }
    #[test]
    fn finds_the_chat_a_claude_was_started_on() {
        assert_eq!(r(&["claude.exe", "attach", "218c3e99"]).as_deref(), Some("218c3e99"));
        assert_eq!(r(&["claude", "--resume", "abc-1"]).as_deref(), Some("abc-1"));
        assert_eq!(r(&["claude", "-r", "abc-1", "--x"]).as_deref(), Some("abc-1"));
        assert_eq!(r(&["claude", "--resume=abc-1"]).as_deref(), Some("abc-1"));
        assert_eq!(r(&["claude"]), None);
        assert_eq!(r(&["claude", "attach"]), None);
        assert_eq!(r(&["claude", "--resume", "--verbose"]), None);
    }
}
