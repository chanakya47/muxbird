//! The app's local data folder: %LOCALAPPDATA%\Muxbird-data. It must never be the install folder
//! (%LOCALAPPDATA%\Muxbird): an uninstall or upgrade there could delete the user's browser logins.

use std::path::PathBuf;

pub fn root() -> Option<PathBuf> {
    crate::paths::local_dir()
}

/// `root()\name`, created if needed.
pub fn dir(name: &str) -> Option<PathBuf> {
    let d = root()?.join(name);
    std::fs::create_dir_all(&d).ok()?;
    Some(d)
}
