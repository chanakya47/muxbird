// Phone alerts (opt-in): one JSON POST to an ntfy server (https://ntfy.sh or self-hosted). Sent with Windows' own
// WinHTTP (system proxy settings included), so no HTTP client is added. Failures are logged and returned; the
// caller never waits on it for anything else.
use windows::core::{w, HSTRING, PCWSTR};
use windows::Win32::Networking::WinHttp::*;

/// ntfy topics: letters, digits, - and _ (1–64).
pub fn valid_topic(t: &str) -> bool {
    !t.is_empty() && t.len() <= 64 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The server must be a plain http(s) base URL without query or fragment.
pub fn server_url(s: &str) -> Result<tauri::Url, String> {
    let u = tauri::Url::parse(s.trim()).map_err(|_| format!("not a valid server address: {s}"))?;
    if !matches!(u.scheme(), "https" | "http") || u.host_str().is_none() || u.query().is_some() || u.fragment().is_some() {
        return Err(format!("the server must be an http(s) address like https://ntfy.sh, not {s}"));
    }
    Ok(u)
}

/// The JSON ntfy publishes (POST to the server's root, topic in the body).
pub fn body(topic: &str, title: &str, message: &str) -> String {
    serde_json::json!({ "topic": topic, "title": title, "message": message, "tags": ["bird"], "priority": 4 }).to_string()
}

#[tauri::command]
pub async fn phone_send(server: String, topic: String, title: String, message: String) -> Result<u16, String> {
    let url = server_url(&server)?;
    if !valid_topic(&topic) {
        return Err("the topic may only contain letters, digits, - and _".into());
    }
    let b = body(&topic, &title.chars().take(200).collect::<String>(), &message.chars().take(1000).collect::<String>());
    let r = tauri::async_runtime::spawn_blocking(move || post(&url, b.as_bytes())).await.map_err(|e| e.to_string())?;
    match &r {
        Ok(code) if (200..300).contains(code) => crate::log::info(&format!("phone alert sent ({code})")),
        Ok(code) => crate::log::warn(&format!("phone alert: the server answered {code}")),
        Err(e) => crate::log::warn(&format!("phone alert not sent: {e}")),
    }
    r
}

struct Handle(*mut core::ffi::c_void);
impl Drop for Handle {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = WinHttpCloseHandle(self.0);
            }
        }
    }
}

fn last_error(what: &str) -> String {
    format!("{what} failed ({})", windows::core::Error::from_thread().message())
}

/// One POST with a JSON body; returns the HTTP status. 5 s connect/send, 10 s receive.
fn post(url: &tauri::Url, body: &[u8]) -> Result<u16, String> {
    let https = url.scheme() == "https";
    let host = url.host_str().ok_or("no host")?;
    let port = url.port_or_known_default().unwrap_or(if https { 443 } else { 80 });
    let path = HSTRING::from(url.path());
    unsafe {
        let session = Handle(WinHttpOpen(w!("Muxbird"), WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, PCWSTR::null(), PCWSTR::null(), 0));
        if session.0.is_null() {
            return Err(last_error("WinHttpOpen"));
        }
        WinHttpSetTimeouts(session.0, 5000, 5000, 5000, 10000).map_err(|e| e.to_string())?;
        let conn = Handle(WinHttpConnect(session.0, &HSTRING::from(host), port, 0));
        if conn.0.is_null() {
            return Err(last_error("connecting"));
        }
        let flags = if https { WINHTTP_FLAG_SECURE } else { WINHTTP_OPEN_REQUEST_FLAGS(0) };
        let req = Handle(WinHttpOpenRequest(conn.0, w!("POST"), &path, PCWSTR::null(), PCWSTR::null(), std::ptr::null(), flags));
        if req.0.is_null() {
            return Err(last_error("opening the request"));
        }
        let headers: Vec<u16> = "Content-Type: application/json\r\n".encode_utf16().collect();
        WinHttpSendRequest(req.0, Some(&headers), Some(body.as_ptr() as *const _), body.len() as u32, body.len() as u32, 0)
            .map_err(|e| format!("sending failed ({})", e.message()))?;
        WinHttpReceiveResponse(req.0, std::ptr::null_mut()).map_err(|e| format!("no answer ({})", e.message()))?;
        let mut status: u32 = 0;
        let mut size = std::mem::size_of::<u32>() as u32;
        WinHttpQueryHeaders(
            req.0,
            WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            PCWSTR::null(),
            Some(&mut status as *mut u32 as *mut _),
            &mut size,
            std::ptr::null_mut(),
        )
        .map_err(|e| e.to_string())?;
        Ok(status as u16)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn topics_servers_and_body() {
        assert!(valid_topic("muxbird-a1b2c3d4e5f6g7h8"));
        for bad in ["", "a b", "x/y", "ü", &"a".repeat(65)] {
            assert!(!valid_topic(bad), "{bad}");
        }
        assert!(server_url("https://ntfy.sh").is_ok());
        assert!(server_url("http://192.168.1.5:8080/ntfy").is_ok());
        for bad in ["ntfy.sh", "ftp://x", "https://x?y=1", "file:///c:/x"] {
            assert!(server_url(bad).is_err(), "{bad}");
        }
        let v: serde_json::Value = serde_json::from_str(&body("t", "Claude needs you — W / \"chat\"", "")).unwrap();
        assert_eq!(v["topic"], "t");
        assert_eq!(v["title"], "Claude needs you — W / \"chat\"");
    }
}
