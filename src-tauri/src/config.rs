// muxbird.json lives at %APPDATA%\Muxbird\muxbird.json. Rust only reads and writes it; the frontend
// (src/config.ts) owns parsing, defaults and the template.
use std::path::PathBuf;
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter};
use tauri_plugin_opener::OpenerExt;

pub fn path() -> Result<PathBuf, String> {
    let dir = crate::paths::config_dir().ok_or_else(|| "APPDATA is not set".to_string())?;
    Ok(dir.join("muxbird.json"))
}

#[tauri::command]
pub fn config_path() -> Result<String, String> {
    Ok(path()?.to_string_lossy().into_owned())
}

/// A UTF-8 byte-order mark (PowerShell 5 `Set-Content -Encoding utf8`, some editors write one): not part of the text.
pub fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

/// The file's text (without a BOM), or None if it doesn't exist yet.
#[tauri::command]
pub fn config_read() -> Result<Option<String>, String> {
    match std::fs::read_to_string(path()?) {
        Ok(t) => Ok(Some(strip_bom(&t).to_string())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

/// Writes the template only if there is no file yet (never overwrites the user's settings).
#[tauri::command]
pub fn config_init(text: String) -> Result<String, String> {
    let p = path()?;
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    match std::fs::OpenOptions::new().write(true).create_new(true).open(&p) {
        Ok(mut f) => std::io::Write::write_all(&mut f, text.as_bytes()).map_err(|e| e.to_string())?,
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.to_string()),
    }
    Ok(p.to_string_lossy().into_owned())
}

/// Reads a theme source for terminal.theme (the UI parses it). Returns JSON `{"path", "text"}`.
/// kind: "ghostty" (its config), "ghostty-theme:<name>" (`<ghostty config dir>\themes\<name>`), "windows-terminal".
#[tauri::command]
pub fn theme_read(kind: String) -> Result<String, String> {
    let env = |k: &str| std::env::var(k).map(PathBuf::from).ok();
    let ghostty = || {
        let mut c = Vec::new();
        if let Some(a) = env("APPDATA") {
            c.extend([a.join("ghostty").join("config"), a.join("ghostty").join("config.ghostty")]);
        }
        if let Some(h) = env("USERPROFILE") {
            c.extend([h.join(".config").join("ghostty").join("config"), h.join(".config").join("ghostty").join("config.ghostty")]);
        }
        c
    };
    let candidates: Vec<PathBuf> = if kind == "ghostty" {
        ghostty()
    } else if let Some(name) = kind.strip_prefix("ghostty-theme:") {
        if name.is_empty() || name.contains(['/', '\\']) || name.contains("..") {
            return Err(format!("bad Ghostty theme name {name:?}"));
        }
        ghostty().iter().filter(|p| p.is_file()).filter_map(|p| p.parent()).map(|d| d.join("themes").join(name)).collect()
    } else if kind == "windows-terminal" {
        let l = env("LOCALAPPDATA").unwrap_or_default();
        vec![
            l.join(r"Packages\Microsoft.WindowsTerminal_8wekyb3d8bbwe\LocalState\settings.json"),
            l.join(r"Packages\Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe\LocalState\settings.json"),
            l.join(r"Microsoft\Windows Terminal\settings.json"),
        ]
    } else {
        return Err(format!("unknown theme kind {kind:?}"));
    };
    let found = candidates.iter().find(|p| p.is_file()).ok_or_else(|| {
        let tried: Vec<String> = candidates.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        format!("not found (looked in: {})", tried.join(", "))
    })?;
    let text = std::fs::read_to_string(found).map_err(|e| format!("{}: {e}", found.display()))?;
    Ok(serde_json::json!({ "path": found.to_string_lossy(), "text": strip_bom(&text) }).to_string())
}

/// app.defaultWorkspacePath: does that folder exist?
#[tauri::command]
pub fn path_is_dir(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
}

/// Opens muxbird.json in the default app for .json files, or Notepad when .json has none (Windows would
/// otherwise ask "How do you want to open this file?"). The frontend creates the file from the template first.
/// Writes muxbird.json (the settings screen / welcome screen): atomically (temp file + rename), and only if the
/// file still holds `expected` (the text the edit was made on), so a change made meanwhile in an editor is never
/// overwritten. `expected` = None means "the file must not exist yet".
#[tauri::command]
pub fn config_write(text: String, expected: Option<String>) -> Result<(), String> {
    write_if_unchanged(&path()?, &text, expected.as_deref())
}

pub fn write_if_unchanged(p: &std::path::Path, text: &str, expected: Option<&str>) -> Result<(), String> {
    let current = match std::fs::read_to_string(p) {
        Ok(t) => Some(strip_bom(&t).to_string()), // config_read hands out the text without it, so compare like with like
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(e) => return Err(e.to_string()),
    };
    if current.as_deref() != expected {
        return Err("muxbird.json changed on disk meanwhile; nothing was written (try again)".into());
    }
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("json.tmp");
    std::fs::write(&tmp, text).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, p).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn config_open(app: AppHandle) -> Result<(), String> {
    let with = if has_default_app(".json") { None } else { Some("notepad.exe") };
    app.opener().open_path(path()?.to_string_lossy(), with).map_err(|e| e.to_string())
}

fn has_default_app(ext: &str) -> bool {
    use windows::Win32::UI::Shell::{AssocQueryStringW, ASSOCF_NONE, ASSOCSTR_EXECUTABLE};
    let mut len = 0u32;
    unsafe {
        AssocQueryStringW(ASSOCF_NONE, ASSOCSTR_EXECUTABLE, &windows::core::HSTRING::from(ext), windows::core::w!("open"), None, &mut len)
    }
    .is_ok()
}

/// Polls the file's modified time every 2s (no file-watcher crate in the tree) and emits `config-changed`
/// 300ms after a change, so an editor that writes in several steps has finished.
pub fn start_watch(app: AppHandle) {
    std::thread::spawn(move || {
        let mtime = || path().ok().and_then(|p| std::fs::metadata(p).ok()).and_then(|m| m.modified().ok());
        let mut last: Option<SystemTime> = mtime();
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let now = mtime();
            if now != last {
                std::thread::sleep(Duration::from_millis(300));
                last = mtime();
                if last.is_some() {
                    let _ = app.emit("config-changed", ());
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bom_is_not_part_of_the_text() {
        assert_eq!(strip_bom("\u{feff}{}"), "{}");
        assert_eq!(strip_bom("{}"), "{}");
        let p = std::env::temp_dir().join(format!("mb-bom-test-{}", std::process::id())).join("muxbird.json");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, "\u{feff}{\"a\":1}").unwrap();
        write_if_unchanged(&p, "{\"a\":2}", Some("{\"a\":1}")).unwrap(); // the settings screen's text has no BOM
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "{\"a\":2}");
        assert!(crate::session::validate("\u{feff}{\"schemaVersion\":1,\"workspaces\":[]}").is_ok());
        let _ = std::fs::remove_dir_all(p.parent().unwrap());
    }

    #[test]
    fn writes_only_over_the_expected_text() {
        let d = std::env::temp_dir().join(format!("mb-config-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        let p = d.join("muxbird.json");
        write_if_unchanged(&p, "// a\n{}", None).unwrap(); // new file
        assert!(write_if_unchanged(&p, "x", None).is_err()); // exists now
        assert!(write_if_unchanged(&p, "x", Some("something else")).is_err()); // edited meanwhile
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "// a\n{}");
        write_if_unchanged(&p, "// b\n{}", Some("// a\n{}")).unwrap();
        assert_eq!(std::fs::read_to_string(&p).unwrap(), "// b\n{}");
        assert!(!p.with_extension("json.tmp").exists());
        let _ = std::fs::remove_dir_all(&d);
    }
}
