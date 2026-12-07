use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::os::windows::process::CommandExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager, State};

/// One lock per part, so a shell that stops reading its input (a write that blocks) never stops resize/kill of it
/// or anything of the other panes. The map lock is held only to look a session up. Writes to one session stay
/// in order because they share its writer lock.
/// Output flow control. A program that prints faster than the page can draw (a 100 MB `type`, a noisy build, a dozen
/// panes at once) used to pile up in the page's message queue: minutes of frozen UI, gigabytes of memory, and `mb`
/// timing out. Now at most WINDOW bytes may be sent and not yet processed by the page; the reader waits for its
/// acks, ConPTY's own buffer fills, and the program is slowed down (nothing is dropped).
const WINDOW: usize = 1 << 20;
pub struct Flow {
    inflight: Mutex<usize>,
    cv: Condvar,
    closed: AtomicBool,
}
impl Flow {
    fn new() -> Arc<Self> {
        Arc::new(Self { inflight: Mutex::new(0), cv: Condvar::new(), closed: AtomicBool::new(false) })
    }
    /// Waits while too much is unprocessed, then counts `n` more bytes as sent. False = the session was closed.
    fn reserve(&self, n: usize) -> bool {
        let mut g = locked(&self.inflight);
        while *g > WINDOW && !self.closed.load(Ordering::SeqCst) {
            g = self.cv.wait_timeout(g, std::time::Duration::from_millis(250)).unwrap_or_else(std::sync::PoisonError::into_inner).0;
        }
        if self.closed.load(Ordering::SeqCst) {
            return false;
        }
        *g += n;
        true
    }
    fn ack(&self, n: usize) {
        let mut g = locked(&self.inflight);
        *g = g.saturating_sub(n);
        self.cv.notify_all();
    }
    fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        self.cv.notify_all();
    }
}

pub struct PtySession {
    flow: Arc<Flow>,
    master: Mutex<Box<dyn MasterPty + Send>>,
    writer: Mutex<Box<dyn Write + Send>>,
    // The child itself lives in its waiter thread; the killer is how we stop it.
    killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pid: Option<u32>,
}

#[derive(Default)]
pub struct PtyState(pub Mutex<HashMap<String, Arc<PtySession>>>);

fn locked<T: ?Sized>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl PtySession {
    fn write(&self, data: &[u8]) -> Result<(), String> {
        locked(&self.writer).write_all(data).map_err(|e| e.to_string())
    }
    fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        locked(&self.master).resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 }).map_err(|e| e.to_string())
    }
    fn kill(&self) {
        self.flow.close();
        let _ = locked(&self.killer).kill();
    }
}

impl PtyState {
    fn get(&self, id: &str) -> Result<Arc<PtySession>, String> {
        locked(&self.0).get(id).cloned().ok_or_else(|| "no such pty".to_string())
    }
}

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

/// A PowerShell single-quoted string. PowerShell also reads the typographic quotes (U+2018/2019/201A/201B) as quote
/// characters, so a profile folder like `C:\Users\O’Brien` would end the string early: double those too.
fn ps_quote(s: &str) -> String {
    let mut out = String::from("'");
    for c in s.chars() {
        out.push(c);
        if matches!(c, '\'' | '\u{2018}' | '\u{2019}' | '\u{201A}' | '\u{201B}') {
            out.push(c);
        }
    }
    out.push('\'');
    out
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
                cmd.args(["-NoExit", "-Command", &format!(". {}", ps_quote(&script.to_string_lossy()))]);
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
    let (mut reader, writer) = match (pair.master.try_clone_reader(), pair.master.take_writer()) {
        (Ok(r), Ok(w)) => (r, w),
        (r, w) => {
            let _ = child.kill(); // don't leave a shell running that nothing can talk to
            return Err(r.err().or(w.err()).map(|e| e.to_string()).unwrap_or_default());
        }
    };

    let flow = Flow::new();
    state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(id.clone(), Arc::new(PtySession { flow: flow.clone(), master: Mutex::new(pair.master), writer: Mutex::new(writer), killer: Mutex::new(killer), pid }));

    // Reader: forward raw bytes (never String — that would split multibyte UTF-8).
    let (rid, rapp) = (id.clone(), app.clone());
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if !flow.reserve(n) {
                        break;
                    }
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
    state.get(&id)?.write(data.as_bytes())
}

/// The page has finished drawing `bytes` of this session's output: the reader may send more.
#[tauri::command]
pub fn pty_ack(state: State<PtyState>, id: String, bytes: usize) {
    if let Ok(s) = state.get(&id) {
        s.flow.ack(bytes);
    }
}

#[tauri::command]
pub fn pty_resize(state: State<PtyState>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    state.get(&id)?.resize(cols, rows)
}

#[tauri::command]
pub fn pty_kill(state: State<PtyState>, id: String) {
    let session = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&id);
    if let Some(s) = session {
        s.kill();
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
    for (_, s) in sessions {
        s.kill();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct FakeMaster;
    impl MasterPty for FakeMaster {
        fn resize(&self, _: PtySize) -> Result<(), anyhow::Error> { Ok(()) }
        fn get_size(&self) -> Result<PtySize, anyhow::Error> { Ok(PtySize::default()) }
        fn try_clone_reader(&self) -> Result<Box<dyn Read + Send>, anyhow::Error> { Ok(Box::new(std::io::empty())) }
        fn take_writer(&self) -> Result<Box<dyn Write + Send>, anyhow::Error> { Ok(Box::new(std::io::sink())) }
    }
    #[derive(Debug)]
    struct FakeKiller(Arc<std::sync::atomic::AtomicBool>);
    impl ChildKiller for FakeKiller {
        fn kill(&mut self) -> std::io::Result<()> { self.0.store(true, std::sync::atomic::Ordering::SeqCst); Ok(()) }
        fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> { Box::new(FakeKiller(self.0.clone())) }
    }
    /// A writer that blocks until released (a shell that stopped reading its input), else records what it got.
    struct StuckWriter(Arc<(Mutex<bool>, std::sync::Condvar)>, Arc<Mutex<Vec<u8>>>);
    impl Write for StuckWriter {
        fn write(&mut self, b: &[u8]) -> std::io::Result<usize> {
            let (m, cv) = &*self.0;
            let mut open = m.lock().unwrap();
            while !*open { open = cv.wait(open).unwrap(); }
            self.1.lock().unwrap().extend_from_slice(b);
            Ok(b.len())
        }
        fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
    }

    #[test]
    fn a_stuck_write_blocks_neither_other_sessions_nor_its_own_kill_and_resize() {
        let gate = Arc::new((Mutex::new(false), std::sync::Condvar::new()));
        let got = Arc::new(Mutex::new(Vec::new()));
        let killed = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let mk = |w: Box<dyn Write + Send>| Arc::new(PtySession { flow: Flow::new(), master: Mutex::new(Box::new(FakeMaster)), writer: Mutex::new(w), killer: Mutex::new(Box::new(FakeKiller(killed.clone()))), pid: None });
        let state = PtyState::default();
        state.0.lock().unwrap().insert("stuck".into(), mk(Box::new(StuckWriter(gate.clone(), got.clone()))));
        state.0.lock().unwrap().insert("other".into(), mk(Box::new(Vec::new())));
        let s = state.get("stuck").unwrap();
        let t = std::thread::spawn(move || s.write(b"a")); // blocks inside the writer
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(state.get("other").unwrap().write(b"x").is_ok());
        state.get("stuck").unwrap().resize(80, 24).unwrap();
        state.get("stuck").unwrap().kill();
        assert!(killed.load(std::sync::atomic::Ordering::SeqCst));
        // release: writes to one session keep their order
        *gate.0.lock().unwrap() = true;
        gate.1.notify_all();
        t.join().unwrap().unwrap();
        state.get("stuck").unwrap().write(b"b").unwrap();
        state.get("stuck").unwrap().write(b"c").unwrap();
        assert_eq!(&*got.lock().unwrap(), b"abc");
        assert!(state.get("nope").is_err());
    }

    #[test]
    fn output_waits_for_the_page_and_a_kill_releases_it() {
        let flow = Flow::new();
        assert!(flow.reserve(WINDOW)); // within the window
        assert!(flow.reserve(1)); // exactly at it: one more chunk may still go (the window is a soft limit)
        let f2 = flow.clone();
        let (tx, rx) = std::sync::mpsc::channel();
        let t = std::thread::spawn(move || { let r = f2.reserve(10); tx.send(r).unwrap(); });
        assert!(rx.recv_timeout(std::time::Duration::from_millis(400)).is_err(), "must wait while the page is behind");
        flow.ack(WINDOW); // the page caught up
        assert_eq!(rx.recv_timeout(std::time::Duration::from_secs(2)), Ok(true));
        t.join().unwrap();
        // over the window again, then closed (the tab was closed): no hang
        assert!(flow.reserve(WINDOW * 2));
        let f3 = flow.clone();
        let t = std::thread::spawn(move || f3.reserve(1));
        std::thread::sleep(std::time::Duration::from_millis(100));
        flow.close();
        assert!(!t.join().unwrap());
        flow.ack(usize::MAX); // never underflows
    }

    #[test]
    fn cmd_prompt_reports_the_folder_and_keeps_the_users_prompt() {
        assert_eq!(cmd_prompt(None), "$e]9;9;\"$P\"$e\\$P$G");
        assert_eq!(cmd_prompt(Some("$T $P$G".into())), "$e]9;9;\"$P\"$e\\$T $P$G");
        assert_eq!(cmd_prompt(Some(String::new())), "$e]9;9;\"$P\"$e\\$P$G");
    }

    #[test]
    fn powershell_quotes_survive_typographic_apostrophes() {
        assert_eq!(ps_quote("C:\\x\\a.ps1"), "'C:\\x\\a.ps1'");
        assert_eq!(ps_quote("C:\\O'Brien"), "'C:\\O''Brien'");
        assert_eq!(ps_quote("C:\\O\u{2019}Brien"), "'C:\\O\u{2019}\u{2019}Brien'");
    }
}
