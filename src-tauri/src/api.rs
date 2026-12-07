// Named-pipe API for the `mb` CLI. Each connection carries one JSON request line and gets one
// JSON response line. The app state lives in the frontend, so requests are forwarded there as
// the `api-request` event and answered through the `api_reply` command.
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::sync::oneshot;

// test builds set MUXBIRD_TEST_PIPE when compiling; the constant itself is never edited
const PIPE: &str = match option_env!("MUXBIRD_TEST_PIPE") { Some(p) => p, None => r"\\.\pipe\muxbird" };
const MAX_REQUEST: u64 = 1 << 20; // 1 MB
const TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct ApiState(Mutex<HashMap<String, oneshot::Sender<Value>>>);

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let first = create_pipe(true);
        let mut server = match first {
            Ok(s) => s,
            Err(e) => {
                // another Muxbird already serves the pipe: keep running without the API
                crate::log::warn(&format!("API pipe not started ({e}); another instance probably owns it"));
                return;
            }
        };
        loop {
            if server.connect().await.is_err() {
                // a client that vanished mid-connect: replace the instance and keep going
                match next_instance() {
                    Some(s) => server = s,
                    None => return,
                }
                continue;
            }
            // create the next instance before serving this one, so several calls can run at once
            let Some(next) = next_instance() else { return };
            let connected = std::mem::replace(&mut server, next);
            let app = app.clone();
            tauri::async_runtime::spawn(async move { serve(app, connected).await });
        }
    });
}

/// The pipe's access list: only the user Muxbird runs as (not "Everyone", not other accounts).
fn pipe_sddl() -> Option<String> {
    use windows::Win32::Foundation::{CloseHandle, HANDLE, HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::ConvertSidToStringSidW;
    use windows::Win32::Security::{GetTokenInformation, TOKEN_QUERY, TOKEN_USER, TokenUser};
    use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).ok()?;
        let mut buf = vec![0u8; 512];
        let mut len = 0u32;
        let got = GetTokenInformation(token, TokenUser, Some(buf.as_mut_ptr().cast()), buf.len() as u32, &mut len);
        let _ = CloseHandle(token);
        got.ok()?;
        let user = &*(buf.as_ptr() as *const TOKEN_USER);
        let mut wide = windows::core::PWSTR::null();
        ConvertSidToStringSidW(user.User.Sid, &mut wide).ok()?;
        let sid = wide.to_string().ok();
        let _ = LocalFree(Some(HLOCAL(wide.0.cast())));
        // D:P = protected (no inherited entries); GA = all access, for this user's SID only
        sid.map(|s| format!("D:P(A;;GA;;;{s})"))
    }
}

/// One pipe instance, restricted to the current user and to local clients. If the access list can't be built the
/// pipe is NOT created (a pipe open to everyone is worse than no `mb`).
fn create_pipe(first: bool) -> std::io::Result<NamedPipeServer> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Authorization::{ConvertStringSecurityDescriptorToSecurityDescriptorW, SDDL_REVISION_1};
    use windows::Win32::Security::{PSECURITY_DESCRIPTOR, SECURITY_ATTRIBUTES};
    let sddl = pipe_sddl().ok_or_else(|| std::io::Error::other("couldn't read the current user's SID"))?;
    let wide: Vec<u16> = sddl.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        let mut sd = PSECURITY_DESCRIPTOR::default();
        ConvertStringSecurityDescriptorToSecurityDescriptorW(windows::core::PCWSTR(wide.as_ptr()), SDDL_REVISION_1, &mut sd, None)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
        let mut sa = SECURITY_ATTRIBUTES { nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32, lpSecurityDescriptor: sd.0, bInheritHandle: false.into() };
        let mut opts = ServerOptions::new();
        opts.first_pipe_instance(first).reject_remote_clients(true);
        let made = opts.create_with_security_attributes_raw(PIPE, (&mut sa as *mut SECURITY_ATTRIBUTES).cast());
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        made
    }
}

fn next_instance() -> Option<NamedPipeServer> {
    create_pipe(false)
        .inspect_err(|e| crate::log::error(&format!("API pipe stopped ({e})")))
        .ok()
}

async fn serve(app: AppHandle, pipe: NamedPipeServer) {
    let (read, mut write) = tokio::io::split(pipe);
    let mut line = String::new();
    // a program that connects and never sends a line must not hold this task and pipe instance for ever
    let response = match tokio::time::timeout(TIMEOUT, BufReader::new(read.take(MAX_REQUEST)).read_line(&mut line)).await {
        Ok(Ok(_)) => handle(&app, &line).await,
        Ok(Err(e)) => json!({ "ok": false, "error": format!("read failed: {e}") }),
        Err(_) => json!({ "ok": false, "error": "no request received" }),
    };
    let mut out = response.to_string();
    out.push('\n');
    let _ = write.write_all(out.as_bytes()).await;
    let _ = write.flush().await;
}

/// The pipe is a trust boundary (any local program can write to it): check the request's shape before
/// anything reaches the frontend. Returns (request, cmd, reply timeout).
fn validate(line: &str) -> Result<(Value, String, Duration), String> {
    let req = serde_json::from_str::<Value>(line).map_err(|_| "invalid JSON request".to_string())?;
    let cmd = req["cmd"].as_str().ok_or("missing cmd")?.to_string();
    if cmd.is_empty() || cmd.len() > 64 || !cmd.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') {
        return Err("bad cmd".into());
    }
    if !(req["args"].is_object() || req["args"].is_null()) {
        return Err("args must be an object".into());
    }
    match &req["caller_pane"] {
        Value::Null => {}
        Value::String(s) if s.len() <= 64 && s.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') => {}
        _ => return Err("bad caller_pane".into()),
    }
    // `mb browser wait/screenshot` can legitimately take a while (capped at 10 minutes, no overflow)
    let timeout = if cmd == "browser" {
        let ms = req["args"]["flags"]["timeout-ms"].as_str().and_then(|s| s.parse::<u64>().ok()).unwrap_or(10_000);
        Duration::from_millis(ms.clamp(30_000, 600_000) + 5_000)
    } else if cmd == "spawn" || cmd == "usage" || cmd == "dispatch" || cmd == "snapshot" {
        Duration::from_secs(90) // worktrees + N shells starting; usage reads session files first
    } else {
        TIMEOUT
    };
    Ok((req, cmd, timeout))
}

async fn handle(app: &AppHandle, line: &str) -> Value {
    let (req, cmd, timeout) = match validate(line) {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "error": e }),
    };
    let req_id = uuid::Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    let state = app.state::<ApiState>();
    state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(req_id.clone(), tx);
    let payload = json!({ "reqId": req_id, "cmd": cmd, "args": req["args"], "callerPane": req["caller_pane"] });
    if app.emit("api-request", payload).is_err() {
        state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&req_id);
        return json!({ "ok": false, "error": "app not ready" });
    }
    match tokio::time::timeout(timeout, rx).await {
        Ok(Ok(resp)) => resp,
        _ => {
            state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&req_id);
            json!({ "ok": false, "error": "timeout" })
        }
    }
}

#[tauri::command]
pub fn api_reply(state: State<ApiState>, req_id: String, response: Value) {
    if let Some(tx) = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&req_id) {
        let _ = tx.send(response);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pipe_name_is_the_documented_one() {
        // a test build once shipped with "muxbird-test" (1.8.0)
        if option_env!("MUXBIRD_TEST_PIPE").is_none() { assert_eq!(PIPE, r"\\.\pipe\muxbird"); }
    }


    #[test]
    fn garbage_requests_are_rejected_not_panicking() {
        let long = format!(r#"{{"cmd":"{}"}}"#, "a".repeat(65));
        let bad = [
            "", "\n", "null", "[]", "42", r#""list""#, "{", "{}", r#"{"cmd":5}"#, r#"{"cmd":""}"#,
            r#"{"cmd":"LIST"}"#, r#"{"cmd":"list; rm"}"#, long.as_str(),
            r#"{"cmd":"list","args":[1,2]}"#, r#"{"cmd":"list","args":"x"}"#,
            r#"{"cmd":"list","caller_pane":7}"#, r#"{"cmd":"list","caller_pane":"../../x"}"#,
            "\u{0}\u{1}\u{ff}", "{\"cmd\":\"li\u{130}st\"}",
        ];
        for line in bad {
            assert!(validate(line).is_err(), "accepted {line:?}");
        }
        // pseudo-random text: never a panic
        let mut x: u32 = 12345;
        for _ in 0..2000 {
            let n = x % 64;
            let s: String = (0..n)
                .map(|_| {
                    x = x.wrapping_mul(1_103_515_245).wrapping_add(12345);
                    char::from((x >> 16) as u8)
                })
                .collect();
            let _ = validate(&s);
        }
    }

    #[test]
    fn the_pipe_is_for_the_current_user_only() {
        let sddl = pipe_sddl().expect("sid");
        assert!(sddl.starts_with("D:P(A;;GA;;;S-1-5-") && sddl.matches('(').count() == 1, "{sddl}");
    }

    #[test]
    fn good_requests_and_capped_timeouts() {
        let (_, cmd, t) = validate(r#"{"cmd":"list","args":{},"caller_pane":"3f2a9c1e-0000-4000-8000-000000000000"}"#).unwrap();
        assert_eq!((cmd.as_str(), t), ("list", TIMEOUT));
        let (_, _, t) = validate(r#"{"cmd":"browser","args":{"flags":{"timeout-ms":"18446744073709551615"}}}"#).unwrap();
        assert_eq!(t, Duration::from_millis(605_000));
        let (_, _, t) = validate(r#"{"cmd":"browser","args":{"flags":{"timeout-ms":"60000"}}}"#).unwrap();
        assert_eq!(t, Duration::from_millis(65_000));
    }
}
