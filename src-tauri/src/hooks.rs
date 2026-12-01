// Claude hooks after installing: a read-only check of %USERPROFILE%\.claude\settings.json. If mb hooks call a
// different or missing mb.exe than this app's own, the UI offers "Fix", which runs our own
// `mb.exe install-claude-hooks` (the same merge + backup as by hand). Nothing is written without that click.
use serde_json::{json, Value};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};

fn settings_path() -> Option<PathBuf> {
    Some(PathBuf::from(std::env::var("USERPROFILE").ok()?).join(".claude").join("settings.json"))
}

pub(crate) fn own_mb() -> Option<PathBuf> {
    Some(std::env::current_exe().ok()?.parent()?.join("mb.exe"))
}

/// The exe paths our hooks call: mb.exe, or svs.exe (hooks installed by svs_cmux, which "Fix" re-points to mb.exe).
/// Same matching as `is_ours` in mb.rs; exec form or an older command string.
fn is_our_exe(cmd_lower: &str) -> bool {
    ["mb.exe", "svs.exe"]
        .iter()
        .any(|e| cmd_lower.contains(&format!("\\{e}")) || cmd_lower.trim_start_matches('"').starts_with(e))
}

pub fn hook_paths(settings: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let Some(events) = settings["hooks"].as_object() else { return out };
    let hooks = events.values().filter_map(Value::as_array).flatten().filter_map(|g| g["hooks"].as_array()).flatten();
    for h in hooks {
        let cmd = h["command"].as_str().unwrap_or("").trim();
        let args = h["args"].as_array().map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(" "));
        let lower = cmd.to_lowercase();
        let exec_form = args.as_deref().is_some_and(|a| a.contains("claude-hook"));
        if !is_our_exe(&lower) || !(exec_form || lower.contains("claude-hook")) {
            continue;
        }
        let path = if exec_form {
            cmd.to_string()
        } else if let Some(rest) = cmd.strip_prefix('"') {
            rest.split('"').next().unwrap_or("").to_string() // "C:\…\mb.exe" claude-hook stop
        } else {
            cmd.split(" claude-hook").next().unwrap_or("").trim().to_string()
        };
        if !path.is_empty() && !out.iter().any(|p| p.eq_ignore_ascii_case(&path)) {
            out.push(path);
        }
    }
    out
}

fn same_file(a: &str, b: &Path) -> bool {
    let norm = |p: &Path| std::path::absolute(p).unwrap_or(p.to_path_buf()).to_string_lossy().to_lowercase();
    norm(Path::new(a)) == norm(b)
}

/// `{own, hooks, needsFix}`: needsFix = there are mb hooks and one calls a different or missing mb.exe.
#[tauri::command]
pub fn claude_hooks_status() -> Value {
    let own = own_mb().unwrap_or_default();
    let hooks = settings_path()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .map(|s| hook_paths(&s))
        .unwrap_or_default();
    let needs_fix = !hooks.is_empty() && hooks.iter().any(|p| !same_file(p, &own) || !Path::new(p).is_file());
    json!({ "own": own.to_string_lossy(), "hooks": hooks, "needsFix": needs_fix })
}

/// The "Fix" button: our own mb.exe re-installs the hooks for itself (backup first). Returns its output.
#[tauri::command]
pub async fn claude_hooks_fix() -> Result<String, String> {
    let mb = own_mb().filter(|p| p.is_file()).ok_or("mb.exe isn't next to muxbird.exe")?;
    let out = std::process::Command::new(&mb)
        .arg("install-claude-hooks")
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| format!("can't run {}: {e}", mb.display()))?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() { Ok(text) } else { Err(String::from_utf8_lossy(&out.stderr).trim().to_string()) }
}

/// svs_cmux's uninstaller when the old app is still installed (read-only: its uninstall entry in HKCU).
#[tauri::command]
pub fn old_app_uninstaller() -> Option<String> {
    use std::os::windows::process::CommandExt;
    let key = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\svs_cmux";
    let out = std::process::Command::new("reg")
        .args(["query", key, "/v", "UninstallString"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let value = text.lines().find_map(|l| l.split_once("REG_SZ"))?.1.trim().trim_matches('"').to_string();
    Path::new(&value).is_file().then_some(value)
}

/// "Uninstall svs_cmux" (after the user confirmed): starts the old app's own uninstaller, which asks again and
/// removes its program files, Explorer menu and PATH entry. The user's data folders are never touched by it.
#[tauri::command]
pub fn old_app_uninstall() -> Result<(), String> {
    let exe = old_app_uninstaller().ok_or("svs_cmux isn't installed")?;
    std::process::Command::new(&exe).spawn().map(|_| ()).map_err(|e| format!("can't start {exe}: {e}"))
}

/// The welcome screen and settings: agent integrations through our own mb.exe (the same code as the CLI, backups
/// included). Only these forms run: `hooks-status --json`, `install-hooks <agent>`, `uninstall-hooks <agent>`.
#[tauri::command]
pub fn agent_hooks(action: String, agent: Option<String>) -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    const AGENTS: [&str; 4] = ["claude", "gemini", "codex", "aider"];
    let args: Vec<String> = match (action.as_str(), agent.as_deref()) {
        ("status", None) => vec!["hooks-status".into(), "--json".into()],
        ("install" | "uninstall", Some(a)) if AGENTS.contains(&a) => vec![format!("{action}-hooks"), a.into()],
        _ => return Err("bad agent_hooks request".into()),
    };
    let mb = own_mb().filter(|p| p.is_file()).ok_or("mb.exe isn't next to muxbird.exe")?;
    let out = std::process::Command::new(&mb)
        .args(&args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| format!("can't run {}: {e}", mb.display()))?;
    let text = String::from_utf8_lossy(&out.stdout).into_owned();
    if out.status.success() { Ok(text) } else { Err(format!("{}{}", text, String::from_utf8_lossy(&out.stderr)).trim().to_string()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_hook_paths() {
        let s = json!({ "hooks": {
            "Stop": [
                { "matcher": "", "hooks": [{ "type": "command", "command": "C:\\old\\svs.exe", "args": ["claude-hook", "stop"] }] },
                { "matcher": "", "hooks": [{ "type": "command", "command": "my-own-script.cmd" }] }
            ],
            "Notification": [{ "matcher": "", "hooks": [{ "type": "command", "command": "\"D:\\x y\\mb.exe\" claude-hook notification" }] }],
            "SessionEnd": [{ "matcher": "", "hooks": [{ "type": "command", "command": "c:\\OLD\\svs.exe", "args": ["claude-hook", "session-end"] }] }]
        }});
        // an old svs_cmux hook (svs.exe) is recognised too, so the banner offers to re-point it to mb.exe
        assert_eq!(hook_paths(&s), vec!["C:\\old\\svs.exe".to_string(), "D:\\x y\\mb.exe".to_string()]);
        assert!(hook_paths(&json!({})).is_empty());
        // not ours: a different exe whose name merely ends in "mb.exe"
        let other = json!({ "hooks": { "Stop": [{ "hooks": [{ "command": "C:\\x\\climb.exe", "args": ["claude-hook"] }] }] } });
        assert!(hook_paths(&other).is_empty());
        assert!(hook_paths(&json!({ "hooks": { "Stop": [{ "hooks": [{ "command": "mb.exe list" }] }] } })).is_empty());
        assert!(same_file("C:\\A\\mb.exe", Path::new("c:\\a\\MB.EXE")));
    }
}


/// The optional `cmux` command (Settings → General): `cmux.cmd` next to mb.exe, running mb with cmux's meaning of
/// `\n` in `send`. Never installed by default, and a cmux.cmd that isn't ours is never touched.
const SHIM: &str = "@echo off\r\nrem Added by Muxbird (Settings: \"Make cmux commands work\"). Runs mb with cmux's command names.\r\nsetlocal\r\nset MUXBIRD_CMUX=1\r\n\"%~dp0mb.exe\" %*\r\nexit /b %errorlevel%\r\n";

pub fn shim_is_ours(text: &str) -> bool {
    text.contains("Added by Muxbird") && text.contains("MUXBIRD_CMUX")
}

/// action: "status" | "on" | "off" → "on" | "off" | "other: <path>" (someone else's cmux.cmd is there).
#[tauri::command]
pub fn cmux_shim(action: String) -> Result<String, String> {
    let mb = own_mb().ok_or("mb.exe not found")?;
    let path = mb.parent().ok_or("no folder")?.join("cmux.cmd");
    let current = std::fs::read_to_string(&path).ok();
    if current.as_deref().is_some_and(|t| !shim_is_ours(t)) {
        return Ok(format!("other: {}", path.display())); // not ours: never overwritten or removed
    }
    match action.as_str() {
        "on" => std::fs::write(&path, SHIM).map_err(|e| format!("couldn't write {}: {e}", path.display()))?,
        "off" if current.is_some() => std::fs::remove_file(&path).map_err(|e| format!("couldn't remove {}: {e}", path.display()))?,
        "status" | "off" => {}
        _ => return Err("bad action".into()),
    }
    Ok(if path.is_file() { "on".into() } else { "off".into() })
}

#[cfg(test)]
mod shim_tests {
    #[test]
    fn the_shim_is_recognised_as_ours_only() {
        assert!(super::shim_is_ours(super::SHIM));
        assert!(!super::shim_is_ours("@echo off\r\nnode C:\\tools\\cmux.js %*\r\n"));
    }
}
