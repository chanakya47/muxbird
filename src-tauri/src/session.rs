// Session snapshot storage: %APPDATA%\Muxbird\session.json, written atomically (tmp + rename) with the
// previous good file kept as session.bak.json. A bad file is renamed session.corrupt-<time>.json and the
// .bak is tried; a file from a newer version is left alone. Never crashes on a bad file.
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

pub const SCHEMA_VERSION: u64 = 1;

fn session_dir() -> Result<PathBuf, String> {
    let dir = crate::paths::config_dir().ok_or_else(|| "APPDATA is not set".to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

#[derive(Debug, PartialEq)]
pub enum Invalid {
    Corrupt(String),
    TooNew(u64),
}

/// Valid JSON object with a supported `schemaVersion` and a `workspaces` array.
pub fn validate(text: &str) -> Result<Value, Invalid> {
    let v: Value = serde_json::from_str(crate::config::strip_bom(text)).map_err(|e| Invalid::Corrupt(e.to_string()))?;
    let version = v["schemaVersion"].as_u64().ok_or_else(|| Invalid::Corrupt("no schemaVersion".into()))?;
    if version > SCHEMA_VERSION {
        return Err(Invalid::TooNew(version));
    }
    if !v["workspaces"].is_array() {
        return Err(Invalid::Corrupt("no workspaces array".into()));
    }
    Ok(v)
}

/// Atomic save: write session.json.tmp, keep the current file as session.bak.json, rename tmp over it.
pub fn save_in(dir: &Path, json: &str) -> Result<(), String> {
    validate(json).map_err(|e| format!("refusing to save an invalid snapshot: {e:?}"))?;
    let main = dir.join("session.json");
    let tmp = dir.join("session.json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("write failed: {e}"))?;
    match validate(&fs::read_to_string(&main).unwrap_or_default()) {
        Ok(_) => {
            let _ = fs::copy(&main, dir.join("session.bak.json")); // the previous good snapshot
        }
        // written by a newer Muxbird (a downgrade): load left it alone, so the first save must not destroy it
        Err(Invalid::TooNew(v)) => {
            let _ = fs::copy(&main, dir.join(format!("session.v{v}.json")));
        }
        Err(Invalid::Corrupt(_)) => {}
    }
    fs::rename(&tmp, &main).map_err(|e| format!("rename failed: {e}"))
}

/// Loads the snapshot, falling back to the .bak. `warn` receives what happened.
pub fn load_from(dir: &Path, stamp: &str, warn: &mut dyn FnMut(String)) -> Option<String> {
    for name in ["session.json", "session.bak.json"] {
        let path = dir.join(name);
        // bytes, not read_to_string: a file that isn't valid UTF-8 (saved as UTF-16 by an editor, a damaged disk) must be
        // kept as session.corrupt-..., not skipped and then overwritten by the next save
        let Ok(bytes) = fs::read(&path) else { continue };
        let text = String::from_utf8_lossy(&bytes).into_owned();
        match validate(&text) {
            Ok(_) => return Some(text),
            Err(Invalid::TooNew(v)) => {
                // written by a newer Muxbird: keep it untouched and start fresh
                warn(format!("{name} has schemaVersion {v} (this build supports {SCHEMA_VERSION}); starting fresh"));
                return None;
            }
            Err(Invalid::Corrupt(why)) => {
                let kept = dir.join(format!("session.corrupt-{stamp}{}.json", if name == "session.json" { "" } else { "-bak" }));
                let _ = fs::rename(&path, &kept);
                warn(format!("{name} is not a valid session ({why}); kept as {}", kept.display()));
            }
        }
    }
    None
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
fn local_stamp() -> String {
    let mut t = SystemTime::default();
    unsafe { GetLocalTime(&mut t) };
    format!("{:04}{:02}{:02}-{:02}{:02}{:02}", t.year, t.month, t.day, t.hour, t.minute, t.second)
}

/// yyyy-MM-dd HH:mm:ss local time (for the log file).
pub fn local_time_string() -> String {
    let mut t = SystemTime::default();
    unsafe { GetLocalTime(&mut t) };
    format!("{:04}-{:02}-{:02} {:02}:{:02}:{:02}", t.year, t.month, t.day, t.hour, t.minute, t.second)
}

#[tauri::command]
pub fn session_save(json: String) -> Result<(), String> {
    save_in(&session_dir()?, &json)
}

#[tauri::command]
pub fn session_load() -> Option<String> {
    let dir = session_dir().ok()?;
    load_from(&dir, &local_stamp(), &mut |w| crate::log::warn(&format!("session: {w}")))
}

/// `mb restore-session --export PATH [--force]`
#[tauri::command]
pub fn session_export(path: String, json: String, force: bool) -> Result<(), String> {
    validate(&json).map_err(|e| format!("invalid snapshot: {e:?}"))?;
    if Path::new(&path).exists() && !force {
        return Err(format!("{path} already exists (use --force to overwrite)"));
    }
    fs::write(&path, json).map_err(|e| format!("can't write {path}: {e}"))
}

/// `mb restore-session --from PATH` (the caller treats it as untrusted)
#[tauri::command]
pub fn session_read(path: String) -> Result<String, String> {
    let text = fs::read_to_string(&path).map_err(|e| format!("can't read {path}: {e}"))?;
    match validate(&text) {
        Ok(_) => Ok(text),
        Err(Invalid::TooNew(v)) => Err(format!("{path} has schemaVersion {v}; this build supports {SCHEMA_VERSION}")),
        Err(Invalid::Corrupt(why)) => Err(format!("{path} is not a valid session: {why}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("muxbird_session_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }
    const A: &str = r#"{"schemaVersion":1,"workspaces":[{"name":"A"}]}"#;
    const B: &str = r#"{"schemaVersion":1,"workspaces":[{"name":"B"}]}"#;

    #[test]
    fn atomic_save_keeps_previous_as_bak() {
        let d = temp("save");
        save_in(&d, A).unwrap();
        assert!(!d.join("session.bak.json").exists());
        save_in(&d, B).unwrap();
        assert_eq!(fs::read_to_string(d.join("session.json")).unwrap(), B);
        assert_eq!(fs::read_to_string(d.join("session.bak.json")).unwrap(), A);
        assert!(!d.join("session.json.tmp").exists());
        assert!(save_in(&d, "{not json").is_err());
        assert_eq!(fs::read_to_string(d.join("session.json")).unwrap(), B); // untouched
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn corrupt_file_falls_back_to_bak() {
        let d = temp("corrupt");
        fs::write(d.join("session.json"), "{oops").unwrap();
        fs::write(d.join("session.bak.json"), A).unwrap();
        let mut warnings = vec![];
        assert_eq!(load_from(&d, "20260101-000000", &mut |w| warnings.push(w)).as_deref(), Some(A));
        assert!(d.join("session.corrupt-20260101-000000.json").exists());
        assert!(!d.join("session.json").exists());
        assert_eq!(warnings.len(), 1);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn a_file_that_is_not_utf8_is_kept_not_overwritten() {
        let d = temp("utf8");
        fs::write(d.join("session.json"), [0xff, 0xfe, b'{', 0, b'}', 0]).unwrap(); // UTF-16 with a BOM
        let mut warnings = vec![];
        assert_eq!(load_from(&d, "T", &mut |w| warnings.push(w)), None);
        assert!(d.join("session.corrupt-T.json").exists());
        assert_eq!(fs::read(d.join("session.corrupt-T.json")).unwrap(), [0xff, 0xfe, b'{', 0, b'}', 0]);
        assert_eq!(warnings.len(), 1);
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn corrupt_everything_starts_fresh() {
        let d = temp("fresh");
        fs::write(d.join("session.json"), r#"{"schemaVersion":1}"#).unwrap(); // no workspaces
        fs::write(d.join("session.bak.json"), "garbage").unwrap();
        assert_eq!(load_from(&d, "T", &mut |_| {}), None);
        assert!(d.join("session.corrupt-T.json").exists());
        assert!(d.join("session.corrupt-T-bak.json").exists());
        assert_eq!(load_from(&d, "T2", &mut |_| {}), None); // nothing left, no crash
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn newer_version_is_kept_and_ignored() {
        let d = temp("newer");
        let newer = r#"{"schemaVersion":2,"workspaces":[]}"#;
        fs::write(d.join("session.json"), newer).unwrap();
        let mut warnings = vec![];
        assert_eq!(load_from(&d, "T", &mut |w| warnings.push(w)), None);
        assert_eq!(fs::read_to_string(d.join("session.json")).unwrap(), newer); // left alone
        assert!(warnings[0].contains("schemaVersion 2"));
        // Run 23: the first save after that used to overwrite the newer file; it is kept next to it now
        save_in(&d, A).unwrap();
        assert_eq!(fs::read_to_string(d.join("session.v2.json")).unwrap(), newer);
        assert_eq!(fs::read_to_string(d.join("session.json")).unwrap(), A);
        fs::remove_dir_all(&d).unwrap();
    }
}
