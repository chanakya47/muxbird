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
    let d = snap_dir()?;
    let (a, b) = (snap_path(&d, &from)?, snap_path(&d, &to)?);
    if !a.exists() { return Err(format!("no snapshot called {from}")); }
    if b.exists() { return Err(format!("a snapshot called {to} already exists")); }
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

/// "Suggest parts": a hidden one-shot `claude -p` with no tools (`--tools ""`), the goal on stdin. Returns Claude's
/// reply text; the frontend parses and validates it. Cancel with `dispatch_plan_cancel`; 120 s at most.
#[tauri::command]
pub async fn dispatch_plan(goal: String, model: String) -> Result<String, String> {
    if goal.trim().is_empty() || goal.len() > 8000 { return Err("the goal is empty or too long".into()); }
    if !model.chars().all(|c| c.is_ascii_alphanumeric() || "-._[]".contains(c)) || model.len() > 60 { return Err("bad model name".into()); }
    tauri::async_runtime::spawn_blocking(move || {
        PLANNER_CANCEL.store(false, Ordering::SeqCst);
        let mut cmd = Command::new("claude");
        cmd.args(["-p", "--output-format", "json", "--tools", ""]).creation_flags(NO_WINDOW)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        if !model.is_empty() { cmd.args(["--model", &model]); }
        let mut child = cmd.spawn().map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "Claude Code isn't installed (or not on PATH)".to_string() } else { e.to_string() })?;
        *PLANNER_PID.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(child.id());
        if let Some(mut si) = child.stdin.take() { let _ = si.write_all(format!("{PLAN_INSTRUCTION}{goal}").as_bytes()); }
        let mut out = child.stdout.take().ok_or("no output")?;
        let mut err = child.stderr.take().ok_or("no output")?;
        let (o, e) = (std::thread::spawn(move || { let mut s = String::new(); let _ = std::io::Read::read_to_string(&mut out, &mut s); s }),
                      std::thread::spawn(move || { let mut s = String::new(); let _ = std::io::Read::read_to_string(&mut err, &mut s); s }));
        let start = std::time::Instant::now();
        let status = loop {
            if let Some(s) = child.try_wait().map_err(|e| e.to_string())? { break Some(s); }
            if PLANNER_CANCEL.load(Ordering::SeqCst) || start.elapsed().as_secs() > 120 { let _ = child.kill(); let _ = child.wait(); break None; }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        *PLANNER_PID.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        let (o, e) = (o.join().unwrap_or_default(), e.join().unwrap_or_default());
        match status {
            None if PLANNER_CANCEL.load(Ordering::SeqCst) => Err("cancelled".into()),
            None => Err("the planner took longer than 2 minutes".into()),
            Some(s) if s.success() => Ok(o),
            Some(_) => Err(format!("the planner failed: {}", e.trim().chars().take(300).collect::<String>())),
        }
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn dispatch_plan_cancel() {
    PLANNER_CANCEL.store(true, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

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
