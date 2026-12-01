//! The app's local data folder: %LOCALAPPDATA%\Muxbird-data. It must never be the install folder
//! (%LOCALAPPDATA%\Muxbird): an uninstall or upgrade there could delete the user's browser logins.
//!
//! First start after the rename from svs_cmux: the user's svs_cmux data is COPIED into Muxbird's folders,
//! verified, and the old folders are left exactly as they were (the user deletes them when they want).

use std::path::{Path, PathBuf};

pub fn root() -> Option<PathBuf> {
    crate::paths::local_dir()
}

/// `root()\name`, created if needed.
pub fn dir(name: &str) -> Option<PathBuf> {
    let d = root()?.join(name);
    std::fs::create_dir_all(&d).ok()?;
    Some(d)
}

pub const MARKER: &str = "migrated-from-svs_cmux.txt";

/// Runs before anything else creates Muxbird's folders. Returns what happened (for the log).
pub fn migrate_svs_cmux() -> Vec<String> {
    if crate::paths::is_portable() {
        return vec![]; // a portable copy never reads (or writes) the PC's AppData
    }
    let env = |k: &str| std::env::var_os(k).map(PathBuf::from);
    let (Some(appdata), Some(local)) = (env("APPDATA"), env("LOCALAPPDATA")) else { return vec![] };
    migrate_from_svs(&appdata, &local, &crate::session::local_time_string())
}

/// Roaming: session.json, session.bak.json, svs_cmux.json → muxbird.json, and the window state (kept by the
/// window-state plugin under the old identifier). Local: the whole svs_cmux-data folder (browser profile, logs,
/// shell). Each part runs only while its Muxbird folder doesn't exist yet, so nothing is migrated twice. A part
/// that fails is removed again (it's only our copy) and retried on the next start.
pub fn migrate_from_svs(appdata: &Path, local: &Path, stamp: &str) -> Vec<String> {
    let mut log = Vec::new();
    let (old, new) = (appdata.join("svs_cmux"), appdata.join("Muxbird"));
    if old.is_dir() && !new.exists() {
        match copy_roaming(&old, &new, stamp) {
            Ok(n) => log.push(format!("copied {n} svs_cmux settings/session files to {}", new.display())),
            Err(e) => {
                let _ = std::fs::remove_dir_all(&new);
                log.push(format!("copying svs_cmux's settings failed ({e}); will retry next start"));
            }
        }
        let (ws_old, ws_new) = (appdata.join(r"com.svs.cmux\.window-state.json"), appdata.join(r"com.muxbird.app\.window-state.json"));
        if ws_old.is_file() && !ws_new.exists() {
            let ok = ws_new.parent().is_some_and(|p| std::fs::create_dir_all(p).is_ok()) && std::fs::copy(&ws_old, &ws_new).is_ok();
            log.push(if ok { "copied the window position".into() } else { "copying the window position failed".into() });
        }
    }
    let (old, new) = (local.join("svs_cmux-data"), local.join("Muxbird-data"));
    if old.is_dir() && !new.exists() {
        let tmp = local.join("Muxbird-data.migrating");
        let _ = std::fs::remove_dir_all(&tmp);
        let result = copy_dir(&old, &tmp)
            .map_err(|e| e.to_string())
            .and_then(|_| {
                let (a, b) = (summary(&old).map_err(|e| e.to_string())?, summary(&tmp).map_err(|e| e.to_string())?);
                if a == b { Ok(a.len()) } else { Err(format!("copy didn't verify ({} vs {} files)", a.len(), b.len())) }
            })
            .and_then(|n| std::fs::rename(&tmp, &new).map(|_| n).map_err(|e| e.to_string()));
        match result {
            Ok(n) => log.push(format!("copied svs_cmux's browser profile, logs and shell files ({n} files) to {}", new.display())),
            Err(e) => {
                let _ = std::fs::remove_dir_all(&tmp);
                // e.g. a locked file while the old app runs: Muxbird starts without them and retries next start
                log.push(format!("copying svs_cmux's local data failed ({e}); will retry next start"));
            }
        }
    }
    log
}

fn copy_roaming(old: &Path, new: &Path, stamp: &str) -> Result<usize, String> {
    std::fs::create_dir_all(new).map_err(|e| e.to_string())?;
    let mut n = 0;
    for (from, to, json) in [("session.json", "session.json", true), ("session.bak.json", "session.bak.json", true), ("svs_cmux.json", "muxbird.json", false)] {
        let src = old.join(from);
        if !src.is_file() {
            continue;
        }
        let dst = new.join(to);
        std::fs::copy(&src, &dst).map_err(|e| format!("{from}: {e}"))?;
        let (a, b) = (std::fs::read(&src).map_err(|e| e.to_string())?, std::fs::read(&dst).map_err(|e| e.to_string())?);
        if a != b {
            return Err(format!("{to} didn't verify"));
        }
        // the session must still be valid JSON (the config is JSONC: the byte comparison above is its check)
        if json && serde_json::from_slice::<serde_json::Value>(&b).is_err() {
            return Err(format!("{to} isn't valid JSON"));
        }
        n += 1;
    }
    std::fs::write(new.join(MARKER), format!("Copied from {} on {stamp}. The old folder was left as it was.\n", old.display()))
        .map_err(|e| e.to_string())?;
    Ok(n)
}

fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(from)? {
        let e = e?;
        let target = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            copy_dir(&e.path(), &target)?;
        } else {
            std::fs::copy(e.path(), target)?;
        }
    }
    Ok(())
}

/// Sorted (relative path, size) of every file below `dir`.
fn summary(dir: &Path) -> std::io::Result<Vec<(PathBuf, u64)>> {
    fn walk(base: &Path, d: &Path, out: &mut Vec<(PathBuf, u64)>) -> std::io::Result<()> {
        for e in std::fs::read_dir(d)? {
            let e = e?;
            if e.file_type()?.is_dir() {
                walk(base, &e.path(), out)?;
            } else {
                out.push((e.path().strip_prefix(base).unwrap_or(&e.path()).to_path_buf(), e.metadata()?.len()));
            }
        }
        Ok(())
    }
    let mut out = Vec::new();
    walk(dir, dir, &mut out)?;
    out.sort();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mb-migrate-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn old_layout(appdata: &Path, local: &Path) {
        std::fs::create_dir_all(appdata.join("svs_cmux")).unwrap();
        std::fs::write(appdata.join(r"svs_cmux\session.json"), br#"{"schemaVersion":1}"#).unwrap();
        std::fs::write(appdata.join(r"svs_cmux\svs_cmux.json"), b"// my settings\n{ \"app\": {}, }\n").unwrap();
        std::fs::create_dir_all(appdata.join("com.svs.cmux")).unwrap();
        std::fs::write(appdata.join(r"com.svs.cmux\.window-state.json"), b"{}").unwrap();
        std::fs::create_dir_all(local.join(r"svs_cmux-data\browser-profile\Default")).unwrap();
        std::fs::write(local.join(r"svs_cmux-data\browser-profile\Default\Cookies"), b"cookie").unwrap();
        std::fs::create_dir_all(local.join(r"svs_cmux-data\logs")).unwrap();
        std::fs::write(local.join(r"svs_cmux-data\logs\svs_cmux.log"), b"x").unwrap();
    }

    #[test]
    fn copies_everything_and_keeps_the_old_folders() {
        let (appdata, local) = (tmp("roam"), tmp("local"));
        old_layout(&appdata, &local);
        let log = migrate_from_svs(&appdata, &local, "2026-11-30");
        assert_eq!(log.len(), 3, "{log:?}");
        assert_eq!(std::fs::read(appdata.join(r"Muxbird\muxbird.json")).unwrap(), b"// my settings\n{ \"app\": {}, }\n");
        assert!(appdata.join(r"Muxbird\session.json").is_file() && appdata.join(r"Muxbird").join(MARKER).is_file());
        assert!(appdata.join(r"com.muxbird.app\.window-state.json").is_file());
        assert_eq!(std::fs::read(local.join(r"Muxbird-data\browser-profile\Default\Cookies")).unwrap(), b"cookie");
        // copy, never move: the old folders are untouched
        assert!(appdata.join(r"svs_cmux\svs_cmux.json").is_file() && appdata.join(r"svs_cmux\session.json").is_file());
        assert!(local.join(r"svs_cmux-data\browser-profile\Default\Cookies").is_file());
        assert!(!local.join("Muxbird-data.migrating").exists());
        // second start: nothing happens
        std::fs::write(appdata.join(r"Muxbird\muxbird.json"), b"changed in Muxbird").unwrap();
        assert!(migrate_from_svs(&appdata, &local, "later").is_empty());
        assert_eq!(std::fs::read(appdata.join(r"Muxbird\muxbird.json")).unwrap(), b"changed in Muxbird");
        let _ = (std::fs::remove_dir_all(&appdata), std::fs::remove_dir_all(&local));
    }

    #[test]
    fn nothing_to_migrate_is_a_no_op() {
        let (appdata, local) = (tmp("roam2"), tmp("local2"));
        assert!(migrate_from_svs(&appdata, &local, "x").is_empty());
        assert!(!appdata.join("Muxbird").exists() && !local.join("Muxbird-data").exists());
        let _ = (std::fs::remove_dir_all(&appdata), std::fs::remove_dir_all(&local));
    }

    #[test]
    fn a_broken_session_is_not_copied_halfway() {
        let (appdata, local) = (tmp("roam3"), tmp("local3"));
        std::fs::create_dir_all(appdata.join("svs_cmux")).unwrap();
        std::fs::write(appdata.join(r"svs_cmux\session.json"), b"{ not json").unwrap();
        let log = migrate_from_svs(&appdata, &local, "x");
        assert!(log[0].contains("failed"), "{log:?}");
        assert!(!appdata.join("Muxbird").exists()); // retried next start
        assert!(appdata.join(r"svs_cmux\session.json").is_file());
        let _ = (std::fs::remove_dir_all(&appdata), std::fs::remove_dir_all(&local));
    }
}
