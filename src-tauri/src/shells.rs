//! Which shells this PC has (for the "+" menu, the palette, the welcome screen and settings), and what kind a
//! program is (for the shell integration in pty.rs). Found through PATH only, like a terminal would.

use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};

const NO_WINDOW: u32 = 0x0800_0000;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct ShellInfo {
    pub id: String,
    pub name: String,
    pub program: String,
    pub args: Vec<String>,
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Kind {
    PowerShell,
    Cmd,
    Bash,
    Wsl,
    Other,
}

/// The kind of shell a program is, from its file name.
pub fn kind(program: &str) -> Kind {
    let stem = Path::new(program).file_stem().map(|s| s.to_string_lossy().to_ascii_lowercase());
    match stem.as_deref() {
        Some("pwsh" | "powershell") => Kind::PowerShell,
        Some("cmd") => Kind::Cmd,
        Some("bash") => Kind::Bash,
        Some("wsl") => Kind::Wsl,
        _ => Kind::Other,
    }
}

/// The first match of `where <exe>` (searches PATH; None if not found).
pub fn where_first(exe: &str) -> Option<PathBuf> {
    let out = std::process::Command::new("where").arg(exe).creation_flags(NO_WINDOW).output().ok()?;
    if !out.status.success() {
        return None;
    }
    let first = String::from_utf8_lossy(&out.stdout).lines().next()?.trim().to_string();
    (!first.is_empty()).then(|| PathBuf::from(first))
}

/// Git for Windows' own `bin\bash.exe` (it sets up the Git Bash environment), found from git.exe on PATH.
fn git_bash() -> Option<PathBuf> {
    let git = where_first("git")?;
    git.ancestors().map(|d| d.join(r"bin\bash.exe")).find(|b| b.is_file())
}

/// WSL distributions from `wsl.exe -l -q` (UTF-16 output). Docker Desktop's internal ones are left out.
fn wsl_distros() -> Vec<String> {
    let Ok(out) = std::process::Command::new("wsl.exe").args(["-l", "-q"]).creation_flags(NO_WINDOW).output() else {
        return vec![];
    };
    if !out.status.success() {
        return vec![];
    }
    parse_wsl_list(&out.stdout)
}

pub fn parse_wsl_list(bytes: &[u8]) -> Vec<String> {
    let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&units)
        .lines()
        .map(|l| l.trim_matches(|c: char| c.is_whitespace() || c == '\0').to_string())
        .filter(|l| !l.is_empty() && !l.to_ascii_lowercase().starts_with("docker-desktop"))
        .collect()
}

#[tauri::command(async)]
pub fn shells_list() -> Vec<ShellInfo> {
    let shell = |id: &str, name: &str, program: String, args: Vec<String>| ShellInfo { id: id.into(), name: name.into(), program, args };
    let mut out = Vec::new();
    if let Some(p) = where_first("pwsh") {
        out.push(shell("pwsh", "PowerShell 7", p.to_string_lossy().into_owned(), vec![]));
    }
    out.push(shell("powershell", "Windows PowerShell", "powershell.exe".into(), vec![]));
    out.push(shell("cmd", "Command Prompt", "cmd.exe".into(), vec![]));
    if let Some(b) = git_bash() {
        out.push(shell("gitbash", "Git Bash", b.to_string_lossy().into_owned(), vec![]));
    }
    for d in wsl_distros() {
        out.push(ShellInfo { id: format!("wsl:{d}"), name: format!("WSL: {d}"), program: "wsl.exe".into(), args: vec!["-d".into(), d] });
    }
    out
}

/// `C:\Users\Zoë\x` → `/mnt/c/Users/Zoë/x` (WSL's default automount).
pub fn wsl_path(win: &Path) -> Option<String> {
    let s = win.to_string_lossy();
    let mut chars = s.chars();
    let drive = chars.next().filter(char::is_ascii_alphabetic)?.to_ascii_lowercase(); // else s[2..] could cut a character in two
    (chars.next()? == ':').then(|| format!("/mnt/{drive}{}", s[2..].replace('\\', "/")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(kind(r"C:\Program Files\PowerShell\7\pwsh.exe"), Kind::PowerShell);
        assert_eq!(kind("powershell.exe"), Kind::PowerShell);
        assert_eq!(kind("CMD.EXE"), Kind::Cmd);
        assert_eq!(kind(r"C:\Program Files\Git\bin\bash.exe"), Kind::Bash);
        assert_eq!(kind("wsl.exe"), Kind::Wsl);
        assert_eq!(kind("nu.exe"), Kind::Other);
    }

    #[test]
    fn wsl_list_and_paths() {
        let utf16 = |s: &str| s.encode_utf16().flat_map(|u| u.to_le_bytes()).collect::<Vec<u8>>();
        assert_eq!(parse_wsl_list(&utf16("Ubuntu\r\ndocker-desktop\r\nDebian\r\n\r\n")), vec!["Ubuntu", "Debian"]);
        assert!(parse_wsl_list(&[]).is_empty());
        assert_eq!(wsl_path(Path::new(r"C:\Users\Zoë Test\x.sh")).as_deref(), Some("/mnt/c/Users/Zoë Test/x.sh"));
        assert_eq!(wsl_path(Path::new("relative")), None);
        assert_eq!(wsl_path(Path::new("\u{65e5}:\\x")), None); // a multi-byte first character used to panic the slice
    }
}
