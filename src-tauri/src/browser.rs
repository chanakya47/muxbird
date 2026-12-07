// Browser surfaces: each one is a native WebView2 child webview laid over a placeholder <div> in the
// main window. Automation goes through WebView2's CallDevToolsProtocolMethod (CDP per webview, no
// remote-debugging port). Browser webviews get no Tauri permissions (capabilities target only "main").
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, State, Webview, WebviewBuilder, WebviewUrl};
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::{
    AcceleratorKeyPressedEventHandler, CallDevToolsProtocolMethodCompletedHandler, DevToolsProtocolEventReceivedEventHandler,
    DocumentTitleChangedEventHandler, FocusChangedEventHandler, HistoryChangedEventHandler, NavigationCompletedEventHandler,
    NavigationStartingEventHandler, SourceChangedEventHandler, take_pwstr,
};
use windows::core::{BOOL, HSTRING, PWSTR};

const HELPERS: &str = include_str!("../browser/helpers.js");
const RING: usize = 500;

#[derive(Default)]
pub struct BrowserView {
    console: VecDeque<Value>,
    errors: VecDeque<Value>,
    dialog: Option<Value>, // the pending JS dialog (Page.javascriptDialogOpening params)
}

#[derive(Default)]
pub struct BrowserState(pub Mutex<HashMap<String, BrowserView>>);

fn label(surface_id: &str) -> String {
    format!("browser-{surface_id}")
}

fn webview(app: &AppHandle, surface_id: &str) -> Result<Webview, String> {
    app.get_webview(&label(surface_id)).ok_or_else(|| format!("no browser surface '{surface_id}'"))
}

/// One shared profile for every browser surface, separate from the main UI's data.
fn profile_dir() -> Option<PathBuf> {
    crate::data::dir("browser-profile")
}

// --- URL normalisation (address bar + CLI) ----------------------------------------------------

/// `example.com` → https://example.com, `localhost:3000` → http://localhost:3000,
/// anything else without a scheme → a search (`search`: the config's URL with `{query}`; default Google).
pub fn normalize_url(input: &str, search: Option<&str>) -> String {
    let s = input.trim();
    if s.is_empty() {
        return "about:blank".into();
    }
    let lower = s.to_ascii_lowercase();
    if lower.contains("://") || ["about:", "data:", "file:", "javascript:"].iter().any(|p| lower.starts_with(p)) {
        return s.to_string();
    }
    let host = lower.split(['/', '?', '#']).next().unwrap_or("");
    let host_only = host.rsplit_once(':').filter(|(_, p)| p.chars().all(|c| c.is_ascii_digit())).map_or(host, |(h, _)| h);
    let local = ["localhost", "127.0.0.1", "0.0.0.0", "[::1]"].contains(&host_only);
    if local {
        return format!("http://{s}");
    }
    if !s.contains(char::is_whitespace) && host_only.contains('.') && !host_only.starts_with('.') && !host_only.ends_with('.') {
        return format!("https://{s}");
    }
    let q: String = s
        .bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            b' ' => "+".into(),
            _ => format!("%{b:02X}"),
        })
        .collect();
    search.filter(|s| s.contains("{query}")).unwrap_or("https://www.google.com/search?q={query}").replace("{query}", &q)
}

// --- shortcuts that belong to the app while a page has focus -----------------------------------

unsafe extern "system" {
    fn GetKeyState(vk: i32) -> i16;
}
fn key_down(vk: i32) -> bool {
    unsafe { GetKeyState(vk) < 0 }
}

/// Windows virtual-key code → KeyboardEvent.code (every key the config's key syntax can name).
pub fn vk_to_code(vk: u32) -> Option<String> {
    Some(match vk {
        0x41..=0x5A => format!("Key{}", char::from_u32(vk)?),
        0x30..=0x39 => format!("Digit{}", vk - 0x30),
        0x70..=0x87 => format!("F{}", vk - 0x6F),
        _ => match vk {
            0x08 => "Backspace",
            0x09 => "Tab",
            0x0D => "Enter",
            0x1B => "Escape",
            0x20 => "Space",
            0x21 => "PageUp",
            0x22 => "PageDown",
            0x23 => "End",
            0x24 => "Home",
            0x25 => "ArrowLeft",
            0x26 => "ArrowUp",
            0x27 => "ArrowRight",
            0x28 => "ArrowDown",
            0x2D => "Insert",
            0x2E => "Delete",
            0xBA => "Semicolon",
            0xBB => "Equal",
            0xBC => "Comma",
            0xBD => "Minus",
            0xBE => "Period",
            0xBF => "Slash",
            0xC0 => "Backquote",
            0xDB => "BracketLeft",
            0xDC => "Backslash",
            0xDD => "BracketRight",
            0xDE => "Quote",
            _ => return None,
        }
        .into(),
    })
}

/// The keys (or chord prefixes) the app owns while a page has focus, as canonical strings
/// ("ctrl+alt+shift+KeyT"). The frontend's action registry sends them at startup and after a config reload.
static APP_KEYS: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[tauri::command]
pub fn set_app_shortcuts(keys: Vec<String>) {
    *APP_KEYS.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = keys;
}

/// Same canonical form as `canonical()` in src/keys.ts.
pub fn canonical_key(code: &str, ctrl: bool, shift: bool, alt: bool) -> String {
    format!("{}{}{}{code}", if ctrl { "ctrl+" } else { "" }, if alt { "alt+" } else { "" }, if shift { "shift+" } else { "" })
}

pub fn is_app_shortcut(code: &str, ctrl: bool, shift: bool, alt: bool) -> bool {
    let k = canonical_key(code, ctrl, shift, alt);
    APP_KEYS.lock().unwrap_or_else(std::sync::PoisonError::into_inner).iter().any(|x| *x == k)
}

// --- CDP -----------------------------------------------------------------------------------------

/// Calls a CDP method on that surface's webview and returns the JSON result.
pub async fn cdp(app: &AppHandle, surface_id: &str, method: &str, params: Value) -> Result<Value, String> {
    let wv = webview(app, surface_id)?;
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<String, String>>();
    let (method, params) = (method.to_string(), params.to_string());
    wv.with_webview(move |pw| unsafe {
        let core = match pw.controller().CoreWebView2() {
            Ok(c) => c,
            Err(e) => {
                let _ = tx.send(Err(e.to_string()));
                return;
            }
        };
        let tx = std::sync::Arc::new(Mutex::new(Some(tx)));
        let tx2 = tx.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
            if let Some(tx) = tx2.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take() {
                let _ = tx.send(hr.map(|_| json).map_err(|e| format!("{e}")));
            }
            Ok(())
        }));
        if let Err(e) = core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &handler)
            && let Some(tx) = tx.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
        {
            let _ = tx.send(Err(e.to_string()));
        }
    })
    .map_err(|e| e.to_string())?;
    let json = tokio::time::timeout(Duration::from_secs(30), rx)
        .await
        .map_err(|_| "browser did not answer (timeout)".to_string())?
        .map_err(|_| "browser call dropped".to_string())??;
    let v: Value = serde_json::from_str(&json).unwrap_or(Value::Null);
    if let Some(err) = v.get("exceptionDetails") {
        let msg = err["exception"]["description"].as_str().or(err["text"].as_str()).unwrap_or("script error");
        return Err(msg.to_string());
    }
    Ok(v)
}

/// Evaluates an expression (awaiting promises) and returns its value.
pub async fn eval(app: &AppHandle, surface_id: &str, expression: &str) -> Result<Value, String> {
    let r = cdp(app, surface_id, "Runtime.evaluate", json!({ "expression": expression, "returnByValue": true, "awaitPromise": true })).await?;
    Ok(r["result"]["value"].clone())
}

// --- lifecycle ---------------------------------------------------------------------------------------

fn pwstr(f: impl FnOnce(*mut PWSTR) -> windows::core::Result<()>) -> String {
    let mut p = PWSTR::null();
    if f(&mut p).is_ok() { take_pwstr(p) } else { String::new() }
}

/// Emits `browser-state` for that webview. Back/forward come from CDP's navigation history:
/// `ICoreWebView2::CanGoBack` reported false here even with a page to go back to.
unsafe fn emit_state(app: &AppHandle, surface_id: &str, core: &ICoreWebView2, loading: Option<bool>) {
    let url = pwstr(|p| unsafe { core.Source(p) });
    let title = pwstr(|p| unsafe { core.DocumentTitle(p) });
    let (mut back, mut fwd) = (BOOL(0), BOOL(0));
    let _ = unsafe { core.CanGoBack(&mut back) };
    let _ = unsafe { core.CanGoForward(&mut fwd) };
    let mut payload = json!({ "surfaceId": surface_id, "url": url, "title": title, "canGoBack": back.as_bool(), "canGoForward": fwd.as_bool() });
    if let Some(l) = loading {
        payload["loading"] = json!(l);
    }
    let (app2, fallback) = (app.clone(), payload.clone());
    let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |hr, json| {
        if hr.is_ok()
            && let Ok(h) = serde_json::from_str::<Value>(&json)
            && let (Some(i), Some(n)) = (h["currentIndex"].as_i64(), h["entries"].as_array().map(|e| e.len() as i64))
        {
            payload["canGoBack"] = json!(i > 0);
            payload["canGoForward"] = json!(i + 1 < n);
        }
        let _ = app2.emit("browser-state", payload);
        Ok(())
    }));
    if unsafe { core.CallDevToolsProtocolMethod(&HSTRING::from("Page.getNavigationHistory"), &HSTRING::from("{}"), &handler) }.is_err() {
        let _ = app.emit("browser-state", fallback);
    }
}

/// Subscribes to a CDP event; `f(params)` runs on the UI thread.
unsafe fn on_cdp_event(core: &ICoreWebView2, event: &str, f: impl FnMut(Value) + 'static) {
    let Ok(receiver) = (unsafe { core.GetDevToolsProtocolEventReceiver(&HSTRING::from(event)) }) else { return };
    let mut f = f;
    let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
        if let Some(args) = args {
            let json = pwstr(|p| unsafe { args.ParameterObjectAsJson(p) });
            f(serde_json::from_str(&json).unwrap_or(Value::Null));
        }
        Ok(())
    }));
    let mut token = 0i64;
    let _ = unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token) };
}

fn push_ring(q: &mut VecDeque<Value>, v: Value) {
    q.push_back(v);
    while q.len() > RING {
        q.pop_front();
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn browser_create(
    app: AppHandle,
    state: State<'_, BrowserState>,
    surface_id: String,
    url: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    visible: bool,
    search_url: Option<String>,
) -> Result<(), String> {
    let window = app.get_window("main").ok_or("no main window")?;
    let target = normalize_url(&url, search_url.as_deref()).parse().map_err(|e| format!("bad url: {e}"))?;
    let id = surface_id.clone();
    let app_nw = app.clone();
    let mut builder = WebviewBuilder::new(label(&surface_id), WebviewUrl::External(target))
        .disable_drag_drop_handler() // a file dropped on a web page goes to the page, as in a normal browser
        // target=_blank / window.open → a new browser tab in the same pane, never a popup window
        .on_new_window(move |url, _| {
            let _ = app_nw.emit("browser-new-window", json!({ "surfaceId": id, "url": url.to_string() }));
            tauri::webview::NewWindowResponse::Deny
        });
    if let Some(dir) = profile_dir() {
        builder = builder.data_directory(dir);
    }
    let wv = window
        .add_child(builder, LogicalPosition::new(x, y), LogicalSize::new(w.max(1.0), h.max(1.0)))
        .map_err(|e| e.to_string())?;
    if !visible {
        let _ = wv.hide();
    }
    state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).insert(surface_id.clone(), BrowserView::default());

    let app2 = app.clone();
    let sid = surface_id.clone();
    if let Err(e) = wv.with_webview(move |pw| unsafe { wire(app2, sid, pw.controller()) }) {
        state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&surface_id);
        let _ = wv.close();
        return Err(e.to_string());
    }

    // CDP domains for console/errors/dialogs, and the helper script on every page
    let _ = cdp(&app, &surface_id, "Runtime.enable", json!({})).await;
    let _ = cdp(&app, &surface_id, "Page.enable", json!({})).await;
    let _ = cdp(&app, &surface_id, "Page.addScriptToEvaluateOnNewDocument", json!({ "source": HELPERS })).await;
    let _ = cdp(&app, &surface_id, "Runtime.evaluate", json!({ "expression": HELPERS })).await;
    // closed while this was still starting (browser_close ran before the entry above existed): no stale entry stays behind (run 23b Q8)
    if webview(&app, &surface_id).is_err() {
        state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&surface_id);
    }
    Ok(())
}

/// Event handlers for one browser webview (runs on the UI thread).
unsafe fn wire(app: AppHandle, sid: String, controller: ICoreWebView2Controller) {
    let Ok(core) = (unsafe { controller.CoreWebView2() }) else { return };
    let mut token = 0i64;
    unsafe {
        // devtools for browser surfaces even in release builds (the main UI keeps them off)
        if let Ok(settings) = core.Settings() {
            let _ = settings.SetAreDevToolsEnabled(true);
        }

        let (a, s) = (app.clone(), sid.clone());
        let h = NavigationStartingEventHandler::create(Box::new(move |wv, _| {
            if let Some(wv) = wv {
                emit_state(&a, &s, &wv, Some(true));
            }
            Ok(())
        }));
        let _ = core.add_NavigationStarting(&h, &mut token);
        let (a, s) = (app.clone(), sid.clone());
        let h = NavigationCompletedEventHandler::create(Box::new(move |wv, _| {
            if let Some(wv) = wv {
                emit_state(&a, &s, &wv, Some(false));
            }
            Ok(())
        }));
        let _ = core.add_NavigationCompleted(&h, &mut token);
        let (a, s) = (app.clone(), sid.clone());
        let h = SourceChangedEventHandler::create(Box::new(move |wv, _| {
            if let Some(wv) = wv {
                emit_state(&a, &s, &wv, None);
            }
            Ok(())
        }));
        let _ = core.add_SourceChanged(&h, &mut token);
        let (a, s) = (app.clone(), sid.clone());
        let h = HistoryChangedEventHandler::create(Box::new(move |wv, _| {
            if let Some(wv) = wv {
                emit_state(&a, &s, &wv, None);
            }
            Ok(())
        }));
        let _ = core.add_HistoryChanged(&h, &mut token);
        let (a, s) = (app.clone(), sid.clone());
        let h = DocumentTitleChangedEventHandler::create(Box::new(move |wv, _| {
            if let Some(wv) = wv {
                emit_state(&a, &s, &wv, None);
            }
            Ok(())
        }));
        let _ = core.add_DocumentTitleChanged(&h, &mut token);

        // clicking into the page makes this surface active
        let (a, s) = (app.clone(), sid.clone());
        let h = FocusChangedEventHandler::create(Box::new(move |_, _| {
            let _ = a.emit("browser-focus", json!({ "surfaceId": s }));
            Ok(())
        }));
        let _ = controller.add_GotFocus(&h, &mut token);

        // app shortcuts still work while the page has focus
        let (a, s) = (app.clone(), sid.clone());
        let h = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
            let mut vk = 0u32;
            args.KeyEventKind(&mut kind)?;
            args.VirtualKey(&mut vk)?;
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                return Ok(());
            }
            let (ctrl, shift, alt) = (key_down(0x11), key_down(0x10), key_down(0x12));
            // AltGr arrives as Ctrl+Alt with the right Alt key down: it types characters (@, €, {), never a shortcut.
            // shortcut: on a US layout a real Ctrl+RightAlt combo is ignored too; use the left Alt for those
            let altgr = ctrl && alt && key_down(0xA5);
            if !altgr
                && let Some(code) = vk_to_code(vk)
                && is_app_shortcut(&code, ctrl, shift, alt)
            {
                args.SetHandled(true)?;
                let _ = a.emit("browser-shortcut", json!({ "surfaceId": s, "code": code, "ctrl": ctrl, "shift": shift, "alt": alt }));
            }
            Ok(())
        }));
        let _ = controller.add_AcceleratorKeyPressed(&h, &mut token);

        // console messages, page errors, JS dialogs
        let (a, s) = (app.clone(), sid.clone());
        on_cdp_event(&core, "Runtime.consoleAPICalled", move |p| {
            let text = p["args"]
                .as_array()
                .map(|args| {
                    args.iter()
                        .map(|x| x["value"].as_str().map(str::to_string).unwrap_or_else(|| {
                            x.get("value").map(|v| v.to_string()).or(x["description"].as_str().map(str::to_string)).unwrap_or_default()
                        }))
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            let entry = json!({ "level": p["type"], "text": text, "time": p["timestamp"] });
            if let Some(v) = a.state::<BrowserState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_mut(&s) {
                push_ring(&mut v.console, entry);
            }
        });
        let (a, s) = (app.clone(), sid.clone());
        on_cdp_event(&core, "Runtime.exceptionThrown", move |p| {
            let d = &p["exceptionDetails"];
            let text = d["exception"]["description"].as_str().or(d["text"].as_str()).unwrap_or("error").to_string();
            let entry = json!({ "text": text, "url": d["url"], "line": d["lineNumber"], "time": p["timestamp"] });
            if let Some(v) = a.state::<BrowserState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_mut(&s) {
                push_ring(&mut v.errors, entry);
            }
        });
        let (a, s) = (app.clone(), sid.clone());
        on_cdp_event(&core, "Page.javascriptDialogOpening", move |p| {
            if let Some(v) = a.state::<BrowserState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_mut(&s) {
                v.dialog = Some(p.clone());
            }
            // nobody answers within 30s → dismiss it, so the page doesn't hang forever
            let (a2, s2) = (a.clone(), s.clone());
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(30)).await;
                let still = a2.state::<BrowserState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&s2).is_some_and(|v| v.dialog.as_ref() == Some(&p));
                if still {
                    let _ = answer_dialog(&a2, &s2, false, None).await;
                }
            });
        });
        let (a, s) = (app.clone(), sid.clone());
        on_cdp_event(&core, "Page.javascriptDialogClosed", move |_| {
            if let Some(v) = a.state::<BrowserState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_mut(&s) {
                v.dialog = None;
            }
        });
    }
}

async fn answer_dialog(app: &AppHandle, surface_id: &str, accept: bool, text: Option<String>) -> Result<(), String> {
    let mut params = json!({ "accept": accept });
    if let Some(t) = text {
        params["promptText"] = json!(t);
    }
    cdp(app, surface_id, "Page.handleJavaScriptDialog", params).await?;
    if let Some(v) = app.state::<BrowserState>().0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get_mut(surface_id) {
        v.dialog = None;
    }
    Ok(())
}

// --- commands --------------------------------------------------------------------------------------

#[tauri::command]
pub async fn browser_set_bounds(app: AppHandle, surface_id: String, x: f64, y: f64, w: f64, h: f64) -> Result<(), String> {
    let wv = webview(&app, &surface_id)?;
    wv.set_position(LogicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    wv.set_size(LogicalSize::new(w.max(1.0), h.max(1.0))).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_show(app: AppHandle, surface_id: String, visible: bool) -> Result<(), String> {
    let wv = webview(&app, &surface_id)?;
    if visible { wv.show() } else { wv.hide() }.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_focus(app: AppHandle, surface_id: String) -> Result<(), String> {
    webview(&app, &surface_id)?.set_focus().map_err(|e| e.to_string())
}

/// Gives native keyboard focus back to the main UI (after a web page had it).
#[tauri::command]
pub async fn browser_focus_main(app: AppHandle) -> Result<(), String> {
    app.get_webview("main").ok_or("no main webview")?.set_focus().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_navigate(app: AppHandle, surface_id: String, url: String, search_url: Option<String>) -> Result<String, String> {
    let target = normalize_url(&url, search_url.as_deref());
    webview(&app, &surface_id)?.navigate(target.parse().map_err(|e| format!("bad url: {e}"))?).map_err(|e| e.to_string())?;
    Ok(target)
}

#[tauri::command]
pub async fn browser_back(app: AppHandle, surface_id: String) -> Result<(), String> {
    eval(&app, &surface_id, "history.back()").await.map(|_| ())
}

#[tauri::command]
pub async fn browser_forward(app: AppHandle, surface_id: String) -> Result<(), String> {
    eval(&app, &surface_id, "history.forward()").await.map(|_| ())
}

#[tauri::command]
pub async fn browser_reload(app: AppHandle, surface_id: String, hard: bool) -> Result<(), String> {
    cdp(&app, &surface_id, "Page.reload", json!({ "ignoreCache": hard })).await.map(|_| ())
}

#[tauri::command]
pub async fn browser_stop(app: AppHandle, surface_id: String) -> Result<(), String> {
    cdp(&app, &surface_id, "Page.stopLoading", json!({})).await.map(|_| ())
}

#[tauri::command]
pub async fn browser_zoom(app: AppHandle, surface_id: String, factor: f64) -> Result<(), String> {
    webview(&app, &surface_id)?.set_zoom(factor.clamp(0.25, 3.0)).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_devtools(app: AppHandle, surface_id: String) -> Result<(), String> {
    webview(&app, &surface_id)?
        .with_webview(|pw| unsafe {
            if let Ok(core) = pw.controller().CoreWebView2() {
                let _ = core.OpenDevToolsWindow();
            }
        })
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browser_close(app: AppHandle, state: State<'_, BrowserState>, surface_id: String) -> Result<(), String> {
    state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).remove(&surface_id);
    if let Ok(wv) = webview(&app, &surface_id) {
        wv.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn browser_cdp(app: AppHandle, surface_id: String, method: String, params_json: String) -> Result<String, String> {
    let params: Value = serde_json::from_str(&params_json).map_err(|e| format!("params are not JSON: {e}"))?;
    Ok(cdp(&app, &surface_id, &method, params).await?.to_string())
}

/// console list|clear, errors list|clear
#[tauri::command]
pub fn browser_logs(state: State<'_, BrowserState>, surface_id: String, kind: String, clear: bool) -> Result<Vec<Value>, String> {
    let mut map = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
    let v = map.get_mut(&surface_id).ok_or("no such browser surface")?;
    let q = if kind == "errors" { &mut v.errors } else { &mut v.console };
    let out: Vec<Value> = q.iter().cloned().collect();
    if clear {
        q.clear();
    }
    Ok(out)
}

#[tauri::command]
pub fn browser_pending_dialog(state: State<'_, BrowserState>, surface_id: String) -> Option<Value> {
    state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&surface_id).and_then(|v| v.dialog.clone())
}

#[tauri::command]
pub async fn browser_dialog(app: AppHandle, surface_id: String, accept: bool, text: Option<String>) -> Result<(), String> {
    answer_dialog(&app, &surface_id, accept, text).await
}

/// Evaluates `expression` with the helper script in front (it's idempotent), so `window.__mb` always exists.
#[tauri::command]
pub async fn browser_eval(app: AppHandle, state: State<'_, BrowserState>, surface_id: String, expression: String) -> Result<Value, String> {
    let pending = state.0.lock().unwrap_or_else(std::sync::PoisonError::into_inner).get(&surface_id).and_then(|v| v.dialog.clone());
    if let Some(d) = pending {
        // a JS dialog blocks the page: any script would hang until it's answered
        return Err(format!(
            "a JS {} dialog is open ({}); answer it with `mb browser dialog accept|dismiss`",
            d["type"].as_str().unwrap_or("dialog"),
            d["message"].as_str().unwrap_or("")
        ));
    }
    eval(&app, &surface_id, &format!("{HELPERS}\n;{expression}")).await
}

/// PNG screenshot of the viewport (or the full page) written to `path`.
#[tauri::command]
pub async fn browser_screenshot(app: AppHandle, surface_id: String, path: String, full_page: bool) -> Result<Value, String> {
    let mut params = json!({ "format": "png", "captureBeyondViewport": full_page });
    if full_page {
        let m = cdp(&app, &surface_id, "Page.getLayoutMetrics", json!({})).await?;
        let size = &m["cssContentSize"];
        if let (Some(w), Some(h)) = (size["width"].as_f64(), size["height"].as_f64()) {
            params["clip"] = json!({ "x": 0, "y": 0, "width": w, "height": h, "scale": 1 });
        }
    }
    let r = cdp(&app, &surface_id, "Page.captureScreenshot", params).await?;
    let bytes = base64_decode(r["data"].as_str().ok_or("no screenshot data")?)?;
    std::fs::write(&path, &bytes).map_err(|e| format!("can't write {path}: {e}"))?;
    Ok(json!({ "path": path, "bytes": bytes.len() }))
}

/// Standard base64 (with or without padding).
pub fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    let val = |c: u8| -> Result<u32, String> {
        Ok(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(format!("bad base64 byte {c}")),
        } as u32)
    };
    let clean: Vec<u8> = s.bytes().filter(|b| !b.is_ascii_whitespace() && *b != b'=').collect();
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    for chunk in clean.chunks(4) {
        let mut n = 0u32;
        for (i, &c) in chunk.iter().enumerate() {
            n |= val(c)? << (18 - 6 * i);
        }
        let bytes = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&bytes[..chunk.len().saturating_sub(1)]);
    }
    Ok(out)
}

/// Destroys every browser webview (window closing).
/// The UI starts with no browser surfaces: drop webviews left over from a previous load of the page
/// (a dev hot reload; a release build never reloads its UI, so this is normally a no-op).
#[tauri::command]
pub fn browser_close_all(app: AppHandle) {
    close_all(&app);
}

pub fn close_all(app: &AppHandle) {
    for (label, wv) in app.webviews() {
        if label.starts_with("browser-") {
            let _ = wv.close();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_urls() {
        assert_eq!(normalize_url("example.com", None), "https://example.com");
        assert_eq!(normalize_url("  example.com/a?b=c ", None), "https://example.com/a?b=c");
        assert_eq!(normalize_url("localhost", None), "http://localhost");
        assert_eq!(normalize_url("localhost:3000/x", None), "http://localhost:3000/x");
        assert_eq!(normalize_url("127.0.0.1:8125", None), "http://127.0.0.1:8125");
        assert_eq!(normalize_url("[::1]:8080", None), "http://[::1]:8080");
        assert_eq!(normalize_url("http://a.b", None), "http://a.b");
        assert_eq!(normalize_url("https://x.y/z", None), "https://x.y/z");
        assert_eq!(normalize_url("about:blank", None), "about:blank");
        assert_eq!(normalize_url("two words", Some("https://duckduckgo.com/?q={query}")), "https://duckduckgo.com/?q=two+words");
        assert_eq!(normalize_url("a&b", Some("no-placeholder")), "https://www.google.com/search?q=a%26b");
        assert_eq!(normalize_url("file:///C:/x.html", None), "file:///C:/x.html");
        assert_eq!(normalize_url("rust lang", None), "https://www.google.com/search?q=rust+lang");
        assert_eq!(normalize_url("c++ & é", None), "https://www.google.com/search?q=c%2B%2B+%26+%C3%A9");
        assert_eq!(normalize_url("hello", None), "https://www.google.com/search?q=hello");
        assert_eq!(normalize_url("", None), "about:blank");
        assert_eq!(normalize_url(".com", None), "https://www.google.com/search?q=.com");
    }

    #[test]
    fn decodes_base64() {
        assert_eq!(base64_decode("aGVsbG8=").unwrap(), b"hello");
        assert_eq!(base64_decode("aGVsbG8").unwrap(), b"hello");
        assert_eq!(base64_decode("iVBORw0KGgo=").unwrap(), [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]);
        assert_eq!(base64_decode("").unwrap(), b"");
        assert!(base64_decode("a$b=").is_err());
    }

    #[test]
    fn maps_keys() {
        assert_eq!(vk_to_code(0x54).as_deref(), Some("KeyT"));
        assert_eq!(vk_to_code(0x31).as_deref(), Some("Digit1"));
        assert_eq!(vk_to_code(0xDD).as_deref(), Some("BracketRight"));
        assert_eq!(vk_to_code(0x7B).as_deref(), Some("F12"));
        assert_eq!(vk_to_code(0xBC).as_deref(), Some("Comma"));
        assert_eq!(vk_to_code(0x22).as_deref(), Some("PageDown"));
        assert_eq!(vk_to_code(0x0D).as_deref(), Some("Enter"));
        assert_eq!(vk_to_code(0x74).as_deref(), Some("F5"));
        assert_eq!(vk_to_code(0x14), None); // Caps Lock
    }

    #[test]
    fn app_shortcuts_vs_page_keys() {
        assert_eq!(canonical_key("KeyT", true, true, true), "ctrl+alt+shift+KeyT");
        assert_eq!(canonical_key("F5", false, false, false), "F5");
        set_app_shortcuts(vec!["ctrl+shift+KeyT".into(), "F5".into(), "alt+ArrowLeft".into(), "ctrl+KeyB".into()]);
        assert!(is_app_shortcut("KeyT", true, true, false));
        assert!(is_app_shortcut("F5", false, false, false));
        assert!(is_app_shortcut("ArrowLeft", false, false, true));
        assert!(is_app_shortcut("KeyB", true, false, false)); // a chord prefix
        // page keys
        assert!(!is_app_shortcut("KeyC", true, false, false));
        assert!(!is_app_shortcut("KeyT", true, false, false));
        assert!(!is_app_shortcut("KeyT", true, true, true));
    }
}
