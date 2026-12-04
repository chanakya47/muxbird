use std::fs;
use std::path::{Path, PathBuf};

/// Current branch of the repo containing `cwd`, without running git.
/// Detached HEAD → first 7 chars of the hash. No repo → None.
pub fn branch(cwd: &Path) -> Option<String> {
    let git_dir = find_git_dir(cwd)?;
    let head = fs::read_to_string(git_dir.join("HEAD")).ok()?;
    let head = head.trim();
    match head.strip_prefix("ref: refs/heads/") {
        Some(name) => Some(name.to_string()),
        None => head.get(..7).map(str::to_string),
    }
}

fn find_git_dir(start: &Path) -> Option<PathBuf> {
    for dir in start.ancestors() {
        let dot_git = dir.join(".git");
        if dot_git.is_dir() {
            return Some(dot_git);
        }
        if dot_git.is_file() {
            // worktrees/submodules: ".git" is a file "gitdir: <path>", relative to `dir`
            let text = fs::read_to_string(&dot_git).ok()?;
            let target = text.trim().strip_prefix("gitdir:")?.trim();
            return Some(dir.join(target)); // join keeps absolute targets as-is
        }
    }
    None
}

#[tauri::command]
pub fn git_branch(cwd: String) -> Option<String> {
    branch(Path::new(&cwd))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("muxbird_git_{name}_{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn normal_branch_from_subfolder() {
        let d = temp("normal");
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::write(d.join(".git/HEAD"), "ref: refs/heads/feature/x\n").unwrap();
        fs::create_dir_all(d.join("src/deep")).unwrap();
        assert_eq!(branch(&d.join("src/deep")).as_deref(), Some("feature/x"));
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn detached_head() {
        let d = temp("detached");
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::write(d.join(".git/HEAD"), "0123456789abcdef0123456789abcdef01234567\n").unwrap();
        assert_eq!(branch(&d).as_deref(), Some("0123456"));
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn gitdir_file() {
        let d = temp("gitdir");
        fs::create_dir_all(d.join("real/worktrees/wt")).unwrap();
        fs::write(d.join("real/worktrees/wt/HEAD"), "ref: refs/heads/wt-branch\n").unwrap();
        fs::create_dir_all(d.join("wt")).unwrap();
        fs::write(d.join("wt/.git"), "gitdir: ../real/worktrees/wt\n").unwrap();
        assert_eq!(branch(&d.join("wt")).as_deref(), Some("wt-branch"));
        fs::remove_dir_all(&d).unwrap();
    }

    #[test]
    fn no_repo() {
        // a fresh temp folder; its ancestors (the temp dir) are not a repo on this machine
        let d = temp("none");
        assert_eq!(branch(&d), None);
        fs::remove_dir_all(&d).unwrap();
    }
}
