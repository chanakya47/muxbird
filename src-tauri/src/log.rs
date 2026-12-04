//! Error/warning log: %LOCALAPPDATA%\Muxbird-data\logs\muxbird.log, rotated at 1 MB, 3 files kept
//! (muxbird.log, .log.1, .log.2). Rust and the frontend (via `log_write`) both write here.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_BYTES: u64 = 1 << 20;
const KEEP: usize = 3;
static LOCK: Mutex<()> = Mutex::new(());

pub fn dir() -> Option<PathBuf> {
    crate::data::dir("logs")
}

/// Normal but notable events (why the app quit, …).
pub fn info(msg: &str) {
    write("INFO", msg);
}

pub fn warn(msg: &str) {
    write("WARN", msg);
}

pub fn error(msg: &str) {
    write("ERROR", msg);
}

fn write(level: &str, msg: &str) {
    eprintln!("Muxbird {level}: {msg}");
    if cfg!(test) {
        return; // unit tests must never write into the user's real data folder
    }
    if let Some(d) = dir() {
        append(&d, level, msg, MAX_BYTES);
    }
}

fn append(dir: &Path, level: &str, msg: &str, max: u64) {
    let _g = LOCK.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let file = dir.join("muxbird.log");
    if std::fs::metadata(&file).is_ok_and(|m| m.len() >= max) {
        for i in (1..KEEP).rev() {
            let from = if i == 1 { file.clone() } else { dir.join(format!("muxbird.log.{}", i - 1)) };
            let _ = std::fs::rename(from, dir.join(format!("muxbird.log.{i}")));
        }
    }
    let stamp = chrono_like_now();
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(f, "{stamp} {level} {}", msg.replace('\n', "\n    "));
    }
}

/// Local time as yyyy-MM-dd HH:mm:ss, via the session module's Windows clock (no date crate).
fn chrono_like_now() -> String {
    crate::session::local_time_string()
}

static APP: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// Lets a panic tell the UI (the "Something went wrong" banner). Called once at setup.
pub fn set_app(app: tauri::AppHandle) {
    let _ = APP.set(app);
}

/// Panics (in any thread) go to the log too, before the default handler runs, and to the UI's problem banner.
pub fn install_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        error(&format!("panic: {info}"));
        if let Some(app) = APP.get() {
            use tauri::Emitter;
            let _ = app.emit("app-problem", format!("{info}"));
        }
        default(info);
    }));
}

/// The text of a problem report: `mb diagnostics --report` (version, Windows, WebView2, the last 30 log lines;
/// the user's folder and name replaced by <user>). Nothing is sent anywhere: the UI copies or opens it.
#[tauri::command]
pub fn problem_report() -> Result<String, String> {
    use std::os::windows::process::CommandExt;
    let mb = crate::hooks::own_mb().filter(|p| p.is_file()).ok_or("mb.exe isn't next to muxbird.exe")?;
    let out = std::process::Command::new(&mb)
        .args(["diagnostics", "--report"])
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .output()
        .map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// The frontend's errors and warnings (window.onerror, unhandled rejections, failed invokes).
#[tauri::command]
pub fn log_write(level: String, message: String) {
    let level = if level == "error" { "ERROR" } else { "WARN" };
    let message: String = message.chars().take(4000).collect();
    write(level, &format!("[ui] {message}"));
}

/// Opens the log folder in Explorer (palette: "Open log folder").
#[tauri::command]
pub fn log_open(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let d = dir().ok_or("no log folder")?;
    app.opener().open_path(d.to_string_lossy(), None::<&str>).map_err(|e| e.to_string())
}

/// A warning logged once per run (the same unreadable file is met again on every refresh).
pub fn warn_once(message: &str) {
    static SEEN: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());
    let mut seen = SEEN.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    if seen.len() < 100 && !seen.iter().any(|m| m == message) {
        seen.push(message.to_string());
        warn(message);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rotates_and_keeps_three_files() {
        let d = std::env::temp_dir().join(format!("mb-log-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        for i in 0..200 {
            append(&d, "WARN", &format!("line {i} {}", "x".repeat(50)), 1000);
        }
        let mut names: Vec<_> = std::fs::read_dir(&d).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        names.sort();
        assert_eq!(names, ["muxbird.log", "muxbird.log.1", "muxbird.log.2"]);
        for n in &names {
            assert!(std::fs::metadata(d.join(n)).unwrap().len() < 1000 + 100);
        }
        assert!(std::fs::read_to_string(d.join("muxbird.log")).unwrap().contains("line 199"));
        let _ = std::fs::remove_dir_all(&d);
    }
}
