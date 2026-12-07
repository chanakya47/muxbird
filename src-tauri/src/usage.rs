// Token usage per agent session, read (read-only) from the agents' own local session files:
//   Claude Code: %USERPROFILE%\.claude\projects\<folder slug>\<session id>.jsonl — one line per streamed piece of an
//     answer, each repeating the answer's usage, so totals keep the last usage per message id.
//   Codex: %USERPROFILE%\.codex\sessions\YYYY\MM\DD\rollout-*.jsonl — `token_count` events carry the session's
//     running total; the model comes from `turn_context`.
// Files are read incrementally (only the new bytes on each call), so polling a long session stays cheap.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Serialize, Default, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Tokens {
    pub input: u64,       // uncached input
    pub output: u64,      // incl. thinking/reasoning
    pub cache_write: u64, // 5-minute cache writes (Claude)
    pub cache_write1h: u64,
    pub cache_read: u64,
}
impl Tokens {
    pub(crate) fn add(&mut self, o: &Tokens) {
        self.input += o.input;
        self.output += o.output;
        self.cache_write += o.cache_write;
        self.cache_write1h += o.cache_write1h;
        self.cache_read += o.cache_read;
    }
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
    pub file: String,
    pub by_model: BTreeMap<String, Tokens>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageReq {
    pub id: String,
    pub kind: String,
    pub session_id: Option<String>,
    pub cwd: Option<String>,
    pub since: u64, // ms: when the agent was seen starting (files older than that aren't this session)
}

#[derive(Default)]
struct FileState {
    offset: u64,
    partial: Vec<u8>,
    claude: HashMap<String, (String, Tokens)>, // message id → (model, usage)
    codex_model: String,
    codex_total: Option<Tokens>,
    used: Option<std::time::Instant>, // last read, for pruning
}
impl FileState {
    fn feed_line(&mut self, kind: &str, line: &[u8]) {
        let Ok(v) = serde_json::from_slice::<Value>(line) else { return };
        if kind == "claude" {
            if v["type"] != "assistant" {
                return;
            }
            let m = &v["message"];
            let (Some(id), Some(model)) = (m["id"].as_str(), m["model"].as_str()) else { return };
            if model.starts_with('<') {
                return; // "<synthetic>": Claude Code's own placeholder answers, not billed
            }
            let u = &m["usage"];
            let n = |k: &str| u[k].as_u64().unwrap_or(0);
            let (w5, w1h) = match u.get("cache_creation") {
                Some(c) if c.is_object() => (c["ephemeral_5m_input_tokens"].as_u64().unwrap_or(0), c["ephemeral_1h_input_tokens"].as_u64().unwrap_or(0)),
                _ => (n("cache_creation_input_tokens"), 0),
            };
            let t = Tokens { input: n("input_tokens"), output: n("output_tokens"), cache_write: w5, cache_write1h: w1h, cache_read: n("cache_read_input_tokens") };
            self.claude.insert(id.to_string(), (model.to_string(), t));
        } else {
            let p = &v["payload"];
            if v["type"] == "turn_context" {
                if let Some(m) = p["model"].as_str() {
                    self.codex_model = m.to_string();
                }
            } else if v["type"] == "event_msg" && p["type"] == "token_count" {
                let u = &p["info"]["total_token_usage"];
                if u.is_object() {
                    let n = |k: &str| u[k].as_u64().unwrap_or(0);
                    let cached = n("cached_input_tokens");
                    self.codex_total = Some(Tokens { input: n("input_tokens").saturating_sub(cached), output: n("output_tokens"), cache_write: 0, cache_write1h: 0, cache_read: cached });
                }
            }
        }
    }
    fn usage(&self, file: &Path) -> Usage {
        let mut by_model: BTreeMap<String, Tokens> = BTreeMap::new();
        for (model, t) in self.claude.values() {
            by_model.entry(model.clone()).or_default().add(t);
        }
        if let Some(t) = self.codex_total {
            // shortcut: a Codex session that switched models is counted under its latest model; split per turn if
            // people mix models a lot
            let m = if self.codex_model.is_empty() { "codex".to_string() } else { self.codex_model.clone() };
            by_model.entry(m).or_default().add(&t);
        }
        Usage { file: file.display().to_string(), by_model }
    }
}

static FILES: Mutex<Option<HashMap<PathBuf, FileState>>> = Mutex::new(None);

const CHUNK: u64 = 4 * 1024 * 1024; // a huge session file is read in parts, never all at once
const MAX_LINE: usize = 16 * 1024 * 1024; // a "line" longer than this is junk: dropped, not buffered for ever
const KEEP: Duration = Duration::from_secs(600); // a file not read for 10 minutes leaves the cache

/// Reads what was appended since the last call and returns the file's totals.
fn read_usage(kind: &str, path: &Path) -> Option<Usage> {
    read_usage_in(kind, path, CHUNK)
}

fn read_usage_in(kind: &str, path: &Path, chunk: u64) -> Option<Usage> {
    let mut guard = FILES.lock().ok()?;
    let files = guard.get_or_insert_with(HashMap::new);
    if files.len() > 16 {
        files.retain(|p, s| p == path || s.used.is_some_and(|u| u.elapsed() < KEEP)); // the cache never grows for ever
    }
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    let st = files.entry(path.to_path_buf()).or_default();
    st.used = Some(std::time::Instant::now());
    if len < st.offset {
        *st = FileState { used: st.used, ..FileState::default() }; // rewritten: start over
    }
    while st.offset < len {
        f.seek(SeekFrom::Start(st.offset)).ok()?;
        let mut buf = Vec::new();
        f.try_clone().ok()?.take((len - st.offset).min(chunk)).read_to_end(&mut buf).ok()?;
        if buf.is_empty() {
            break;
        }
        st.offset += buf.len() as u64;
        let mut data = std::mem::take(&mut st.partial);
        data.extend_from_slice(&buf);
        let mut start = 0;
        for i in 0..data.len() {
            if data[i] == b'\n' {
                st.feed_line(kind, &data[start..i]);
                start = i + 1;
            }
        }
        if data.len() - start <= MAX_LINE {
            st.partial = data[start..].to_vec(); // a line still being written
        }
    }
    Some(st.usage(path))
}

fn home() -> Option<PathBuf> {
    std::env::var("USERPROFILE").ok().map(PathBuf::from)
}

/// Claude Code's project folder name: every character except ASCII letters and digits becomes '-'.
pub fn claude_slug(cwd: &str) -> String {
    cwd.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect()
}

fn modified_ms(p: &Path) -> u64 {
    std::fs::metadata(p).and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as u64)
}

pub(crate) fn plain_id(s: &str) -> bool {
    !s.is_empty() && s.len() <= 100 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn claude_file(projects: &Path, session_id: Option<&str>, cwd: Option<&str>, since: u64) -> Option<PathBuf> {
    if let Some(id) = session_id.filter(|s| plain_id(s)) {
        let name = format!("{id}.jsonl");
        if let Some(c) = cwd {
            let p = projects.join(claude_slug(c)).join(&name);
            if p.is_file() {
                return Some(p);
            }
        }
        // the session may have started in another folder: look in every project
        return std::fs::read_dir(projects).ok()?.flatten().map(|d| d.path().join(&name)).find(|p| p.is_file());
    }
    // no session id (hooks not set up): the newest transcript of this folder written since the agent started
    let dir = projects.join(claude_slug(cwd?));
    std::fs::read_dir(dir).ok()?.flatten().map(|d| d.path())
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl") && modified_ms(p) + 60_000 >= since)
        .max_by_key(|p| modified_ms(p))
}

/// The newest Codex rollout written since the agent started whose recorded folder is this terminal's folder.
fn codex_file(sessions: &Path, cwd: Option<&str>, since: u64) -> Option<PathBuf> {
    let cwd = cwd?.trim_end_matches('\\').to_lowercase();
    let mut found: Vec<PathBuf> = Vec::new();
    // only the date folders of the last few days: sessions/YYYY/MM/DD
    let now = SystemTime::now();
    for back in 0..3u64 {
        let t = now.checked_sub(Duration::from_secs(back * 86_400))?;
        let (y, m, d) = civil(t.duration_since(UNIX_EPOCH).ok()?.as_secs() as i64 / 86_400);
        let dir = sessions.join(format!("{y:04}")).join(format!("{m:02}")).join(format!("{d:02}"));
        if let Ok(rd) = std::fs::read_dir(dir) {
            found.extend(rd.flatten().map(|e| e.path()).filter(|p| p.extension().is_some_and(|e| e == "jsonl") && modified_ms(p) + 60_000 >= since));
        }
    }
    found.sort_by_key(|p| std::cmp::Reverse(modified_ms(p)));
    found.into_iter().find(|p| {
        let first = std::fs::File::open(p).ok().and_then(|f| {
            let mut s = String::new();
            std::io::BufRead::read_line(&mut std::io::BufReader::new(f).take(64 * 1024), &mut s).ok()?;
            serde_json::from_str::<Value>(&s).ok()
        });
        first.and_then(|v| v["payload"]["cwd"].as_str().map(|c| c.trim_end_matches('\\').to_lowercase())).is_some_and(|c| c == cwd)
    })
}

/// Days since 1970-01-01 → (year, month, day) (UTC; Codex names its folders by local date, so 3 days are scanned).
fn civil(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (yoe + era * 400 + i64::from(m <= 2), m, d)
}

/// Usage per surface id, for the agents whose session files carry token counts (Claude Code, Codex).
#[tauri::command]
pub async fn agent_usage(reqs: Vec<UsageReq>) -> HashMap<String, Usage> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(home) = home() else { return HashMap::new() };
        reqs.into_iter()
            .filter_map(|r| {
                let file = match r.kind.as_str() {
                    "claude" => claude_file(&home.join(".claude").join("projects"), r.session_id.as_deref(), r.cwd.as_deref(), r.since),
                    "codex" => codex_file(&home.join(".codex").join("sessions"), r.cwd.as_deref(), r.since),
                    _ => None,
                }?;
                Some((r.id, read_usage(&r.kind, &file)?))
            })
            .collect()
    })
    .await
    .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_transcripts_count_each_answer_once_and_incrementally() {
        let dir = std::env::temp_dir().join(format!("muxbird-usage-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("s.jsonl");
        let line = |id: &str, out: u64| format!(
            r#"{{"type":"assistant","message":{{"id":"{id}","model":"claude-sonnet-5-5","usage":{{"input_tokens":2,"output_tokens":{out},"cache_read_input_tokens":100,"cache_creation_input_tokens":50,"cache_creation":{{"ephemeral_5m_input_tokens":10,"ephemeral_1h_input_tokens":40}}}}}}}}"#
        );
        // the same answer twice (streamed pieces), a user line, a synthetic one
        let first = format!("{}\n{}\n{{\"type\":\"user\"}}\n{}\n", line("m1", 5), line("m1", 9), r#"{"type":"assistant","message":{"id":"x","model":"<synthetic>","usage":{"output_tokens":7}}}"#);
        std::fs::write(&f, &first).unwrap();
        let u = read_usage("claude", &f).unwrap();
        assert_eq!(u.by_model["claude-sonnet-5-5"], Tokens { input: 2, output: 9, cache_write: 10, cache_write1h: 40, cache_read: 100 });
        assert_eq!(u.by_model.len(), 1);
        // appended: a half-written line is held back until it's complete
        let second = line("m2", 1);
        let (a, b) = second.split_at(30);
        std::fs::write(&f, format!("{first}{a}")).unwrap();
        assert_eq!(read_usage("claude", &f).unwrap().by_model["claude-sonnet-5-5"].output, 9);
        std::fs::write(&f, format!("{first}{a}{b}\n")).unwrap();
        assert_eq!(read_usage("claude", &f).unwrap().by_model["claude-sonnet-5-5"].output, 10);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_big_file_is_read_in_parts_and_gives_the_same_totals() {
        let dir = std::env::temp_dir().join(format!("muxbird-usage-big-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("a.jsonl"), dir.join("b.jsonl"));
        let lines: String = (0..50).map(|i| format!("{{\"type\":\"assistant\",\"message\":{{\"id\":\"m{i}\",\"model\":\"claude-x\",\"usage\":{{\"input_tokens\":1,\"output_tokens\":2}}}}}}
")).collect();
        std::fs::write(&a, &lines).unwrap();
        std::fs::write(&b, &lines).unwrap();
        let whole = read_usage_in("claude", &a, u64::MAX).unwrap().by_model;
        let parts = read_usage_in("claude", &b, 37).unwrap().by_model; // chunks that cut lines (and characters) anywhere
        assert_eq!(whole, parts);
        assert_eq!(parts["claude-x"].output, 100);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn codex_uses_the_running_total_and_the_turn_model() {
        let dir = std::env::temp_dir().join(format!("muxbird-usage-cx-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("rollout-1.jsonl");
        let tc = |i: u64, c: u64, o: u64| format!(r#"{{"type":"event_msg","payload":{{"type":"token_count","info":{{"total_token_usage":{{"input_tokens":{i},"cached_input_tokens":{c},"output_tokens":{o}}}}}}}}}"#);
        std::fs::write(&f, format!("{{\"type\":\"session_meta\",\"payload\":{{\"cwd\":\"C:\\\\x\"}}}}\n{{\"type\":\"turn_context\",\"payload\":{{\"model\":\"gpt-5.3-codex\"}}}}\n{}\n{}\n{{\"type\":\"event_msg\",\"payload\":{{\"type\":\"token_count\",\"info\":null}}}}\n", tc(100, 60, 5), tc(300, 250, 20))).unwrap();
        let u = read_usage("codex", &f).unwrap();
        assert_eq!(u.by_model["gpt-5.3-codex"], Tokens { input: 50, output: 20, cache_write: 0, cache_write1h: 0, cache_read: 250 });
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn slugs_and_dates() {
        assert_eq!(claude_slug(r"C:\Users\Alex\.claude\jobs\abc123\tmp\repo"), "C--Users-Alex--claude-jobs-abc123-tmp-repo");
        assert_eq!(civil(0), (1970, 1, 1));
        assert_eq!(civil(20_423), (2025, 12, 1));
        assert_eq!(civil(19_782), (2024, 2, 29));
    }
}
