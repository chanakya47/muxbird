// 1.9.0 storage: named session snapshots (%APPDATA%\Muxbird\snapshots\<name>.json), the agent activity log
// (%LOCALAPPDATA%\Muxbird-data\activity\<date>.jsonl, local only) and the small file/git checks Dispatch needs.
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::os::windows::process::CommandExt;

const NO_WINDOW: u32 = 0x0800_0000;

// ------------------------------------------------------------------------------------------------ snapshots

/// A snapshot name is a file name: no separators or characters Windows refuses, no reserved device names.
pub fn valid_name(n: &str) -> bool {
    let t = n.trim();
    let bad = |c: char| c.is_control() || "<>:\"/\\|?*".contains(c);
    let stem = t.split('.').next().unwrap_or("").to_ascii_uppercase();
    let reserved = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
    n == t && !t.is_empty() && t.chars().count() <= 60 && !t.chars().any(bad) && !t.ends_with('.') && !reserved
}

fn snap_dir() -> Result<PathBuf, String> {
    let d = crate::paths::config_dir().ok_or("APPDATA is not set")?.join("snapshots");
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

fn snap_path(dir: &Path, name: &str) -> Result<PathBuf, String> {
    if !valid_name(name) {
        return Err("the name can't be empty, can't contain \\ / : * ? \" < > |, and is at most 60 characters".into());
    }
    Ok(dir.join(format!("{name}.json")))
}

#[derive(Serialize, Debug, PartialEq)]
pub struct SnapInfo {
    pub name: String,
    pub saved_at: String,
    pub workspaces: usize,
    pub machine: String,
}

/// The computer that saved a snapshot: only "made on this PC" snapshots resume their agents without asking.
fn machine() -> String {
    std::env::var("COMPUTERNAME").unwrap_or_default()
}

pub fn save_snapshot_in(dir: &Path, name: &str, json: &str) -> Result<(), String> {
    let path = snap_path(dir, name)?;
    let mut v = crate::session::validate(json).map_err(|e| format!("not a valid session: {e:?}"))?;
    v["machine"] = Value::String(machine());
    let tmp = dir.join(format!("{name}.json.tmp"));
    fs::write(&tmp, serde_json::to_string(&v).map_err(|e| e.to_string())?).map_err(|e| format!("write failed: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("rename failed: {e}"))
}

pub fn list_snapshots_in(dir: &Path) -> Vec<SnapInfo> {
    let mut out: Vec<SnapInfo> = fs::read_dir(dir).into_iter().flatten().flatten().filter_map(|e| {
        let p = e.path();
        let name = p.file_name()?.to_str()?.strip_suffix(".json")?.to_string();
        if !valid_name(&name) { return None; }
        let v = crate::session::validate(&fs::read_to_string(&p).ok()?).ok()?; // corrupt or newer files are skipped
        Some(SnapInfo { name, saved_at: v["savedAt"].as_str().unwrap_or("").into(), workspaces: v["workspaces"].as_array().map_or(0, Vec::len), machine: v["machine"].as_str().unwrap_or("").into() })
    }).collect();
    out.sort_by(|a, b| b.saved_at.cmp(&a.saved_at));
    out
}

#[tauri::command]
pub fn snapshot_save(name: String, json: String, overwrite: bool) -> Result<(), String> {
    let d = snap_dir()?;
    if !overwrite && snap_path(&d, &name)?.exists() {
        return Err(format!("a snapshot called {name} already exists"));
    }
    save_snapshot_in(&d, &name, &json)
}

#[tauri::command]
pub fn snapshot_list() -> Vec<SnapInfo> {
    snap_dir().map(|d| list_snapshots_in(&d)).unwrap_or_default()
}

/// The snapshot's text and whether this PC made it.
#[tauri::command]
pub fn snapshot_read(name: String) -> Result<(String, bool), String> {
    let p = snap_path(&snap_dir()?, &name)?;
    let text = fs::read_to_string(&p).map_err(|_| format!("no snapshot called {name}"))?;
    let v = crate::session::validate(&text).map_err(|e| format!("{name} is not a usable snapshot: {e:?}"))?;
    let mine = !machine().is_empty() && v["machine"].as_str() == Some(machine().as_str());
    Ok((text, mine))
}

#[tauri::command]
pub fn snapshot_delete(name: String) -> Result<(), String> {
    let p = snap_path(&snap_dir()?, &name)?;
    fs::remove_file(&p).map_err(|_| format!("no snapshot called {name}"))
}

#[tauri::command]
pub fn snapshot_rename(from: String, to: String) -> Result<(), String> {
    rename_snapshot_in(&snap_dir()?, &from, &to)
}

pub fn rename_snapshot_in(d: &Path, from: &str, to: &str) -> Result<(), String> {
    let (a, b) = (snap_path(d, from)?, snap_path(d, to)?);
    if !a.exists() { return Err(format!("no snapshot called {from}")); }
    // a change of letter case only (work -> Work) is the same file on Windows: a rename, not a clash
    if b.exists() && !from.eq_ignore_ascii_case(to) { return Err(format!("a snapshot called {to} already exists")); }
    fs::rename(&a, &b).map_err(|e| e.to_string())
}

// ------------------------------------------------------------------------------------------------ activity log

fn valid_day(d: &str) -> bool {
    d.len() == 10 && d.bytes().enumerate().all(|(i, c)| if i == 4 || i == 7 { c == b'-' } else { c.is_ascii_digit() })
}

fn activity_dir() -> Result<PathBuf, String> {
    let d = crate::paths::local_dir().ok_or("LOCALAPPDATA is not set")?.join("activity");
    fs::create_dir_all(&d).map_err(|e| e.to_string())?;
    Ok(d)
}

pub fn append_in(dir: &Path, day: &str, line: &str) -> Result<(), String> {
    if !valid_day(day) { return Err("bad day".into()); }
    if line.len() > 4000 || line.contains(['\n', '\r']) { return Err("bad line".into()); }
    let mut f = fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("{day}.jsonl"))).map_err(|e| e.to_string())?;
    writeln!(f, "{line}").map_err(|e| e.to_string())
}

/// Days that have a file, newest first.
pub fn days_in(dir: &Path) -> Vec<String> {
    let mut v: Vec<String> = fs::read_dir(dir).into_iter().flatten().flatten()
        .filter_map(|e| e.file_name().to_str()?.strip_suffix(".jsonl").map(String::from)).filter(|d| valid_day(d)).collect();
    v.sort_by(|a, b| b.cmp(a));
    v
}

/// Deletes every day but the newest `keep` ones.
pub fn prune_in(dir: &Path, keep: usize) -> usize {
    let old: Vec<String> = days_in(dir).into_iter().skip(keep.max(1)).collect();
    old.iter().filter(|d| fs::remove_file(dir.join(format!("{d}.jsonl"))).is_ok()).count()
}

#[tauri::command]
pub fn activity_append(day: String, line: String) -> Result<(), String> {
    append_in(&activity_dir()?, &day, &line)
}

/// One day's lines (a bad or missing file = nothing; very large files: the last 5000 lines).
#[tauri::command]
pub fn activity_read(day: String) -> Vec<String> {
    if !valid_day(&day) { return vec![]; }
    let Ok(d) = activity_dir() else { return vec![] };
    let text = fs::read_to_string(d.join(format!("{day}.jsonl"))).unwrap_or_default();
    let lines: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
    lines[lines.len().saturating_sub(5000)..].iter().map(|s| s.to_string()).collect()
}

#[tauri::command]
pub fn activity_days(keep: usize) -> Vec<String> {
    let Ok(d) = activity_dir() else { return vec![] };
    prune_in(&d, keep);
    days_in(&d)
}

// ------------------------------------------------------------------------------------------------ dispatch helpers

/// "Study for the exam" → "study-for-the-exam" (ASCII, at most 24 characters, never empty).
pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    for c in s.chars() {
        if c.is_ascii_alphanumeric() { out.push(c.to_ascii_lowercase()); } else if !out.ends_with('-') && !out.is_empty() { out.push('-'); }
    }
    let t: String = out.trim_end_matches('-').chars().take(24).collect();
    let t = t.trim_end_matches('-').to_string();
    if t.is_empty() { "goal".into() } else { t }
}

/// `<cwd>\dispatch\<slug>\<part>.md` for each part, the folder created; an existing file is never reused (`-2`, `-3`…).
pub fn result_files(cwd: &Path, slug: &str, parts: &[String]) -> Result<Vec<String>, String> {
    let dir = cwd.join("dispatch").join(slug);
    fs::create_dir_all(&dir).map_err(|e| format!("can't create {}: {e}", dir.display()))?;
    let mut out: Vec<String> = Vec::new();
    for p in parts {
        let base = slugify(p);
        let mut n = 1;
        let path = loop {
            let name = if n == 1 { format!("{base}.md") } else { format!("{base}-{n}.md") };
            let f = dir.join(name);
            if !f.exists() && !out.iter().any(|o| Path::new(o) == f) { break f; }
            n += 1;
        };
        out.push(path.display().to_string());
    }
    Ok(out)
}

#[tauri::command]
pub fn dispatch_files(cwd: String, slug: String, parts: Vec<String>) -> Result<Vec<String>, String> {
    if !Path::new(&cwd).is_dir() { return Err(format!("{cwd} isn't a folder")); }
    result_files(Path::new(&cwd), &slugify(&slug), &parts)
}

#[tauri::command]
pub fn dispatch_slug(goal: String) -> String {
    slugify(&goal)
}

/// Is a part's result there? A non-empty file, or (code) a branch with commits the base doesn't have.
#[tauri::command]
pub fn dispatch_result(file: Option<String>, root: Option<String>, branch: Option<String>, base: Option<String>) -> bool {
    if let Some(f) = file { return fs::metadata(&f).is_ok_and(|m| m.is_file() && m.len() > 0); }
    let (Some(root), Some(branch), Some(base)) = (root, branch, base) else { return false };
    if branch.starts_with('-') || base.starts_with('-') { return false; }
    Command::new("git").arg("-C").arg(&root).args(["rev-list", "--count", &format!("{base}..{branch}")]).creation_flags(NO_WINDOW).output()
        .ok().filter(|o| o.status.success()).and_then(|o| String::from_utf8_lossy(&o.stdout).trim().parse::<u32>().ok()).is_some_and(|n| n > 0)
}

static PLANNER_CANCEL: AtomicBool = AtomicBool::new(false);
static PLANNER_PID: Mutex<Option<u32>> = Mutex::new(None);

pub const PLAN_INSTRUCTION: &str = "Split this goal into 2 to 8 independent parts that can be done in parallel by separate agents. Reply with ONLY a JSON array of objects {\"title\": \"...\", \"instruction\": \"...\"}, no other text.\n\nGoal: ";

/// The simple Dispatch box's planner prompt: exactly `n` parts and a short shared plan every agent gets.
pub fn plan_prompt(goal: &str, n: usize, parts: &[String]) -> String {
    let keep = if parts.is_empty() { String::new() } else { format!("The user already named the parts; keep them as they are (same order): {}.\n", parts.join(" | ")) };
    format!("Several coding agents will work on this goal at the same time, each on its own part. Split the goal into exactly {n} part{} that can be done in parallel.\n{keep}Also write a short shared plan every agent will read: the file names, element ids, function names and interfaces the parts must agree on, and who does what. Plain words, no more than 12 lines.\nReply with ONLY a JSON object, no other text: {{\"plan\": \"...\", \"parts\": [{{\"title\": \"2-5 words\", \"instruction\": \"what this agent does\"}}]}}\n\nGoal: {goal}", if n == 1 { "" } else { "s" })
}

/// "Suggest parts": a hidden one-shot `claude -p` with no tools (`--tools ""`), the goal on stdin. Returns Claude's
/// reply text; the frontend parses and validates it. Cancel with `dispatch_plan_cancel`; 60 s at most.
#[tauri::command]
pub async fn dispatch_plan(goal: String, model: String, n: Option<usize>, parts: Option<Vec<String>>) -> Result<String, String> {
    if goal.trim().is_empty() || goal.len() > 8000 { return Err("the goal is empty or too long".into()); }
    let prompt = match n.filter(|n| (1..=8).contains(n)) {
        None => format!("{PLAN_INSTRUCTION}{goal}"),
        Some(n) => plan_prompt(&goal, n, &parts.unwrap_or_default()),
    };
    if !model.chars().all(|c| c.is_ascii_alphanumeric() || "-._[]".contains(c)) || model.len() > 60 { return Err("bad model name".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        PLANNER_CANCEL.store(false, Ordering::SeqCst);
        let mut cmd = Command::new(find_on_path("claude").unwrap_or_else(|| PathBuf::from("claude")));
        cmd.args(["-p", "--output-format", "json", "--tools", ""]).creation_flags(NO_WINDOW)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if !model.is_empty() { cmd.args(["--model", &model]); }
        let mut child = cmd.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "Claude Code isn't installed (or not on PATH)".to_string() } else { e.to_string() })?;
        *PLANNER_PID.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(child.id());
        if let Some(mut si) = child.stdin.take() { let _ = si.write_all(prompt.as_bytes()); }
        let mut out = child.stdout.take().ok_or("no output")?;
        let mut err = child.stderr.take().ok_or("no output")?;
        let (o, e) = (std::thread::spawn(move || { let mut s = String::new(); let _ = std::io::Read::read_to_string(&mut out, &mut s); s }),
                      std::thread::spawn(move || { let mut s = String::new(); let _ = std::io::Read::read_to_string(&mut err, &mut s); s }));
        let start = std::time::Instant::now();
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break Some(s); }
            if PLANNER_CANCEL.load(Ordering::SeqCst) || start.elapsed().as_secs() > 60 { kill_tree(child.id()); let _ = child.kill(); let _ = child.wait(); break None; }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        *PLANNER_PID.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        let (o, e) = (o.join().unwrap_or_default(), e.join().unwrap_or_default());
        match status {
            None if PLANNER_CANCEL.load(Ordering::SeqCst) => Err("cancelled".into()),
            None => Err("the planner took longer than a minute".into()),
            Some(s) if s.success() => Ok(o),
            Some(_) => Err(format!("the planner failed: {}", e.trim().chars().take(300).collect::<String>())),
        }
    }).await.map_err(|e| e.to_string())?
}

/// The first `<name>.exe/.cmd/.bat` on PATH (npm installs agents as .cmd shims, which a bare `Command::new("claude")` doesn't find).
pub fn find_in(name: &str, dirs: &[PathBuf]) -> Option<PathBuf> {
    dirs.iter().find_map(|d| ["exe", "cmd", "bat"].iter().map(|e| d.join(format!("{name}.{e}"))).find(|p| p.is_file()))
}
fn find_on_path(name: &str) -> Option<PathBuf> {
    find_in(name, &std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default())
}

/// Ends a process and everything it started (a .cmd shim runs node as a child; killing only the shim leaves node holding the pipes).
fn kill_tree(pid: u32) {
    let _ = Command::new("taskkill").args(["/PID", &pid.to_string(), "/T", "/F"]).creation_flags(NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
}

#[tauri::command]
pub fn dispatch_plan_cancel() {
    PLANNER_CANCEL.store(true, Ordering::SeqCst);
}

// ------------------------------------------------------------------------------------------------ 1.10.0: repo state, combine, model lists

fn run_git(dir: &Path, args: &[&str]) -> Option<(bool, String, String)> {
    let o = Command::new("git").arg("-C").arg(dir).args(args).env("GIT_TERMINAL_PROMPT", "0").creation_flags(NO_WINDOW).output().ok()?;
    Some((o.status.success(), String::from_utf8_lossy(&o.stdout).trim_end().to_string(), String::from_utf8_lossy(&o.stderr).trim().to_string()))
}

/// "ok" = the folder itself is a git repo with a commit; "nocommits" = its own repo, nothing committed yet; "parent" = the folder
/// is inside some other repo (never used: 1.9.0 found a folder above the workspace this way); "none" = no repo at all.
pub fn classify_repo(cwd: &str, top: Option<&str>, has_commit: bool) -> &'static str {
    let norm = |p: &str| p.trim_start_matches(r"\\?\").replace('/', "\\").trim_end_matches('\\').to_ascii_lowercase();
    match top {
        None => "none",
        Some(t) if norm(t) != norm(cwd) => "parent",
        Some(_) if !has_commit => "nocommits",
        Some(_) => "ok",
    }
}

#[derive(Serialize)]
pub struct RepoState { pub state: String, pub root: String }

#[tauri::command(async)]
pub fn git_state(cwd: String) -> RepoState {
    let dir = Path::new(&cwd);
    let canon = |p: &str| fs::canonicalize(p.replace('/', "\\")).map(|p| p.display().to_string()).unwrap_or_else(|_| p.to_string());
    let top = run_git(dir, &["rev-parse", "--show-toplevel"]).filter(|r| r.0).map(|r| canon(&r.1));
    let has_commit = run_git(dir, &["rev-parse", "--verify", "--quiet", "HEAD"]).is_some_and(|r| r.0);
    RepoState { state: classify_repo(&canon(&cwd), top.as_deref(), has_commit).into(), root: top.unwrap_or_default() }
}

/// "Make this folder a git project" / "Make the first commit": `git init` (if there is no repo) + `git add -A` + `git commit`.
/// Refuses a drive root or the user's home folder (it would commit everything in them).
/// More files than this and `git add -A` would take minutes: refuse (counted without following links, skipping .git).
const MAKE_REPO_MAX_FILES: usize = 20_000;

pub fn too_many_files(dir: &Path, max: usize) -> bool {
    let mut n = 0usize;
    let mut todo = vec![dir.to_path_buf()];
    while let Some(d) = todo.pop() {
        let Ok(rd) = fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            if e.file_name() == ".git" { continue; }
            n += 1;
            if n > max { return true; }
            if e.file_type().is_ok_and(|t| t.is_dir()) { todo.push(e.path()); }
        }
    }
    false
}

#[tauri::command]
pub async fn git_make_repo(cwd: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || make_repo(cwd)).await.map_err(|e| e.to_string())?
}

fn make_repo(cwd: String) -> Result<String, String> {
    let dir = fs::canonicalize(&cwd).map_err(|e| e.to_string())?;
    let home = std::env::var("USERPROFILE").ok().and_then(|h| fs::canonicalize(h).ok());
    if dir.components().count() <= 2 || home.as_ref() == Some(&dir) { return Err("this folder is too big to make into a project (a drive or your home folder). Open a project folder instead.".into()); }
    if too_many_files(&dir, MAKE_REPO_MAX_FILES) { return Err("this folder has a lot of files (over 20,000), so Muxbird won't turn it into a project. Open the actual project folder instead.".into()); }
    let st = git_state(cwd.clone()).state;
    // "parent": this folder gets its OWN repo (git init here); the other project is never read, changed or used
    if st == "ok" { return Ok("already a git project".into()); }
    if st == "none" || st == "parent" { let r = run_git(&dir, &["init", "-q"]).ok_or("git isn't installed (or not on PATH)")?; if !r.0 { return Err(r.2); } }
    let r = run_git(&dir, &["add", "-A"]).ok_or("git isn't installed")?; if !r.0 { return Err(r.2); }
    let named = run_git(&dir, &["config", "user.email"]).is_some_and(|r| r.0 && !r.1.is_empty());
    let mut args = vec![]; if !named { args.extend(["-c", "user.name=Muxbird", "-c", "user.email=muxbird@localhost"]); }
    args.extend(["commit", "-q", "--allow-empty", "-m", "First commit"]);
    let r = run_git(&dir, &args).ok_or("git isn't installed")?;
    if !r.0 { return Err(r.2); }
    crate::log::info(&format!("dispatch: first commit made in {}", dir.display()));
    Ok("done".into())
}

fn ref_ok(s: &str) -> bool { !s.is_empty() && !s.starts_with('-') && !s.contains(char::is_whitespace) }

/// Files a branch changed compared with the base (to say which parts touched the same file).
#[tauri::command(async)]
pub fn git_changed_files(root: String, base: String, branch: String) -> Vec<String> {
    if !ref_ok(&base) || !ref_ok(&branch) { return vec![]; }
    run_git(Path::new(&root), &["diff", "--name-only", &format!("{base}...{branch}")]).filter(|r| r.0).map(|r| r.1.lines().map(String::from).collect()).unwrap_or_default()
}

/// "Undo this combine": `git merge --abort` in the project folder.
#[tauri::command(async)]
pub fn git_merge_abort(root: String) -> Result<(), String> {
    match run_git(Path::new(&root), &["merge", "--abort"]) { Some((true, ..)) => Ok(()), Some((_, _, e)) => Err(e), None => Err("git isn't installed".into()) }
}

/// "Open the file" / "Open result": hands an existing absolute path (file or folder) to Explorer (its default app).
#[tauri::command]
pub fn open_path(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    let drive = path.len() > 2 && path.as_bytes()[1] == b':' && path.as_bytes()[0].is_ascii_alphabetic(); // never a switch like /select
    if !drive || !p.exists() { return Err(format!("{path} doesn't exist")); }
    // a program or script from a repo must never run because the user clicked "Open the file": those are only shown in Explorer
    let mut c = Command::new("explorer.exe");
    if runnable(p) { c.arg(format!("/select,{}", p.display())); } else { c.arg(p); }
    c.creation_flags(NO_WINDOW).spawn().map(|_| ()).map_err(|e| e.to_string())
}

/// Would Explorer RUN this file when opening it (programs, scripts, shortcuts, installers)?
pub fn runnable(p: &Path) -> bool {
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    ["exe", "com", "scr", "pif", "bat", "cmd", "msi", "msp", "mst", "js", "jse", "vbs", "vbe", "ws", "wsf", "wsh", "wsc", "hta", "ps1", "ps1xml", "psm1", "psd1", "psc1", "lnk", "url", "jar", "reg", "cpl", "msc", "gadget", "inf", "scf", "appx", "appxbundle", "msix", "msixbundle", "appinstaller", "application", "chm", "hlp", "docm", "dotm", "xlsm", "xlam", "xlsb", "pptm", "ppam", "ppsm", "sldm", "accde", "mde", "diagcab", "settingcontent-ms", "library-ms", "dll", "sys", "ocx", "vb", "rgs", "xbap", "jnlp", "msh", "msh1", "msh2", "mshxml", "py", "pyw", "pyz", "sh", "bash", "rb", "pl", "lua"].contains(&ext.as_str())
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ModelOpt { pub id: String, pub label: String }

/// "opus" -> "Opus" (an alias gets a capital; full ids keep their own name). A settings.json `model` can be anything, even "".
pub fn model_label(m: &str) -> String {
    let mut c = m.chars();
    match c.next() {
        Some(f) if !m.contains('-') => f.to_uppercase().chain(c).collect(),
        _ => String::new(),
    }
}

fn opt(id: &str, label: &str) -> ModelOpt { ModelOpt { id: id.into(), label: if label.is_empty() { id.into() } else { label.into() } } }

fn cmd_lines(args: &[&str]) -> Vec<String> {
    // npm shims (agy, opencode) are .cmd files: run through cmd with fixed arguments; 25 s at most
    let Ok(mut child) = Command::new("cmd").arg("/C").args(args).creation_flags(NO_WINDOW).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn() else { return vec![] };
    let mut out = child.stdout.take();
    let t = std::thread::spawn(move || { let mut s = String::new(); if let Some(o) = out.as_mut() { let _ = std::io::Read::read_to_string(o, &mut s); } s });
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() { Ok(Some(_)) | Err(_) => break, Ok(None) => {} }
        if start.elapsed().as_secs() > 25 { kill_tree(child.id()); let _ = child.kill(); let _ = child.wait(); break; }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
    t.join().unwrap_or_default().lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect()
}

/// OpenCode lists every model of every provider; embeddings, speech and image models can't take a task, so they stay out of the picker.
pub fn chat_model(id: &str) -> bool { !["embedding", "whisper", "orpheus", "lyria", "prompt-guard", "safeguard", "-image", "-live", "tts", "translate", "deep-research"].iter().any(|w| id.contains(w)) }

pub fn safe_model(m: &str) -> bool { !m.is_empty() && m.len() <= 60 && m.chars().all(|c| c.is_ascii_alphanumeric() || "._-[]/:".contains(c)) }

/// The models an installed agent really offers, as the agent lists them ("default" is added by the UI).
/// Sources: Claude = `model` in ~/.claude/settings.json + its aliases (`claude --help`); Codex = `model` in config.toml +
/// ~/.codex/models_cache.json (listed ones, by priority); Antigravity = `agy models`; OpenCode = `opencode models`.
#[tauri::command]
pub async fn agent_models(agent: String) -> Result<Vec<ModelOpt>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let home = std::env::var("USERPROFILE").map(PathBuf::from).map_err(|_| "USERPROFILE is not set".to_string())?;
        let mut v: Vec<ModelOpt> = Vec::new();
        match agent.as_str() {
            "claude" => {
                if let Some(m) = fs::read_to_string(home.join(".claude").join("settings.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()).and_then(|j| j["model"].as_str().map(String::from)) { v.push(opt(&m, &model_label(&m))); }
                for (id, l) in [("fable", "Fable"), ("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"), ("claude-fable-5-2", ""), ("claude-opus-5-5", ""), ("claude-sonnet-5-5", ""), ("claude-haiku-5-5", "")] { v.push(opt(id, l)); }
            }
            "codex" => {
                let dir = home.join(".codex");
                if let Some(j) = fs::read_to_string(dir.join("models_cache.json")).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
                    let mut ms: Vec<(i64, String)> = j["models"].as_array().into_iter().flatten().filter(|m| m["visibility"] == "list").filter_map(|m| Some((m["priority"].as_i64().unwrap_or(999), m["slug"].as_str()?.to_string()))).collect();
                    ms.sort();
                    v.extend(ms.into_iter().map(|(_, s)| opt(&s, "")));
                }
                if let Some(m) = fs::read_to_string(dir.join("config.toml")).ok().and_then(|t| t.lines().find_map(|l| l.trim().strip_prefix("model").and_then(|r| r.trim_start().strip_prefix('=')).map(|r| r.trim().trim_matches('"').to_string()))) { if !m.is_empty() { v.insert(0, opt(&m, "")); } }
            }
            "agy" => for l in cmd_lines(&["agy", "models"]) { if let Some((id, label)) = l.split_once('\t') { if safe_model(id.trim()) { v.push(opt(id.trim(), label.trim())); } } },
            "opencode" => for l in cmd_lines(&["opencode", "models"]) { if safe_model(&l) && chat_model(&l) { v.push(opt(&l, &if l.ends_with("-free") { format!("{l} (free)") } else { String::new() })); } },
            _ => {}
        }
        let mut seen = std::collections::HashSet::new();
        v.retain(|m| safe_model(&m.id) && seen.insert(m.id.clone()));
        Ok(v)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_is_found_as_exe_or_npm_cmd_shim() {
        let d = std::env::temp_dir().join(format!("mbfind-{}", std::process::id()));
        let (a, b) = (d.join("a"), d.join("b"));
        fs::create_dir_all(&a).unwrap();
        fs::create_dir_all(&b).unwrap();
        fs::write(b.join("claude.cmd"), "@echo off").unwrap();
        assert_eq!(find_in("claude", &[a.clone(), b.clone()]), Some(b.join("claude.cmd")));
        fs::write(a.join("claude.exe"), "x").unwrap();
        assert_eq!(find_in("claude", &[a.clone(), b]), Some(a.join("claude.exe")));
        assert_eq!(find_in("nothing", &[a]), None);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn planner_prompt_asks_for_exactly_n_and_keeps_named_parts() {
        let p = plan_prompt("Make a timer", 3, &[]);
        assert!(p.contains("exactly 3 parts") && p.contains("Goal: Make a timer") && !p.contains("keep them"));
        let q = plan_prompt("g", 1, &["a".into(), "b".into()]);
        assert!(q.contains("exactly 1 part that") && q.contains("a | b"));
    }

    #[test]
    fn repo_state_never_uses_a_parent_repo() {
        assert_eq!(classify_repo(r"D:\Work\x", Some(r"D:\Work"), true), "parent");
        assert_eq!(classify_repo(r"D:\Work\x", None, false), "none");
        assert_eq!(classify_repo(r"D:\p", Some("D:/p"), false), "nocommits");
        assert_eq!(classify_repo(r"\\?\D:\p\", Some(r"d:\P"), true), "ok");
    }

    #[test]
    fn make_repo_in_a_plain_folder_and_not_in_a_child_of_a_repo() {
        let d = temp("mk");
        fs::write(d.join("a.txt"), "x").unwrap();
        assert_eq!(git_state(d.display().to_string()).state, "none");
        make_repo(d.display().to_string()).unwrap();
        assert_eq!(git_state(d.display().to_string()).state, "ok");
        let child = d.join("sub");
        fs::create_dir_all(&child).unwrap();
        assert_eq!(git_state(child.display().to_string()).state, "parent");
        make_repo(child.display().to_string()).unwrap(); // its own project now; the parent is untouched
        assert_eq!(git_state(child.display().to_string()).state, "ok");
        // a big folder is refused (a count over the limit), .git does not count
        let big = temp("mkbig");
        for i in 0..6 { fs::write(big.join(format!("f{i}.txt")), "x").unwrap(); }
        fs::create_dir_all(big.join(".git")).unwrap();
        fs::write(big.join(".git").join("x"), "x").unwrap();
        assert!(too_many_files(&big, 5) && !too_many_files(&big, 6));
        fs::remove_dir_all(&big).unwrap();
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn model_labels_never_panic() {
        // Run 23: `"model": ""` (or a first letter that isn't one byte) in ~/.claude/settings.json panicked the model list
        assert_eq!(model_label("opus"), "Opus");
        assert_eq!((model_label("claude-opus-5-5"), model_label("")), (String::new(), String::new()));
        assert_eq!(model_label("\u{e9}t\u{e9}"), "\u{c9}t\u{e9}");
        assert_eq!(model_label("\u{65e5}\u{672c}"), "\u{65e5}\u{672c}");
    }

    #[test]
    fn snapshot_rename_may_change_only_the_case() {
        let d = temp("rename");
        save_snapshot_in(&d, "work", S).unwrap();
        save_snapshot_in(&d, "other", S).unwrap();
        // the same file under another case counts as existing: that used to refuse "work" -> "Work"
        rename_snapshot_in(&d, "work", "Work").unwrap();
        assert!(list_snapshots_in(&d).iter().any(|s| s.name == "Work"));
        assert!(rename_snapshot_in(&d, "Work", "other").unwrap_err().contains("already exists"));
        assert!(rename_snapshot_in(&d, "nope", "x").is_err());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn model_names_are_command_safe() {
        for ok in ["gpt-6.2-sol", "opencode/big-pickle", "gemini-4-hydrogen-high", "a:b"] { assert!(safe_model(ok), "{ok}"); }
        for yes in ["D:/x/a.bat", "D:/x/RUN.EXE", "D:/x/a.JS", "D:/x/s.ps1", "D:/x/h.chm", "D:/x/m.docm", "D:/x/a.application", "D:/x/a.py"] { assert!(runnable(Path::new(yes)), "{yes}"); }
        for no in ["D:/x/index.html", "D:/x/README.md", "D:/x/app.css", "D:/x/noext"] { assert!(!runnable(Path::new(no)), "{no}"); }
        assert!(chat_model("opencode/big-pickle") && chat_model("google/gemini-4-hydrogen"));
        for nochat in ["google/gemini-embedding-2", "groq/whisper-large-v3", "google/lyria-3-pro-preview", "google/gemini-3-pro-image", "groq/meta-llama/llama-prompt-guard-2-22m"] { assert!(!chat_model(nochat), "{nochat}"); }
        for bad in ["", "a b", "a;b", "a&b", "a\"b", "-x y"] { assert!(!safe_model(bad), "{bad:?}"); }
    }

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("muxbird_records_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    const S: &str = r#"{"schemaVersion":1,"savedAt":"2026-12-06T10:00:00Z","workspaces":[{"name":"A"},{"name":"B"}]}"#;

    #[test]
    fn names_are_safe_file_names() {
        for ok in ["work", "Exam week 1", "a.b", "ünï"] { assert!(valid_name(ok), "{ok}"); }
        for bad in ["", " x", "x ", "a/b", "a\\b", "..", "a.", "con", "NUL.txt", "com1", "a:b", "a*", "x\u{0}y", &"a".repeat(61)] { assert!(!valid_name(bad), "{bad:?}"); }
    }

    #[test]
    fn snapshot_save_list_and_junk() {
        let d = temp("snap");
        save_snapshot_in(&d, "one", S).unwrap();
        assert!(save_snapshot_in(&d, "../evil", S).is_err());
        assert!(save_snapshot_in(&d, "bad", "{nope").is_err());
        assert!(save_snapshot_in(&d, "new", r#"{"schemaVersion":9,"workspaces":[]}"#).is_err());
        fs::write(d.join("junk.json"), "garbage").unwrap();
        fs::write(d.join("con.json"), S).unwrap(); // a reserved name: ignored
        let l = list_snapshots_in(&d);
        assert_eq!(l.len(), 1);
        assert_eq!((l[0].name.as_str(), l[0].workspaces), ("one", 2));
        assert!(!d.join("one.json.tmp").exists());
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn activity_append_days_prune() {
        let d = temp("act");
        append_in(&d, "2026-12-06", r#"{"t":1}"#).unwrap();
        append_in(&d, "2026-12-06", r#"{"t":2}"#).unwrap();
        for day in ["2026-12-05", "2026-12-04", "2026-11-01"] { append_in(&d, day, "{}").unwrap(); }
        assert!(append_in(&d, "../x", "{}").is_err() && append_in(&d, "2026-12-06", "a\nb").is_err());
        assert_eq!(fs::read_to_string(d.join("2026-12-06.jsonl")).unwrap().lines().count(), 2);
        assert_eq!(days_in(&d)[0], "2026-12-06");
        assert_eq!(prune_in(&d, 2), 2);
        assert_eq!(days_in(&d), vec!["2026-12-06", "2026-12-05"]);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn slugs_and_result_files_never_overwrite() {
        assert_eq!(slugify("Study for the exam!"), "study-for-the-exam");
        assert_eq!(slugify("  ?? "), "goal");
        assert_eq!(slugify(&"x".repeat(40)).len(), 24);
        let d = temp("files");
        let parts = vec!["Maths".to_string(), "maths".to_string(), "Science".to_string()];
        let a = result_files(&d, "exam", &parts).unwrap();
        assert!(a[0].ends_with("maths.md") && a[1].ends_with("maths-2.md") && a[2].ends_with("science.md"));
        fs::write(&a[0], "x").unwrap();
        let b = result_files(&d, "exam", &["Maths".into()]).unwrap();
        assert!(b[0].ends_with("maths-2.md"));
        assert!(dispatch_result(Some(a[0].clone()), None, None, None));
        assert!(!dispatch_result(Some(a[2].clone()), None, None, None));
        fs::remove_dir_all(&d).unwrap();
    }
}
