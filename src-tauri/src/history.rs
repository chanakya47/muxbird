//! Past chats and full usage history from the agents' own session files (Claude Code, Codex). Read-only. Every
//! read tolerates a missing, partial, huge or corrupt file: it is skipped (and logged once), never an error.
use crate::usage::{claude_slug, Tokens};
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Chat {
    pub id: String,
    pub kind: &'static str,
    pub title: String,
    pub updated: u64, // ms
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attach: Option<String>, // id for `claude attach` (a chat in Claude's agents view)
    #[serde(skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
}

fn stamp(p: &Path) -> Option<(u64, u64)> {
    let m = std::fs::metadata(p).ok()?;
    let t = m.modified().ok()?.duration_since(UNIX_EPOCH).ok()?.as_millis() as u64;
    Some((t, m.len()))
}

/// The first `n` and the last `n` bytes as lines (a cut line parses as nothing and is ignored).
fn ends(path: &Path, n: u64) -> std::io::Result<(String, String)> {
    let mut f = std::fs::File::open(path)?;
    let len = f.metadata()?.len();
    let mut head = Vec::new();
    (&mut f).take(n).read_to_end(&mut head)?;
    let mut tail = Vec::new();
    if len > n {
        f.seek(SeekFrom::Start(len - n))?;
        (&mut f).take(n).read_to_end(&mut tail)?;
    }
    Ok((String::from_utf8_lossy(&head).into_owned(), String::from_utf8_lossy(&tail).into_owned()))
}

/// One line, no control characters, at most 80 characters.
fn tidy(s: &str) -> String {
    let one: String = s.split_whitespace().collect::<Vec<_>>().join(" ").chars().filter(|c| !c.is_control()).collect();
    if one.chars().count() > 80 { one.chars().take(79).chain(['…']).collect() } else { one }
}

/// Text the user typed (not a tool result, a command wrapper or injected context).
fn typed(content: &Value) -> Option<String> {
    let text = match content {
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().find(|c| matches!(c["type"].as_str(), Some("text" | "input_text")))?["text"].as_str()?.to_string(),
        _ => return None,
    };
    let t = text.trim_start();
    (!t.is_empty() && !t.starts_with('<') && !t.starts_with("Caveat:") && !t.starts_with("# AGENTS.md")).then(|| tidy(t))
}

/// Claude: the user's /rename name, else Claude's own title, else the first prompt. None = an empty session.
pub fn claude_title(head: &str, tail: &str) -> Option<String> {
    let (mut custom, mut ai, mut summary, mut first) = (None, None, None, None);
    for line in head.lines().chain(tail.lines()) {
        let title_line = line.contains("-title\"") || line.contains("\"summary\"");
        if !title_line && (first.is_some() || !line.contains("\"user\"")) {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v["type"].as_str() {
            Some("custom-title") => custom = v["customTitle"].as_str().map(tidy).or(custom),
            Some("ai-title") => ai = v["aiTitle"].as_str().map(tidy).or(ai),
            Some("summary") => summary = v["summary"].as_str().map(tidy).or(summary),
            Some("user") if first.is_none() && v["isMeta"] != true => first = typed(&v["message"]["content"]),
            _ => {}
        }
    }
    custom.or(ai).or(summary).or(first).filter(|t| !t.is_empty())
}

/// Only the user's /rename name (the last `custom-title` line), for naming an open chat Claude's agents view doesn't list.
pub fn custom_title(head: &str, tail: &str) -> Option<String> {
    head.lines().chain(tail.lines()).filter(|l| l.contains("custom-title")).filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .filter(|v| v["type"] == "custom-title").filter_map(|v| v["customTitle"].as_str().map(tidy)).filter(|t| !t.is_empty()).last()
}

/// session id -> custom title, from `<projects>/*/<id>.jsonl` (one folder per project, Claude's own layout).
pub fn transcript_titles(projects: &Path, ids: &[String]) -> HashMap<String, String> {
    let dirs: Vec<PathBuf> = std::fs::read_dir(projects).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default();
    ids.iter().take(50).filter(|id| crate::usage::plain_id(id)).filter_map(|id| {
        let file = dirs.iter().map(|d| d.join(format!("{id}.jsonl"))).find(|p| p.is_file())?;
        let (head, tail) = ends(&file, 256 * 1024).ok()?;
        Some((id.clone(), custom_title(&head, &tail)?))
    }).collect()
}

#[tauri::command]
pub async fn chat_titles(ids: Vec<String>) -> HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || home().map(|h| transcript_titles(&h.join(".claude").join("projects"), &ids)).unwrap_or_default()).await.unwrap_or_default()
}

/// What a session file says about itself. `next`: the chat went on in that session and nothing was said here since.
#[derive(Clone, Default)]
struct Info {
    id: String,
    title: String,
    cwd: String,
    at: u64, // last message (ms); 0 = use the file's time
    next: Option<String>,
}

/// What Claude's own /resume list goes by (checked against Claude Code 2.1.336): headless (`sdk-…`) and sidechain
/// files are left out, a chat that was continued elsewhere is replaced by its continuation, age = last message.
fn claude_info(id: &str, head: &str, tail: &str) -> Option<Info> {
    let first = head.lines().chain(tail.lines()).filter(|l| l.contains("\"user\"") || l.contains("\"assistant\""))
        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
        .find(|v| matches!(v["type"].as_str(), Some("user" | "assistant")))?;
    if first["isSidechain"] == true || first["entrypoint"].as_str().is_some_and(|e| e.starts_with("sdk-")) {
        return None;
    }
    let title = claude_title(head, tail)?;
    let (mut at, mut next) = (0, None);
    // a file that fits in `head` has no tail
    for line in (if tail.is_empty() { head } else { tail }).lines() {
        let message = line.contains("\"user\"") || line.contains("\"assistant\"");
        if !message && !line.contains("continued-in") {
            continue;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { continue };
        match v["type"].as_str() {
            Some("continued-in") => next = v["continuedInSessionId"].as_str().filter(|s| crate::usage::plain_id(s) && *s != id).map(String::from),
            Some("user" | "assistant") => {
                at = v["timestamp"].as_str().and_then(iso_ms).unwrap_or(at);
                next = None; // talked in again after being continued: it is its own chat
            }
            _ => {}
        }
    }
    Some(Info { id: id.to_string(), title, cwd: String::new(), at, next })
}

type Cache = HashMap<PathBuf, ((u64, u64), Option<Info>)>;
static CHATS: Mutex<Option<Cache>> = Mutex::new(None);

fn cached(path: &Path, read: impl Fn() -> Option<Info>) -> Option<(u64, Info)> {
    let st = stamp(path)?;
    let mut guard = CHATS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let map = guard.get_or_insert_with(HashMap::new);
    if map.get(path).is_none_or(|(old, _)| *old != st) {
        map.insert(path.to_path_buf(), (st, read()));
    }
    map[path].1.clone().map(|v| (if v.at > 0 { v.at } else { st.0 }, v))
}

fn jsonl_in(dir: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(dir).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "jsonl")).collect()).unwrap_or_default()
}

fn claude_chats(projects: &Path, cwd: &str) -> Vec<Chat> {
    let dir = projects.join(claude_slug(cwd));
    let mut files: Vec<(u64, PathBuf)> = jsonl_in(&dir).into_iter().filter_map(|p| Some((stamp(&p)?.0, p))).collect();
    files.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    // shortcut: only the 200 most recently written files of a folder are looked at
    let mut out: Vec<Chat> = files.into_iter().take(200).filter_map(|(_, p)| {
        let id = p.file_stem()?.to_str()?.to_string();
        if !crate::usage::plain_id(&id) {
            return None;
        }
        let (updated, info) = cached(&p, || {
            let (head, tail) = ends(&p, 256 * 1024).ok()?;
            claude_info(&id, &head, &tail)
        })?;
        if info.next.as_ref().is_some_and(|n| dir.join(format!("{n}.jsonl")).is_file()) {
            return None;
        }
        Some(Chat { id: info.id, kind: "claude", title: info.title, updated, attach: None, state: None })
    }).collect();
    out.sort_by_key(|c| std::cmp::Reverse(c.updated));
    out.truncate(40);
    out
}

static JOBS: Mutex<Option<HashMap<PathBuf, (String, Chat)>>> = Mutex::new(None);

/// Claude Code's own list (the agents view): one `jobs/<id>/state.json` per chat, with the folder it belongs to.
/// Read-only. A file caught half-written or locked keeps its last good reading; a removed folder drops out.
/// None = no `jobs` folder (a Claude Code without the agents view).
fn claude_jobs(jobs: &Path) -> Option<Vec<(String, Chat)>> {
    let dirs = std::fs::read_dir(jobs).ok()?;
    let mut guard = JOBS.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let last = guard.get_or_insert_with(HashMap::new);
    Some(dirs.flatten().filter_map(|e| {
        let short = e.file_name().to_str().filter(|s| crate::usage::plain_id(s))?.to_string();
        let file = e.path().join("state.json");
        if !file.is_file() {
            last.remove(&file);
            return None;
        }
        match job(&file, short) {
            Some(found) => {
                last.insert(file, found.clone());
                Some(found)
            }
            None => last.get(&file).cloned(),
        }
    }).collect())
}

/// (folder, chat) of one state.json.
fn job(file: &Path, short: String) -> Option<(String, Chat)> {
    let mut text = String::new();
    std::fs::File::open(file).ok()?.take(4 * 1024 * 1024).read_to_string(&mut text).ok()?;
    let v: Value = serde_json::from_str(&text).ok()?;
    let id = v["sessionId"].as_str().filter(|s| crate::usage::plain_id(s))?.to_string();
    let cwd = v["cwd"].as_str()?.to_string();
    let title = v["name"].as_str().map(tidy).filter(|n| !n.is_empty()).unwrap_or_else(|| short.clone());
    let updated = v["updatedAt"].as_str().and_then(iso_ms).or_else(|| stamp(file).map(|s| s.0)).unwrap_or(0);
    let state = v["state"].as_str().map(tidy);
    Some((cwd, Chat { id, kind: "claude", title, updated, attach: Some(short), state }))
}

/// A Codex rollout: session id, first prompt, folder.
fn codex_meta(path: &Path) -> Option<Info> {
    let mut r = BufReader::new(std::fs::File::open(path).ok()?.take(1024 * 1024));
    let mut line = String::new();
    r.read_line(&mut line).ok()?;
    let meta: Value = serde_json::from_str(&line).ok()?;
    if meta["payload"]["source"].is_object() {
        return None; // a subagent's own rollout
    }
    let id = meta["payload"]["id"].as_str().filter(|s| crate::usage::plain_id(s))?.to_string();
    let cwd = meta["payload"]["cwd"].as_str()?.to_string();
    let title = r.lines().map_while(Result::ok).take(200).filter(|l| l.contains("\"user\"")).find_map(|l| {
        let v: Value = serde_json::from_str(&l).ok()?;
        (v["payload"]["role"] == "user").then(|| typed(&v["payload"]["content"])).flatten()
    })?;
    Some(Info { id, title, cwd, ..Info::default() })
}

pub(crate) fn codex_files(sessions: &Path) -> Vec<PathBuf> {
    let sub = |d: &Path| -> Vec<PathBuf> { std::fs::read_dir(d).map(|rd| rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default() };
    sub(sessions).iter().flat_map(|y| sub(y)).flat_map(|m| sub(&m)).flat_map(|d| jsonl_in(&d)).collect()
}

fn same_dir(a: &str, b: &str) -> bool {
    a.trim_end_matches(['\\', '/']).replace('/', "\\").eq_ignore_ascii_case(&b.trim_end_matches(['\\', '/']).replace('/', "\\"))
}

pub fn chats_for(home: &Path, cwds: &[String]) -> HashMap<String, Vec<Chat>> {
    let mut codex: Vec<(u64, Info)> = codex_files(&home.join(".codex").join("sessions")).iter().filter_map(|p| cached(p, || codex_meta(p))).collect();
    codex.sort_by_key(|(t, _)| std::cmp::Reverse(*t));
    let jobs = claude_jobs(&home.join(".claude").join("jobs"));
    cwds.iter().take(100).map(|cwd| {
        let mut all: Vec<Chat> = match &jobs {
            Some(list) => list.iter().filter(|(dir, _)| same_dir(dir, cwd)).map(|(_, c)| c.clone()).collect(),
            None => claude_chats(&home.join(".claude").join("projects"), cwd), // older Claude Code: /resume's history
        };
        // with an agents view the list is exactly that view; Codex chats are listed only where there is none
        all.extend(codex.iter().filter(|_| jobs.is_none()).filter(|(_, i)| same_dir(&i.cwd, cwd)).take(40).map(|(t, i)| Chat { id: i.id.clone(), kind: "codex", title: i.title.clone(), updated: *t, attach: None, state: None }));
        all.sort_by_key(|c| std::cmp::Reverse(c.updated));
        (cwd.clone(), all)
    }).collect()
}

/// One chat of Claude's agents view (for naming open tabs).
#[derive(Serialize)]
pub struct Job {
    pub id: String,     // session id
    pub attach: String, // the job's folder name (`claude attach <this>`)
    pub name: String,
    pub cwd: String,
    pub state: String,
}

pub fn jobs_all() -> Vec<Job> {
    let Some(list) = home().and_then(|h| claude_jobs(&h.join(".claude").join("jobs"))) else { return Vec::new() };
    list.into_iter().filter_map(|(cwd, c)| Some(Job { attach: c.attach?, id: c.id, name: c.title, cwd, state: c.state.unwrap_or_default() })).collect()
}

fn home() -> Option<PathBuf> {
    std::env::var("USERPROFILE").ok().map(PathBuf::from)
}

/// Past chats per folder, newest first (Claude Code and Codex).
#[tauri::command]
pub async fn recent_chats(cwds: Vec<String>) -> HashMap<String, Vec<Chat>> {
    tauri::async_runtime::spawn_blocking(move || home().map(|h| chats_for(&h, &cwds)).unwrap_or_default()).await.unwrap_or_default()
}

/// Which of these command names exist on PATH (the "+ New chat" menu only offers installed agents).
#[tauri::command(async)]
pub fn agents_on_path(names: Vec<String>) -> Vec<String> {
    let dirs: Vec<PathBuf> = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect()).unwrap_or_default();
    names.into_iter().take(20).filter(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_alphanumeric() || c == '-'))
        .filter(|n| dirs.iter().any(|d| ["exe", "cmd", "bat", "ps1"].iter().any(|e| d.join(format!("{n}.{e}")).is_file())))
        .collect()
}

// ------------------------------------------------------------------------------------------------ usage history
// Every Claude and Codex session file, read once and then only its new bytes. One entry per answer.

#[derive(Clone)]
struct Entry {
    id: String, // Claude message id: the same answer copied into a resumed session counts once
    t: u64,     // ms
    at: u64,    // where its line starts in the file
    model: String,
    tokens: Tokens,
}

#[derive(Default)]
struct FileUsage {
    offset: u64,
    partial: Vec<u8>,
    entries: Vec<Entry>,
    cwd: String,
    title: String,
    custom: bool,
    model: String,
    total: Tokens, // Codex: the running total seen so far
    limits: Option<(u64, Value)>,
}

#[derive(serde::Deserialize)]
struct ClaudeLine<'a> {
    #[serde(borrow, default)]
    timestamp: Option<std::borrow::Cow<'a, str>>,
    #[serde(default)]
    cwd: Option<String>,
    message: ClaudeMessage,
}
#[derive(serde::Deserialize)]
struct ClaudeMessage {
    id: String,
    model: String,
    #[serde(default)]
    usage: Value,
}

/// "2026-12-04T11:22:33.123Z" → ms since 1970 (the agents write UTC).
pub fn iso_ms(s: &str) -> Option<u64> {
    let n = |a: usize, b: usize| s.get(a..b)?.parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) {
        return None;
    }
    let y2 = if mo <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let doy = (153 * (if mo > 2 { mo - 3 } else { mo + 9 }) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    u64::try_from((days * 86_400 + h * 3600 + mi * 60 + se) * 1000).ok()
}

impl FileUsage {
    fn claude_line(&mut self, line: &str, at: u64) {
        if line.contains("-title\"") && line.len() < 4096 {
            if let Ok(v) = serde_json::from_str::<Value>(line) {
                if v["type"] == "custom-title" {
                    self.title = tidy(v["customTitle"].as_str().unwrap_or(""));
                    self.custom = true;
                } else if v["type"] == "ai-title" && !self.custom {
                    self.title = tidy(v["aiTitle"].as_str().unwrap_or(""));
                }
            }
            return;
        }
        if !line.contains("\"type\":\"assistant\"") {
            if self.title.is_empty() && line.contains("\"type\":\"user\"") && line.len() < 64 * 1024 {
                if let Ok(v) = serde_json::from_str::<Value>(line) {
                    if v["isMeta"] != true {
                        self.title = typed(&v["message"]["content"]).unwrap_or_default();
                    }
                }
            }
            return;
        }
        let Ok(l) = serde_json::from_str::<ClaudeLine>(line) else { return };
        if l.message.model.starts_with('<') {
            return; // Claude Code's own placeholder answers, not billed
        }
        let Some(t) = l.timestamp.as_deref().and_then(iso_ms) else { return };
        if self.cwd.is_empty() {
            self.cwd = l.cwd.unwrap_or_default();
        }
        let u = &l.message.usage;
        let n = |k: &str| u[k].as_u64().unwrap_or(0);
        // the total is `cache_creation_input_tokens` (what /stats adds up); the per-lifetime fields only say how it splits
        let part = |k: &str| u["cache_creation"][k].as_u64().unwrap_or(0);
        let write = u["cache_creation_input_tokens"].as_u64().unwrap_or_else(|| part("ephemeral_5m_input_tokens") + part("ephemeral_1h_input_tokens"));
        let w1h = part("ephemeral_1h_input_tokens").min(write);
        let w5 = write - w1h;
        let tokens = Tokens { input: n("input_tokens"), output: n("output_tokens"), cache_write: w5, cache_write1h: w1h, cache_read: n("cache_read_input_tokens") };
        // every saved line, as Claude's /stats counts them; history_of also keeps a once-per-answer figure
        self.entries.push(Entry { id: l.message.id, t, at, model: l.message.model, tokens });
    }

    /// Codex writes the session's running total: each event adds the difference to the one before.
    fn codex_line(&mut self, line: &str) {
        let wanted = line.contains("token_count") || line.contains("turn_context") || line.contains("session_meta") || (self.title.is_empty() && line.contains("\"user\""));
        if !wanted {
            return;
        }
        let Ok(v) = serde_json::from_str::<Value>(line) else { return };
        let p = &v["payload"];
        match v["type"].as_str() {
            Some("session_meta") => self.cwd = p["cwd"].as_str().unwrap_or("").to_string(),
            Some("turn_context") => {
                if let Some(m) = p["model"].as_str() {
                    self.model = m.to_string();
                }
            }
            Some("response_item") if self.title.is_empty() && p["role"] == "user" => self.title = typed(&p["content"]).unwrap_or_default(),
            Some("event_msg") if p["type"] == "token_count" => {
                let Some(t) = v["timestamp"].as_str().and_then(iso_ms) else { return };
                if p["rate_limits"].is_object() {
                    self.limits = Some((t, p["rate_limits"].clone()));
                }
                let u = &p["info"]["total_token_usage"];
                if !u.is_object() {
                    return;
                }
                let n = |k: &str| u[k].as_u64().unwrap_or(0);
                let cached = n("cached_input_tokens");
                let total = Tokens { input: n("input_tokens").saturating_sub(cached), output: n("output_tokens"), cache_write: 0, cache_write1h: 0, cache_read: cached };
                let d = Tokens {
                    input: total.input.saturating_sub(self.total.input),
                    output: total.output.saturating_sub(self.total.output),
                    cache_write: 0,
                    cache_write1h: 0,
                    cache_read: total.cache_read.saturating_sub(self.total.cache_read),
                };
                self.total = total;
                if d != Tokens::default() {
                    let model = if self.model.is_empty() { "codex".to_string() } else { self.model.clone() };
                    self.entries.push(Entry { id: String::new(), t, at: 0, model, tokens: d });
                }
            }
            _ => {}
        }
    }

    /// Reads what was appended since the last call. A shorter file was rewritten: start over.
    fn update(&mut self, path: &Path, codex: bool) -> std::io::Result<()> {
        let mut f = std::fs::File::open(path)?;
        let len = f.metadata()?.len();
        if len < self.offset {
            *self = FileUsage::default();
        }
        if len == self.offset {
            return Ok(());
        }
        f.seek(SeekFrom::Start(self.offset))?;
        let mut reader = BufReader::with_capacity(1 << 20, f.take(len - self.offset));
        let mut line = std::mem::take(&mut self.partial);
        loop {
            // line by line, so a huge file never sits in memory
            let n = reader.read_until(b'\n', &mut line)?;
            if n == 0 {
                break;
            }
            self.offset += n as u64;
            if line.last() != Some(&b'\n') {
                break; // still being written: kept for next time
            }
            let at = self.offset - line.len() as u64;
            let text = String::from_utf8_lossy(&line);
            if codex { self.codex_line(text.trim_end()) } else { self.claude_line(text.trim_end(), at) }
            line.clear();
        }
        self.partial = line;
        Ok(())
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Row {
    pub t: u64, // start of a 15-minute bucket (local days are whole buckets in every time zone)
    pub kind: &'static str,
    pub model: String,
    pub cwd: String,
    pub chat: String,  // session file name
    pub title: String,
    pub msgs: u32,
    #[serde(flatten)]
    pub tokens: Tokens, // Claude: summed over every saved line (what /stats shows)
    pub once: Tokens,   // each answer counted once (what the API would see)
    pub older: Tokens,  // the part of `tokens` that /stats' 7 and 30 day views don't read (see STATS_TAIL)
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct History {
    pub rows: Vec<Row>,
    pub codex_limits: Option<Value>,
    pub codex_limits_at: u64,
    pub files: usize,
    pub skipped: usize,
    pub ms: u64,
    pub stats: Option<Value>, // Claude Code's own stats-cache.json
}

static HISTORY: Mutex<Option<HashMap<PathBuf, FileUsage>>> = Mutex::new(None);
const BUCKET: u64 = 15 * 60 * 1000;
// Claude Code 2.1.336 reads only this much from the end of a chat file for its 7 and 30 day views.
const STATS_TAIL: u64 = 100 * 1024 * 1024;

fn walk_jsonl(dir: &Path, depth: u8, out: &mut Vec<PathBuf>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            if depth > 0 {
                walk_jsonl(&p, depth - 1, out);
            }
        } else if p.extension().is_some_and(|x| x == "jsonl") {
            out.push(p);
        }
    }
}

fn history_of(home: &Path, cache: &mut HashMap<PathBuf, FileUsage>) -> History {
    let start = std::time::Instant::now();
    let mut claude = Vec::new();
    walk_jsonl(&home.join(".claude").join("projects"), 3, &mut claude);
    let codex = codex_files(&home.join(".codex").join("sessions"));
    let mut jobs: Vec<(PathBuf, bool, FileUsage, bool)> = claude.into_iter().map(|p| (p, false)).chain(codex.into_iter().map(|p| (p, true)))
        .map(|(p, cx)| {
            let state = cache.remove(&p).unwrap_or_default();
            (p, cx, state, true)
        })
        .collect();
    // biggest first, dealt round the threads, so one thread doesn't get all the large files
    jobs.sort_by_key(|j| std::cmp::Reverse(std::fs::metadata(&j.0).map(|m| m.len()).unwrap_or(0)));
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(8);
    let mut lanes: Vec<Vec<(PathBuf, bool, FileUsage, bool)>> = (0..threads).map(|_| Vec::new()).collect();
    for (i, j) in jobs.into_iter().enumerate() {
        lanes[i % threads].push(j);
    }
    std::thread::scope(|s| {
        for lane in lanes.iter_mut() {
            s.spawn(move || {
                for (path, cx, state, ok) in lane.iter_mut() {
                    if let Err(e) = state.update(path, *cx) {
                        crate::log::warn_once(&format!("usage history: skipped a session file ({e})"));
                        *ok = false;
                    }
                }
            });
        }
    });
    let mut out = History::default();
    let mut rows: HashMap<(u64, &'static str, String, String, String), Row> = HashMap::new();
    let mut done: Vec<(PathBuf, bool, FileUsage, bool)> = lanes.into_iter().flatten().collect();
    done.sort_by(|a, b| a.0.cmp(&b.0)); // ties between copies resolve the same way every run
    // one line per answer id across all files: the one with the most output (a copy can be an earlier, partial one)
    let mut best: HashMap<&str, (usize, usize, u64)> = HashMap::new();
    for (i, (_, _, state, ok)) in done.iter().enumerate() {
        for (j, e) in state.entries.iter().enumerate().filter(|(_, e)| *ok && !e.id.is_empty()) {
            let b = best.entry(&e.id).or_insert((i, j, e.tokens.output));
            if e.tokens.output > b.2 {
                *b = (i, j, e.tokens.output);
            }
        }
    }
    for (i, (path, cx, state, ok)) in done.iter().enumerate() {
        let (cx, ok) = (*cx, *ok);
        if !ok {
            out.skipped += 1;
            continue;
        }
        out.files += 1;
        let kind = if cx { "codex" } else { "claude" };
        let chat = path.file_stem().and_then(|s| s.to_str()).unwrap_or("").to_string();
        for (j, e) in state.entries.iter().enumerate() {
            let first = e.id.is_empty() || best.get(e.id.as_str()).is_some_and(|b| (b.0, b.1) == (i, j));
            let t = e.t - e.t % BUCKET;
            let row = rows.entry((t, kind, e.model.clone(), chat.clone(), state.cwd.clone())).or_insert_with(|| Row {
                t, kind, model: e.model.clone(), cwd: state.cwd.clone(), chat: chat.clone(), title: state.title.clone(), msgs: 0, tokens: Tokens::default(), once: Tokens::default(), older: Tokens::default(),
            });
            row.tokens.add(&e.tokens);
            if !cx && state.offset > STATS_TAIL && e.at <= state.offset - STATS_TAIL {
                row.older.add(&e.tokens);
            }
            if first {
                row.msgs += 1;
                row.once.add(&e.tokens);
            }
        }
        if let Some((at, limits)) = &state.limits {
            if *at > out.codex_limits_at {
                out.codex_limits_at = *at;
                out.codex_limits = Some(limits.clone());
            }
        }
    }
    drop(best);
    out.stats = std::fs::read_to_string(home.join(".claude").join("stats-cache.json")).ok().and_then(|s| serde_json::from_str(&s).ok());
    cache.extend(done.into_iter().filter(|d| d.3).map(|d| (d.0, d.2)));
    out.rows = rows.into_values().collect();
    out.rows.sort_by_key(|r| r.t);
    out.ms = start.elapsed().as_millis() as u64;
    out
}

/// All usage from the agents' session files (nothing leaves the PC).
#[tauri::command]
pub async fn usage_history() -> History {
    tauri::async_runtime::spawn_blocking(|| {
        let Some(home) = home() else { return History::default() };
        let mut guard = HISTORY.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        history_of(&home, guard.get_or_insert_with(HashMap::new))
    })
    .await
    .unwrap_or_default()
}


#[cfg(test)]
mod tests {

    #[test]
    fn transcript_custom_title_found_in_any_project_folder() {
        let home = std::env::temp_dir().join(format!("mb-ct-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let dir = home.join("p-C--w-tree--wt");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("abc123.jsonl"), format!("{}\n{}\n{}\n", r#"{"type":"user","message":{"content":"hi"}}"#, r#"{"type":"custom-title","customTitle":"first"}"#, r#"{"type":"custom-title","customTitle":"cmux_build"}"#)).unwrap();
        std::fs::write(dir.join("nope1.jsonl"), r#"{"type":"ai-title","aiTitle":"only ai"}"#).unwrap();
        std::fs::write(dir.join("bad2.jsonl"), "{not json\n").unwrap();
        let ids: Vec<String> = ["abc123", "nope1", "bad2", "missing", "../x"].iter().map(|s| s.to_string()).collect();
        let got = transcript_titles(&home, &ids);
        assert_eq!(got.get("abc123").map(String::as_str), Some("cmux_build")); // the last rename wins
        assert_eq!(got.len(), 1); // an ai title, a corrupt file, a missing file and a path trick give nothing
        assert!(transcript_titles(&home.join("none"), &ids).is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }
    use super::*;

    fn tmp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("mbhist-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn usage_history_counts_lines_like_stats_and_answers_once_and_only_reads_new_bytes() {
        let home = tmp("usage");
        let dir = home.join(".claude").join("projects").join("p");
        std::fs::create_dir_all(dir.join("s1").join("subagents")).unwrap();
        let line = |id: &str, ts: &str, out: u64| format!(r#"{{"type":"assistant","timestamp":"{ts}","cwd":"C:\\w","message":{{"id":"{id}","model":"m","content":[{{"type":"text","text":"x"}}],"usage":{{"input_tokens":1,"output_tokens":{out}}}}}}}"#);
        // the same answer streamed twice, then copied into a resumed session; one subagent answer; junk
        std::fs::write(dir.join("s1.jsonl"), format!("{}\n{}\nnot json\n", line("a", "2026-12-04T10:01:00.000Z", 3), line("a", "2026-12-04T10:01:01.000Z", 7))).unwrap();
        std::fs::write(dir.join("s2.jsonl"), format!("{}\n", line("a", "2026-12-04T10:01:00.000Z", 7))).unwrap();
        std::fs::write(dir.join("s1").join("subagents").join("agent-1.jsonl"), format!("{}\n", line("b", "2026-12-04T10:20:00.000Z", 5))).unwrap();
        std::fs::write(dir.join("broken.jsonl"), [0xffu8, 0xfe, b'\n']).unwrap();
        let mut cache = HashMap::new();
        let h = history_of(&home, &mut cache);
        assert_eq!((h.rows.iter().map(|r| r.tokens.output).sum::<u64>(), h.rows.iter().map(|r| r.once.output).sum::<u64>(), h.rows.iter().map(|r| r.msgs).sum::<u32>()), (22, 12, 2));
        // appended: half a line is not counted until it is whole
        let more = line("c", "2026-12-04T11:00:00.000Z", 100);
        let mut f = std::fs::OpenOptions::new().append(true).open(dir.join("s1.jsonl")).unwrap();
        use std::io::Write;
        write!(f, "{}", &more[..40]).unwrap();
        assert_eq!(history_of(&home, &mut cache).rows.iter().map(|r| r.tokens.output).sum::<u64>(), 22);
        write!(f, "{}\n", &more[40..]).unwrap();
        assert_eq!(history_of(&home, &mut cache).rows.iter().map(|r| r.tokens.output).sum::<u64>(), 122);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn recent_chats_match_what_claude_lists() {
        let home = tmp("resume");
        let dir = home.join(".claude").join("projects").join(claude_slug("C:\\w"));
        std::fs::create_dir_all(&dir).unwrap();
        let user = |t: &str, at: &str| format!(r#"{{"type":"user","entrypoint":"cli","timestamp":"2026-12-0{at}T10:00:00.000Z","message":{{"role":"user","content":"{t}"}}}}"#);
        let cont = |to: &str| format!(r#"{{"type":"continued-in","continuedInSessionId":"{to}"}}"#);
        let title = r#"{"type":"custom-title","customTitle":"plan (2)"}"#;
        let write = |id: &str, lines: &[String]| std::fs::write(dir.join(format!("{id}.jsonl")), lines.join("\n") + "\n").unwrap();
        write("old", &[user("plan", "1"), cont("new"), title.to_string()]); // continued, nothing said since
        write("new", &[user("plan", "2"), title.to_string()]);
        write("fork", &[user("plan", "3"), title.to_string()]); // Claude lists forks separately
        write("back", &[user("a", "4"), cont("new"), user("more", "5")]); // talked in again
        write("gone", &[user("b", "1"), cont("missing")]);
        write("headless", &[user("c", "1").replace(r#""cli""#, r#""sdk-cli""#)]);
        write("side", &[user("d", "1").replace(r#""type":"user""#, r#""type":"user","isSidechain":true"#)]);
        write("cmd", &[user("<command-name>/model</command-name>", "1")]);
        write("meta", &[user("m", "1").replace(r#""type":"user""#, r#""type":"user","isMeta":true"#)]);
        write("sum", &[user("first words", "1"), r#"{"type":"summary","summary":"A summary"}"#.to_string()]);
        let got = claude_chats(&home.join(".claude").join("projects"), "C:\\w");
        let ids: Vec<&str> = got.iter().map(|c| c.id.as_str()).collect();
        assert_eq!(ids[..3], ["back", "fork", "new"], "newest message first");
        let mut rest = ids[3..].to_vec();
        rest.sort_unstable();
        assert_eq!(rest, ["gone", "sum"]);
        assert_eq!(got.iter().find(|c| c.id == "sum").unwrap().title, "A summary");
        assert_eq!(got[1].updated, iso_ms("2026-12-03T10:00:00.000Z").unwrap());
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn the_chat_list_is_the_agents_view() {
        let home = tmp("jobs");
        let jobs = home.join(".claude").join("jobs");
        let write = |short: &str, text: &str| {
            std::fs::create_dir_all(jobs.join(short)).unwrap();
            std::fs::write(jobs.join(short).join("state.json"), text).unwrap();
        };
        let state = |n: &str, cwd: &str, at: u32| serde_json::json!({"sessionId": format!("{n}-1"), "name": n, "cwd": cwd, "state": "done", "updatedAt": format!("2026-12-0{at}T10:00:00.000Z")}).to_string();
        write("a1", &state("plan", "d:/work/Shop/", 1));
        write("b2", &state("build", r"D:\Work\shop", 2));
        write("c3", &state("other", r"D:\Work\shop\.claude\worktrees\x", 3));
        write("d4", "{ half");
        std::fs::create_dir_all(jobs.join("spare").join("tmp")).unwrap();
        let cx = home.join(".codex").join("sessions").join("2026").join("12").join("01");
        std::fs::create_dir_all(&cx).unwrap();
        std::fs::write(cx.join("rollout-1.jsonl"), format!("{}
{}
",
            serde_json::json!({"type":"session_meta","payload":{"id":"cx-1","cwd":"D:/Work/shop"}}),
            serde_json::json!({"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"codex one"}]}}))).unwrap();
        // a transcript that is not a job is not a chat any more
        let dir = home.join(".claude").join("projects").join(claude_slug(r"D:\Work\shop"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("old-1.jsonl"), r#"{"type":"user","message":{"content":"hi"}}"#).unwrap();
        let cwd = r"D:\Work\shop".to_string();
        let list = || chats_for(&home, std::slice::from_ref(&cwd))[&cwd].iter().map(|c| (c.title.clone(), c.attach.clone().unwrap_or_default())).collect::<Vec<_>>();
        let both = vec![("build".to_string(), "b2".to_string()), ("plan".to_string(), "a1".to_string())];
        assert_eq!(list(), both);
        write("a1", "{ caught while being written");
        assert_eq!(list(), both, "keeps the last good reading");
        std::fs::remove_dir_all(jobs.join("a1")).unwrap(); // removed in Claude
        assert_eq!(list(), both[..1]);
        std::fs::remove_dir_all(&jobs).unwrap();
        let mut older = list();
        older.sort();
        assert_eq!(older, vec![("codex one".to_string(), String::new()), ("hi".to_string(), String::new())], "no agents view: session history");
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn codex_totals_become_per_event_amounts() {
        let home = tmp("cxu");
        let dir = home.join(".codex").join("sessions").join("2026").join("12").join("04");
        std::fs::create_dir_all(&dir).unwrap();
        let tc = |ts: &str, i: u64, o: u64| format!(r#"{{"timestamp":"{ts}","type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{i},"cached_input_tokens":0,"output_tokens":{o}}}}},"rate_limits":{{"primary":{{"used_percent":9}}}}}}}}"#);
        std::fs::write(dir.join("r.jsonl"), format!("{}\n{}\n{}\n", r#"{"type":"turn_context","payload":{"model":"gpt-x"}}"#, tc("2026-12-04T09:00:00Z", 100, 10), tc("2026-12-04T09:40:00Z", 150, 25))).unwrap();
        let h = history_of(&home, &mut HashMap::new());
        assert_eq!(h.rows.iter().map(|r| (r.tokens.input, r.tokens.output)).collect::<Vec<_>>(), [(100, 10), (50, 15)]);
        assert_eq!(h.codex_limits.unwrap()["primary"]["used_percent"], 9);
        assert_eq!(iso_ms("1970-01-02T00:00:01.5Z"), Some(86_401_000));
        assert_eq!(iso_ms("nonsense"), None);
        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn titles_prefer_the_users_name_then_claudes_then_the_first_prompt() {
        let user = r#"{"type":"user","message":{"content":"<command-name>x</command-name>"}}
{"type":"user","message":{"content":[{"type":"text","text":"fix   the\n bug — café"}]}}"#;
        assert_eq!(claude_title(user, "").as_deref(), Some("fix the bug — café"));
        let ai = r#"{"type":"ai-title","aiTitle":"Bug fix"}"#;
        assert_eq!(claude_title(user, ai).as_deref(), Some("Bug fix"));
        let custom = r#"{"type":"custom-title","customTitle":"My chat"}"#;
        assert_eq!(claude_title(&format!("{custom}\n{user}"), ai).as_deref(), Some("My chat"));
        assert_eq!(claude_title("not json\n{\"type\":\"user\"", ""), None); // corrupt or empty: skipped
    }

    #[test]
    fn lists_claude_and_codex_chats_of_a_folder_newest_first() {
        let home = tmp("home");
        let cwd = r"C:\work\Zoë shop";
        let dir = home.join(".claude").join("projects").join(claude_slug(cwd));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("aaa-1.jsonl"), format!("{}
{}", r#"{"type":"user","message":{"content":"hi"}}"#, r#"{"type":"ai-title","aiTitle":"Old one"}"#)).unwrap();
        std::fs::write(dir.join("empty.jsonl"), "").unwrap();
        std::fs::write(dir.join("bad name!.jsonl"), r#"{"type":"ai-title","aiTitle":"x"}"#).unwrap();
        let cx = home.join(".codex").join("sessions").join("2026").join("12").join("01");
        std::fs::create_dir_all(&cx).unwrap();
        std::fs::write(cx.join("rollout-1.jsonl"), format!("{}\n{}\n",
            serde_json::json!({"type":"session_meta","payload":{"id":"cx-1","cwd":"c:/work/Zoë shop/"}}),
            serde_json::json!({"type":"response_item","payload":{"role":"user","content":[{"type":"input_text","text":"add tests"}]}}))).unwrap();
        let got = chats_for(&home, &[cwd.to_string(), r"C:\nothing".to_string()]);
        let mut titles: Vec<&str> = got[cwd].iter().map(|c| c.title.as_str()).collect();
        titles.sort();
        assert_eq!(titles, ["Old one", "add tests"]);
        assert!(got[r"C:\nothing"].is_empty());
        let _ = std::fs::remove_dir_all(&home);
    }
}
