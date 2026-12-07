// `mb spawn`: N agents on N git worktrees, then review (diff) and merge one. Everything goes through the git CLI
// (it's a git workflow anyway), started without a console window. Nothing here resolves conflicts or stashes for
// the user: those are refused or reported with the command to run.
use serde::Serialize;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::Command;

const NO_WINDOW: u32 = 0x0800_0000;

struct Out {
    ok: bool,
    code: i32,
    stdout: String,
    stderr: String,
}

fn git(dir: &Path, args: &[&str]) -> Result<Out, String> {
    let o = Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .creation_flags(NO_WINDOW)
        .output()
        .map_err(|e| if e.kind() == std::io::ErrorKind::NotFound { "git isn't installed (or not on PATH)".to_string() } else { e.to_string() })?;
    Ok(Out { ok: o.status.success(), code: o.status.code().unwrap_or(-1), stdout: String::from_utf8_lossy(&o.stdout).into_owned(), stderr: String::from_utf8_lossy(&o.stderr).trim().to_string() })
}

fn git_ok(dir: &Path, args: &[&str]) -> Result<String, String> {
    let o = git(dir, args)?;
    if o.ok { Ok(o.stdout.trim_end().to_string()) } else { Err(format!("git {}: {}", args.join(" "), o.stderr)) }
}

#[tauri::command(async)]
pub fn git_available() -> bool {
    Command::new("git").arg("--version").creation_flags(NO_WINDOW).output().is_ok_and(|o| o.status.success())
}

pub fn valid_prefix(p: &str) -> bool {
    !p.is_empty() && p.len() <= 30 && p.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') && !p.starts_with(['.', '-']) && !p.contains("..")
}

#[derive(Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
pub struct Worktree {
    pub path: String,
    pub branch: String,
}

#[derive(Serialize, Debug)]
pub struct SpawnPlan {
    pub root: String,
    pub base: String,
    pub worktrees: Vec<Worktree>,
}

fn toplevel(cwd: &Path) -> Result<PathBuf, String> {
    let o = git(cwd, &["rev-parse", "--show-toplevel"])?;
    if !o.ok {
        return Err(format!("{} isn't inside a git repository", cwd.display()));
    }
    Ok(PathBuf::from(o.stdout.trim().replace('/', "\\")))
}

/// The worktree paths and branches for a spawn: `<parent>\<repo>-<prefix>-<i>` on `<prefix>/<i>`.
pub fn plan_paths(root: &Path, prefix: &str, n: usize) -> Vec<Worktree> {
    let repo = root.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "repo".into());
    let parent = root.parent().unwrap_or(root);
    (1..=n).map(|i| Worktree { path: parent.join(format!("{repo}-{prefix}-{i}")).display().to_string(), branch: format!("{prefix}/{i}") }).collect()
}

/// Creates the worktrees (all or none). Refuses outside a repo, with uncommitted changes, or if a branch/folder exists.
#[tauri::command(async)]
pub fn spawn_prepare(cwd: String, n: usize, prefix: String, base: Option<String>) -> Result<SpawnPlan, String> {
    if !(1..=8).contains(&n) {
        return Err("N must be 1 to 8".into());
    }
    if !valid_prefix(&prefix) {
        return Err("the name may only contain letters, digits, - _ . (max 30)".into());
    }
    let root = toplevel(Path::new(&cwd))?;
    let dirty = git_ok(&root, &["status", "--porcelain"])?;
    if !dirty.is_empty() {
        return Err(format!(
            "{} has uncommitted changes. Commit them first (git add -A, then git commit), then try again.",
            root.display()
        ));
    }
    let base = match base.filter(|b| !b.trim().is_empty()) {
        Some(b) => b,
        None => {
            let cur = git_ok(&root, &["branch", "--show-current"])?;
            if !git(&root, &["rev-parse", "--verify", "--quiet", "HEAD"])?.ok { return Err("This project has no commits yet. Make the first commit, then try again.".into()); }
            if cur.is_empty() { git_ok(&root, &["rev-parse", "HEAD"])? } else { cur }
        }
    };
    if base.starts_with('-') || !git(&root, &["rev-parse", "--verify", "--quiet", &format!("{base}^{{commit}}")])?.ok {
        return Err(format!("no branch or commit called {base}"));
    }
    let wts = plan_paths(&root, &prefix, n);
    for w in &wts {
        if git(&root, &["show-ref", "--verify", "--quiet", &format!("refs/heads/{}", w.branch)])?.ok {
            return Err(format!("the branch {} already exists (choose another name with --name)", w.branch));
        }
        if Path::new(&w.path).exists() {
            return Err(format!("{} already exists (choose another name with --name)", w.path));
        }
    }
    let mut made: Vec<&Worktree> = Vec::new();
    for w in &wts {
        if let Err(e) = git_ok(&root, &["worktree", "add", "-b", &w.branch, &w.path, &base]) {
            for m in made {
                let _ = git(&root, &["worktree", "remove", "--force", &m.path]);
                let _ = git(&root, &["branch", "-D", &m.branch]);
            }
            return Err(e);
        }
        made.push(w);
    }
    crate::log::info(&format!("mb spawn: {n} worktree(s) {prefix}/1..{n} from {base} in {}", root.display()));
    Ok(SpawnPlan { root: root.display().to_string(), base, worktrees: wts })
}

#[derive(Serialize)]
pub struct Group {
    pub prefix: String,
    pub worktrees: Vec<Worktree>,
}

#[derive(Serialize)]
pub struct Groups {
    pub root: String,
    pub current: String,
    pub groups: Vec<Group>,
}

/// `git worktree list --porcelain` → spawn groups: branches `<prefix>/<n>` in folders `<repo>-<prefix>-<n>`.
pub fn parse_groups(porcelain: &str) -> Vec<Group> {
    let mut groups: Vec<Group> = Vec::new();
    for block in porcelain.replace("\r\n", "\n").split("\n\n") {
        let path = block.lines().find_map(|l| l.strip_prefix("worktree ")).map(|p| p.replace('/', "\\"));
        let branch = block.lines().find_map(|l| l.strip_prefix("branch refs/heads/"));
        let (Some(path), Some(branch)) = (path, branch) else { continue };
        let Some((prefix, n)) = branch.rsplit_once('/') else { continue };
        if n.is_empty() || !n.chars().all(|c| c.is_ascii_digit()) || !path.ends_with(&format!("-{}-{n}", prefix)) {
            continue;
        }
        let w = Worktree { path, branch: branch.to_string() };
        match groups.iter_mut().find(|g| g.prefix == prefix) {
            Some(g) => g.worktrees.push(w),
            None => groups.push(Group { prefix: prefix.to_string(), worktrees: vec![w] }),
        }
    }
    for g in &mut groups {
        g.worktrees.sort_by_key(|w| w.branch.rsplit('/').next().and_then(|n| n.parse::<u32>().ok()).unwrap_or(0));
    }
    groups
}

/// The spawn groups of the repo `cwd` is in (also after a restart).
#[tauri::command(async)]
pub fn spawn_groups(cwd: String) -> Result<Groups, String> {
    let root = toplevel(Path::new(&cwd))?;
    // the main checkout, not a spawned worktree: the first entry of the list
    let list = git_ok(&root, &["-c", "core.quotepath=false", "worktree", "list", "--porcelain"])?;
    let main = list.lines().find_map(|l| l.strip_prefix("worktree ")).map(|p| PathBuf::from(p.replace('/', "\\"))).unwrap_or(root);
    let current = git_ok(&main, &["branch", "--show-current"]).unwrap_or_default();
    Ok(Groups { root: main.display().to_string(), current, groups: parse_groups(&list) })
}

#[derive(Serialize)]
pub struct FileStat {
    pub path: String,
    pub adds: u64,
    pub dels: u64,
    pub untracked: bool,
}

#[derive(Serialize)]
pub struct Diff {
    pub files: Vec<FileStat>,
    pub patch: String,
    pub truncated: bool,
    pub uncommitted: bool,
}

const MAX_PATCH: usize = 2 * 1024 * 1024;

/// What a worktree changed since it left `base` (its merge-base): commits + uncommitted + untracked files.
#[tauri::command(async)]
pub fn spawn_diff(worktree: String, base: String) -> Result<Diff, String> {
    let wt = Path::new(&worktree);
    if base.starts_with('-') {
        return Err("bad base".into());
    }
    let mb = git_ok(wt, &["merge-base", &base, "HEAD"])?;
    let mut files: Vec<FileStat> = git_ok(wt, &["-c", "core.quotepath=false", "diff", "--numstat", "--find-renames", &mb])?
        .lines()
        .filter_map(|l| {
            let mut p = l.splitn(3, '\t');
            let (a, d, path) = (p.next()?, p.next()?, p.next()?);
            Some(FileStat { path: path.to_string(), adds: a.parse().unwrap_or(0), dels: d.parse().unwrap_or(0), untracked: false })
        })
        .collect();
    let mut patch = git_ok(wt, &["-c", "core.quotepath=false", "diff", "--no-color", "--find-renames", &mb])?;
    let untracked = git_ok(wt, &["-c", "core.quotepath=false", "ls-files", "--others", "--exclude-standard"])?;
    let mut skipped = false;
    for f in untracked.lines().filter(|l| !l.is_empty()) {
        // too big to show (or the patch is already full): listed, never read into memory (run 23b Q4)
        if patch.len() > MAX_PATCH || std::fs::metadata(wt.join(f)).map_or(0, |m| m.len()) > MAX_PATCH as u64 {
            files.push(FileStat { path: f.to_string(), adds: 0, dels: 0, untracked: true });
            skipped = true;
            continue;
        }
        // a new file the agent didn't `git add`: shown like git would show it once added
        let o = git(wt, &["diff", "--no-color", "--no-index", "--", "/dev/null", f])?;
        let adds = o.stdout.lines().filter(|l| l.starts_with('+') && !l.starts_with("+++")).count() as u64;
        files.push(FileStat { path: f.to_string(), adds, dels: 0, untracked: true });
        patch.push('\n');
        patch.push_str(&o.stdout);
    }
    let uncommitted = !git_ok(wt, &["status", "--porcelain"])?.is_empty();
    let truncated = skipped || patch.len() > MAX_PATCH;
    if truncated {
        let mut cut = MAX_PATCH;
        while !patch.is_char_boundary(cut) {
            cut -= 1;
        }
        patch.truncate(cut);
    }
    Ok(Diff { files, patch, truncated, uncommitted })
}

#[derive(Serialize)]
pub struct MergeResult {
    pub commands: Vec<String>,
    pub done: bool,
    pub output: String,
    pub conflicts: Vec<String>,
}

fn q(s: &str) -> String {
    format!("\"{s}\"")
}

/// "Merge this one": commits the worktree's uncommitted work (if any) on its branch, then `git merge --no-ff` into
/// the base branch in the main checkout. `run = false` only returns the commands (shown before the user confirms).
#[tauri::command(async)]
pub fn spawn_merge(root: String, worktree: String, branch: String, base: String, run: bool) -> Result<MergeResult, String> {
    let (rootp, wt) = (Path::new(&root), Path::new(&worktree));
    for s in [&branch, &base] {
        if s.starts_with('-') || s.contains(char::is_whitespace) {
            return Err(format!("bad branch name {s}"));
        }
    }
    let current = git_ok(rootp, &["branch", "--show-current"])?;
    if current != base {
        return Err(format!("{root} has {} checked out, not {base}. Check out {base} there first (git switch {base}).", if current.is_empty() { "a detached HEAD".into() } else { current }));
    }
    if !git_ok(rootp, &["status", "--porcelain", "--untracked-files=no"])?.is_empty() {
        return Err(format!("{root} has uncommitted changes; commit them first, then try again"));
    }
    let dirty = !git_ok(wt, &["status", "--porcelain"])?.is_empty();
    let msg_commit = format!("{branch}: work from mb spawn");
    let msg_merge = format!("Merge {branch} (mb spawn)");
    let mut commands = Vec::new();
    if dirty {
        commands.push(format!("git -C {} add -A", q(&worktree)));
        commands.push(format!("git -C {} commit -m {}", q(&worktree), q(&msg_commit)));
    }
    commands.push(format!("git -C {} merge --no-ff {branch} -m {}", q(&root), q(&msg_merge)));
    if !run {
        return Ok(MergeResult { commands, done: false, output: String::new(), conflicts: vec![] });
    }
    let mut output = String::new();
    if dirty {
        git_ok(wt, &["add", "-A"])?;
        let c = git(wt, &["commit", "-m", &msg_commit])?;
        output += &c.stdout;
        if !c.ok {
            return Err(format!("committing in {worktree} failed: {}", c.stderr));
        }
    }
    let m = git(rootp, &["merge", "--no-ff", &branch, "-m", &msg_merge])?;
    output += &m.stdout;
    output += &m.stderr;
    if !m.ok {
        let conflicts: Vec<String> = git_ok(rootp, &["diff", "--name-only", "--diff-filter=U"]).unwrap_or_default().lines().map(String::from).collect();
        crate::log::warn(&format!("mb spawn merge of {branch} stopped (exit {}): {} conflict(s)", m.code, conflicts.len()));
        return Ok(MergeResult { commands, done: false, output, conflicts });
    }
    crate::log::info(&format!("mb spawn: merged {branch} into {base}"));
    Ok(MergeResult { commands, done: true, output, conflicts: vec![] })
}

/// "Clean up": removes these worktrees (with whatever is in them) and deletes their branches. A branch is only
/// deleted when its worktree is gone, so a failed removal (e.g. a program still using the folder) loses nothing.
#[tauri::command(async)]
pub fn spawn_cleanup(root: String, worktrees: Vec<Worktree>) -> Result<Vec<String>, String> {
    let rootp = Path::new(&root);
    let mut report = Vec::new();
    for w in &worktrees {
        let o = git(rootp, &["worktree", "remove", "--force", &w.path])?;
        // git may unregister the worktree and then fail to delete a busy folder: a retry finishes the folder itself
        let registered = git_ok(rootp, &["-c", "core.quotepath=false", "worktree", "list", "--porcelain"])?
            .lines()
            .filter_map(|l| l.strip_prefix("worktree "))
            .any(|p| p.replace('/', "\\").eq_ignore_ascii_case(&w.path.replace('/', "\\")));
        let gone = o.ok || (!registered && (!Path::new(&w.path).exists() || std::fs::remove_dir_all(&w.path).is_ok()));
        if !gone {
            report.push(format!("couldn't remove {} (is a program still using it?): {} — kept the branch {}", w.path, o.stderr, w.branch));
            continue;
        }
        report.push(format!("removed {}", w.path));
        if w.branch.starts_with('-') {
            continue;
        }
        let b = git(rootp, &["branch", "-D", &w.branch])?;
        report.push(if b.ok { format!("deleted branch {}", w.branch) } else { format!("couldn't delete {}: {}", w.branch, b.stderr) });
    }
    let _ = git(rootp, &["worktree", "prune"]);
    crate::log::info(&format!("mb spawn cleanup: {}", report.join("; ")));
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_paths_and_groups() {
        assert!(valid_prefix("spawn") && valid_prefix("fix-login_2"));
        for bad in ["", "a b", "x/y", "-x", ".x", "a..b", &"a".repeat(31)] {
            assert!(!valid_prefix(bad), "{bad}");
        }
        let w = plan_paths(Path::new(r"D:\code\app"), "try", 2);
        assert_eq!(w[1], Worktree { path: r"D:\code\app-try-2".into(), branch: "try/2".into() });
        let list = "worktree D:/code/app\nHEAD 1\nbranch refs/heads/main\n\nworktree D:/code/app-try-2\nHEAD 2\nbranch refs/heads/try/2\n\nworktree D:/code/app-try-1\nHEAD 3\nbranch refs/heads/try/1\n\nworktree D:/code/other\nHEAD 4\nbranch refs/heads/feature/1\n\nworktree D:/code/app-x-1\nHEAD 5\ndetached\n";
        let g = parse_groups(list);
        assert_eq!(g.len(), 1);
        assert_eq!(g[0].prefix, "try");
        assert_eq!(g[0].worktrees.iter().map(|w| w.branch.as_str()).collect::<Vec<_>>(), ["try/1", "try/2"]);
    }

    /// The whole flow on a throwaway repo: prepare → change files in both worktrees → diff → merge one → clean up.
    #[test]
    fn a_repo_without_commits_says_so_and_never_suggests_stash() {
        if !git_available() {
            return;
        }
        let repo = std::env::temp_dir().join(format!("mbspawn-nocommit-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&repo);
        std::fs::create_dir_all(&repo).unwrap();
        assert!(git(&repo, &["init", "-q", "-b", "main"]).unwrap().ok);
        let e = spawn_prepare(repo.display().to_string(), 2, "t".into(), None).unwrap_err();
        assert!(e.contains("no commits yet") && !e.contains("stash"), "{e}");
        std::fs::write(repo.join("a.txt"), "x").unwrap(); // untracked changes: the message still never suggests stash
        let e = spawn_prepare(repo.display().to_string(), 2, "t".into(), None).unwrap_err();
        assert!(!e.contains("stash"), "{e}");
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn spawn_diff_merge_cleanup_on_a_real_repo() {
        if !git_available() {
            return;
        }
        let base = std::env::temp_dir().join(format!("mbspawn-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();
        let g = |d: &Path, a: &[&str]| assert!(git(d, a).unwrap().ok, "git {a:?}");
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "t"]);
        std::fs::write(repo.join("README.md"), "hello\n").unwrap();
        g(&repo, &["add", "."]);
        g(&repo, &["commit", "-q", "-m", "init"]);
        // dirty tree → refused with the stash hint
        std::fs::write(repo.join("scratch.txt"), "x").unwrap();
        assert!(spawn_prepare(repo.display().to_string(), 2, "t".into(), None).unwrap_err().contains("uncommitted changes"));
        std::fs::remove_file(repo.join("scratch.txt")).unwrap();
        let plan = spawn_prepare(repo.display().to_string(), 2, "t".into(), None).unwrap();
        assert_eq!(plan.base, "main");
        // same name again → refused (branch exists)
        assert!(spawn_prepare(repo.display().to_string(), 1, "t".into(), None).is_err());
        let (w1, w2) = (&plan.worktrees[0], &plan.worktrees[1]);
        std::fs::write(Path::new(&w1.path).join("README.md"), "hello\none\n").unwrap();
        std::fs::write(Path::new(&w2.path).join("new.txt"), "two\n").unwrap();
        let d1 = spawn_diff(w1.path.clone(), "main".into()).unwrap();
        assert_eq!((d1.files.len(), d1.files[0].adds, d1.uncommitted), (1, 1, true));
        assert!(d1.patch.contains("+one"));
        let d2 = spawn_diff(w2.path.clone(), "main".into()).unwrap();
        assert!(d2.files[0].untracked && d2.patch.contains("+two"));
        // an untracked file bigger than the cap is listed but not read (Q4)
        std::fs::write(Path::new(&w2.path).join("huge.log"), vec![b'x'; MAX_PATCH + 1]).unwrap();
        let big = spawn_diff(w2.path.clone(), "main".into()).unwrap();
        assert!(big.truncated && big.files.iter().any(|f| f.path == "huge.log" && f.adds == 0) && !big.patch.contains("xxxxxxxx"));
        std::fs::remove_file(Path::new(&w2.path).join("huge.log")).unwrap();
        let groups = spawn_groups(w2.path.clone()).unwrap();
        assert_eq!((groups.groups.len(), groups.current.as_str()), (1, "main"));
        assert_eq!(groups.root.to_lowercase(), plan.root.to_lowercase());
        // dry run shows the commands; then merge for real
        let dry = spawn_merge(plan.root.clone(), w1.path.clone(), w1.branch.clone(), "main".into(), false).unwrap();
        assert_eq!(dry.commands.len(), 3);
        assert!(!dry.done);
        let m = spawn_merge(plan.root.clone(), w1.path.clone(), w1.branch.clone(), "main".into(), true).unwrap();
        assert!(m.done, "{}", m.output);
        assert_eq!(std::fs::read_to_string(repo.join("README.md")).unwrap().replace("\r\n", "\n"), "hello\none\n");
        // a process using the folder keeps it: the branch must survive that
        let hold = std::fs::File::open(Path::new(&w2.path).join("new.txt")).unwrap();
        let r = spawn_cleanup(plan.root.clone(), vec![w2.clone()]).unwrap();
        drop(hold);
        let r = if r[0].starts_with("couldn't") {
            assert!(git(&repo, &["show-ref", "--verify", "--quiet", "refs/heads/t/2"]).unwrap().ok, "branch kept");
            spawn_cleanup(plan.root.clone(), vec![w2.clone()]).unwrap() // the retry finishes the job
        } else {
            r
        };
        assert!(r.iter().all(|l| l.starts_with("removed") || l.starts_with("deleted")), "{r:?}");
        assert!(!Path::new(&w2.path).exists());
        let _ = git(&repo, &["worktree", "remove", "--force", &w1.path]);
        let _ = std::fs::remove_dir_all(&base);
    }

    /// Run 23: a non-English folder or file name came back as git's quoted octal ("caf\303\251") in the file list and
    /// the worktree list, so the groups were not found and the Review list showed garbage.
    #[test]
    fn non_english_names_are_not_quoted() {
        if !git_available() {
            return;
        }
        let base = std::env::temp_dir().join(format!("mbspawn-u-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let repo = base.join("caf\u{e9} \u{65e5}\u{672c}");
        std::fs::create_dir_all(&repo).unwrap();
        let g = |d: &Path, a: &[&str]| assert!(git(d, a).unwrap().ok, "git {a:?}");
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "t"]);
        std::fs::write(repo.join("\u{e9}.txt"), "a\n").unwrap();
        g(&repo, &["add", "."]);
        g(&repo, &["commit", "-q", "-m", "init"]);
        let plan = spawn_prepare(repo.display().to_string(), 1, "u".into(), None).unwrap();
        let w = &plan.worktrees[0];
        std::fs::write(Path::new(&w.path).join("\u{e9}.txt"), "a\nb\n").unwrap();
        let d = spawn_diff(w.path.clone(), "main".into()).unwrap();
        assert_eq!(d.files[0].path, "\u{e9}.txt", "{:?}", d.files[0].path);
        let groups = spawn_groups(w.path.clone()).unwrap();
        assert_eq!(groups.groups.len(), 1, "the group of a non-English folder is found");
        let r = spawn_cleanup(plan.root.clone(), vec![w.clone()]).unwrap();
        assert!(r.iter().all(|l| l.starts_with("removed") || l.starts_with("deleted")), "{r:?}");
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn merge_conflicts_stop_and_are_listed() {
        if !git_available() {
            return;
        }
        let base = std::env::temp_dir().join(format!("mbspawn-c-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&base);
        let repo = base.join("r");
        std::fs::create_dir_all(&repo).unwrap();
        let g = |d: &Path, a: &[&str]| assert!(git(d, a).unwrap().ok, "git {a:?}");
        g(&repo, &["init", "-q", "-b", "main"]);
        g(&repo, &["config", "user.email", "t@example.com"]);
        g(&repo, &["config", "user.name", "t"]);
        std::fs::write(repo.join("a.txt"), "base\n").unwrap();
        g(&repo, &["add", "."]);
        g(&repo, &["commit", "-q", "-m", "init"]);
        let plan = spawn_prepare(repo.display().to_string(), 1, "c".into(), None).unwrap();
        std::fs::write(Path::new(&plan.worktrees[0].path).join("a.txt"), "theirs\n").unwrap();
        std::fs::write(repo.join("a.txt"), "ours\n").unwrap();
        g(&repo, &["commit", "-q", "-am", "ours"]);
        let m = spawn_merge(plan.root.clone(), plan.worktrees[0].path.clone(), "c/1".into(), "main".into(), true).unwrap();
        assert!(!m.done);
        assert_eq!(m.conflicts, ["a.txt"]);
        g(&repo, &["merge", "--abort"]);
        let _ = git(&repo, &["worktree", "remove", "--force", &plan.worktrees[0].path]);
        let _ = std::fs::remove_dir_all(&base);
    }
}
