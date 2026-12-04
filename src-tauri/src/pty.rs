use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::os::windows::process::CommandExt;
use std::sync::{Mutex, OnceLock};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};

pub struct PtySession {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    // The child itself lives in its waiter thread; the killer is how we stop it.
    killer: Box<dyn ChildKiller + Send + Sync>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct PtyState(pub Mutex<HashMap<String, PtySession>>);

impl PtyState {
    /// (ptyId, shell PID) for every live session.
    pub fn shell_pids(&self) -> Vec<(String, u32)> {
        let map = self.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        map.iter().filter_map(|(id, s)| Some((id.clone(), s.pid?))).collect()
    }
}

/// Writes a shell integration script to %LOCALAPPDATA%\Muxbird-data\shell (once per app start).
fn script(name: &'static str, text: &'static str) -> Option<PathBuf> {
    let dir = crate::data::dir("shell")?;
    let path = dir.join(name);
    // LF only: bash fails on CRLF (a checkout with core.autocrlf would add them to the embedded file)
    std::fs::write(&path, text.replace("\r\n", "\n")).ok()?;
    Some(path)
}

fn ps_script() -> Option<&'static PathBuf> {
    static PATH: OnceLock<Option<PathBuf>> = OnceLock::new();
    PATH.get_or_init(|| script("integration.ps1", include_str!("../shell/integration.ps1"))).as_ref()
}

fn bash_script() -> Option<&'static PathBuf> {
    static PATH: OnceLock<Option<PathBuf>> = OnceLock::new();
    PATH.get_or_init(|| script("integration.bash", include_str!("../shell/integration.bash"))).as_ref()
}

fn default_shell() -> &'static str {
    static SHELL: OnceLock<&str> = OnceLock::new();
    SHELL.get_or_init(|| {
        let found = std::process::Command::new("where")
            .arg("pwsh")
            .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if found { "pwsh.exe" } else { "powershell.exe" }
    })
}

/// cmd.exe: OSC 9;9 "<folder>" in front of the user's own prompt (or cmd's default `$P$G`). `$e` = Escape.
fn cmd_prompt(user: Option<String>) -> String {
    let user = user.filter(|p| !p.is_empty()).unwrap_or_else(|| "$P$G".into());
    format!("$e]9;9;\"$P\"$e\\{user}")
}

#[tauri::command]
pub fn pty_spawn(
    app: AppHandle,
    state: State<PtyState>,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    workspace_id: String,
    surface_id: Option<String>,
    shell: Option<String>,
    shell_args: Option<Vec<String>>,
    on_data: Channel<InvokeResponseBody>,
) -> Result<String, String> {
    // the frontend picks the surface id up front, so it's known before the shell starts
    let id = surface_id
        .filter(|s| !s.is_empty() && !state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).contains_key(s))
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;

    let program = shell.filter(|s| !s.trim().is_empty()).unwrap_or_else(|| default_shell().to_string());
    let mut cmd = CommandBuilder::new(&program);
    let extra = shell_args.unwrap_or_default();
    // shell integration = the shell reports its folder before each prompt (the sidebar, splits inherit it).
    // bash/WSL only when the user gave no extra arguments of their own (then they decide how it starts).
    match crate::shells::kind(&program) {
        crate::shells::Kind::PowerShell => {
            cmd.arg("-NoLogo");
            cmd.args(&extra);
            if let Some(script) = ps_script() {
                // the user's profile still loads first; the script then wraps their prompt
                let quoted = script.to_string_lossy().replace('\'', "''");
                cmd.args(["-NoExit", "-Command", &format!(". '{quoted}'")]);
            }
        }
        crate::shells::Kind::Cmd => {
            cmd.args(&extra);
            cmd.env("PROMPT", cmd_prompt(std::env::var("PROMPT").ok()));
        }
        crate::shells::Kind::Bash if extra.is_empty() => {
            if let Some(script) = bash_script() {
                cmd.args(["--rcfile", &script.to_string_lossy().replace('\\', "/"), "-i"]);
                cmd.env("MUXBIRD_BASH_LOGIN", "1"); // load the login files, as Git Bash normally does
                cmd.env("CHERE_INVOKING", "1"); // Git Bash's /etc/profile must not cd to home
            }
        }
        crate::shells::Kind::Wsl if !extra.iter().any(|a| a == "--" || a == "-e" || a == "--exec") => {
            cmd.args(&extra); // -d <distro>
            if let Some(path) = bash_script().and_then(|s| crate::shells::wsl_path(s)) {
                cmd.args(["--", "bash", "--rcfile", &path, "-i"]);
            }
        }
        _ => {
            cmd.args(&extra);
        }
    }
    let start = cwd
        .filter(|c| std::path::Path::new(c).is_dir())
        .or_else(|| std::env::var("USERPROFILE").ok());
    if let Some(dir) = start {
        cmd.cwd(dir);
    }
    // don't pass a parent Claude session's markers on to our shells
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy();
        // explicit list: other CLAUDE_* (e.g. CLAUDE_CONFIG_DIR) are real user settings
        let session_marker = matches!(name.as_ref(), "CLAUDECODE" | "CLAUDE_PID" | "CLAUDE_JOB_DIR" | "CLAUDE_EFFORT");
        if name.starts_with("CLAUDE_CODE_") || session_marker {
            cmd.env_remove(&key);
        }
    }
    // mb.exe sits next to the app exe: put that folder first on the shells' PATH (only theirs)
    // (the installer ships mb.exe there too: Tauri bundles every binary of the package)
    if let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
        let mut paths = vec![dir];
        if let Some(old) = cmd.get_env("PATH") {
            paths.extend(std::env::split_paths(old));
        }
        if let Ok(joined) = std::env::join_paths(paths) {
            cmd.env("PATH", joined);
        }
    }
    cmd.env("TERM_PROGRAM", "muxbird");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("MUXBIRD_WORKSPACE_ID", &workspace_id);
    cmd.env("MUXBIRD_SURFACE_ID", &id);
    cmd.env("MUXBIRD_PANE_ID", &id);
    // cmux's names for the same ids, for scripts written for cmux (see the optional `cmux` shim)
    cmd.env("CMUX_WORKSPACE_ID", &workspace_id);
    cmd.env("CMUX_SURFACE_ID", &id);

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| format!("could not start the shell \"{program}\": {e}"))?;
    drop(pair.slave);
    let killer = child.clone_killer();
    let pid = child.process_id();
    if let Some(pid) = pid {
        add_to_job(pid);
    }
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;

    state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id.clone(), PtySession { master: pair.master, writer, killer, pid });

    // Reader: forward raw bytes (never String — that would split multibyte UTF-8).
    let (rid, rapp) = (id.clone(), app.clone());
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if on_data.send(InvokeResponseBody::Raw(buf[..n].to_vec())).is_err() {
                        break;
                    }
                }
            }
        }
        let _ = rapp.emit("pty-exit", serde_json::json!({ "id": rid }));
    });

    // Waiter: ConPTY only gives the reader EOF once the pseudoconsole is closed,
    // so drop the session (closing the master) when the shell exits.
    let wid = id.clone();
    std::thread::spawn(move || {
        let _ = child.wait();
        let session = app.state::<PtyState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&wid);
        drop(session); // outside the lock: closing ConPTY can block briefly
    });

    Ok(id)
}

#[tauri::command]
pub fn pty_write(state: State<PtyState>, id: String, data: String) -> Result<(), String> {
    let mut map = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let s = map.get_mut(&id).ok_or("no such pty")?;
    s.writer.write_all(data.as_bytes()).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_resize(state: State<PtyState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let map = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let s = map.get(&id).ok_or("no such pty")?;
    s.master
        .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_kill(state: State<PtyState>, id: String) {
    let session = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&id);
    if let Some(mut s) = session {
        let _ = s.killer.kill();
    }
}

/// One Job Object holds every shell. Its handle lives as long as the app; when the app dies in any way
/// (even a force-kill), Windows closes it and KILL_ON_JOB_CLOSE ends every shell and everything they started.
fn shell_job() -> Option<usize> {
    use windows::Win32::System::JobObjects::*;
    static JOB: OnceLock<Option<usize>> = OnceLock::new();
    *JOB.get_or_init(|| unsafe {
        let job = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const std::ffi::c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .ok()?;
        Some(job.0 as usize) // HANDLE isn't Send; the raw value is
    })
}

// shortcut: a process the shell starts in the first instant, before this call, is not in the job; fine for
// shells (their children start much later), upgrade to CREATE_SUSPENDED spawning if that ever matters.
fn add_to_job(pid: u32) {
    use windows::Win32::Foundation::{CloseHandle, HANDLE};
    use windows::Win32::System::JobObjects::AssignProcessToJobObject;
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_SET_QUOTA, PROCESS_TERMINATE};
    let Some(job) = shell_job() else { return };
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid) {
            if let Err(e) = AssignProcessToJobObject(HANDLE(job as *mut _), h) {
                crate::log::warn(&format!("could not add shell {pid} to the job object: {e}"));
            }
            let _ = CloseHandle(h);
        }
    }
}

pub fn kill_all(state: &PtyState) {
    let sessions: Vec<_> = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).drain().collect();
    for (_, mut s) in sessions {
        let _ = s.killer.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cmd_prompt_reports_the_folder_and_keeps_the_users_prompt() {
        assert_eq!(cmd_prompt(None), "$e]9;9;\"$P\"$e\\$P$G");
        assert_eq!(cmd_prompt(Some("$T $P$G".into())), "$e]9;9;\"$P\"$e\\$T $P$G");
        assert_eq!(cmd_prompt(Some(String::new())), "$e]9;9;\"$P\"$e\\$P$G");
    }
}
