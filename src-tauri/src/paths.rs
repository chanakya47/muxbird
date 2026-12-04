//! Where Muxbird keeps its data. Shared by muxbird.exe and mb.exe (`#[path]` include), std only.
//!
//! Installed (default): settings + session in `%APPDATA%\Muxbird`, browser profile + logs + shell scripts in
//! `%LOCALAPPDATA%\Muxbird-data`.
//! Portable: a file called `portable.txt` next to muxbird.exe switches everything to `<that folder>\data\`
//! (`config\` and `local\`), and nothing is written to AppData. The same folder can sit on a USB stick.
use std::path::PathBuf;

fn exe_dir() -> Option<PathBuf> {
    std::env::current_exe().ok()?.parent().map(PathBuf::from)
}

/// `<exe folder>\data` when `portable.txt` is next to the exe, else None.
pub fn portable_root() -> Option<PathBuf> {
    let dir = exe_dir()?;
    dir.join("portable.txt").is_file().then(|| dir.join("data"))
}

#[allow(dead_code)] // mb.exe only needs the paths; muxbird.exe also asks this
pub fn is_portable() -> bool {
    portable_root().is_some()
}

/// muxbird.json, session.json, the window position.
pub fn config_dir() -> Option<PathBuf> {
    match portable_root() {
        Some(p) => Some(p.join("config")),
        None => Some(PathBuf::from(std::env::var_os("APPDATA")?).join("Muxbird")),
    }
}

/// Browser profile, logs, shell integration scripts, WebView2 data.
pub fn local_dir() -> Option<PathBuf> {
    match portable_root() {
        Some(p) => Some(p.join("local")),
        None => Some(PathBuf::from(std::env::var_os("LOCALAPPDATA")?).join("Muxbird-data")),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn installed_paths_follow_appdata() {
        // the test binary has no portable.txt next to it
        assert!(!super::is_portable());
        if let (Some(c), Some(l)) = (super::config_dir(), super::local_dir()) {
            assert!(c.ends_with("Muxbird") && l.ends_with("Muxbird-data"));
        }
    }
}
