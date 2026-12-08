mod api;
mod git;
mod history;
mod ports;
mod pty;
mod session;
mod browser;
mod config;
mod tray;
mod hooks;
mod clipboard;
mod data;
mod log;
mod shells;
mod phone;
mod paths;
mod usage;
mod spawn;
mod records;

use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

/// Saved/restored window state, minus the frame: 1.11 draws its own title bar, and restoring a 1.10 "decorated"
/// state brought the Windows frame back on top of it (two title bars).
const WINDOW_STATE: StateFlags = StateFlags::all().difference(StateFlags::DECORATIONS);

static QUITTING: AtomicBool = AtomicBool::new(false);
/// The frontend is asking the user whether to quit (confirmQuitWithRunning).
static QUIT_HELD: AtomicBool = AtomicBool::new(false);
/// The frontend answered this close request (asked the user, or is saving): the 2s fallback must not quit.
static QUIT_ANSWERED: AtomicBool = AtomicBool::new(false);

/// Portable copy (a portable.txt next to the exe): the updater then only points at the release page.
#[tauri::command]
fn app_portable() -> bool {
    paths::is_portable()
}

#[tauri::command]
fn app_hold_quit(hold: bool) {
    QUIT_ANSWERED.store(true, Ordering::SeqCst);
    QUIT_HELD.store(hold, Ordering::SeqCst);
}

/// Stop every shell and browser, remember the window, exit.
fn quit_now(app: &AppHandle) {
    QUITTING.store(true, Ordering::SeqCst);
    if paths::is_portable() {
        portable_window_save(app);
    } else {
        let _ = app.save_window_state(WINDOW_STATE);
    }
    pty::kill_all(&app.state::<pty::PtyState>());
    browser::close_all(app);
    app.exit(0);
}

/// The normal quit path (window ×, tray Quit, Ctrl+Alt+Shift+Q): the UI saves the session first (it then
/// calls app_quit); if it doesn't answer within 2s, quit anyway.
pub fn request_quit(app: &AppHandle, why: &str) {
    if QUITTING.load(Ordering::SeqCst) {
        return;
    }
    log::info(&format!("quit requested ({why})"));
    // quitting again while the quit question is open quits for real (a hung UI can't trap the app)
    if QUIT_HELD.swap(false, Ordering::SeqCst) {
        return quit_now(app);
    }
    QUIT_ANSWERED.store(false, Ordering::SeqCst);
    let _ = app.emit("session-save-now", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(2));
        // only if the UI never answered (hung or not loaded); a "Cancel" answer keeps the app open
        if !QUITTING.load(Ordering::SeqCst) && !QUIT_ANSWERED.load(Ordering::SeqCst) {
            log::warn("the UI didn't answer the quit request within 2 s; quitting without a session save");
            quit_now(&app);
        }
    });
}

#[tauri::command]
fn app_request_quit(app: AppHandle) {
    request_quit(&app, "quit action");
}

/// app.startMinimized: minimized at startup (hidden to the tray when closeToTray is on).
#[tauri::command]
fn app_start_minimized(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = if tray::CLOSE_TO_TRAY.load(Ordering::SeqCst) { w.hide() } else { w.minimize() };
    }
}

/// Called by the frontend once it has saved the session.
#[tauri::command]
fn app_quit(app: AppHandle) {
    quit_now(&app);
}

/// `muxbird.exe FOLDER` (also Explorer's "Open in Muxbird"): an existing folder, resolved against the launching
/// process's cwd; anything else is ignored (logged).
fn folder_arg(args: &[String], cwd: &std::path::Path) -> Option<String> {
    let raw = args.iter().skip(1).find(|a| !a.starts_with('-'))?;
    // Explorer passes "%V" quoted; for a drive root `"C:\"` Windows' argument parsing leaves `C:"`
    let mut s = raw.trim().trim_matches('"').to_string();
    if s.ends_with(':') {
        s.push('\\');
    }
    match std::path::absolute(cwd.join(&s)) {
        Ok(p) if p.is_dir() => Some(p.to_string_lossy().into_owned()),
        _ => {
            log::warn(&format!("ignoring argument {raw:?} (not a folder)"));
            None
        }
    }
}

/// The native "pick a folder" dialog (none chosen: null). Ours, not tauri-plugin-dialog's: that plugin replaces
/// window.confirm / window.alert in every webview (see src/folderpicker.ts).
#[tauri::command]
async fn pick_folder(window: tauri::Window, title: String) -> Option<String> {
    let title: String = title.chars().take(120).collect();
    tauri::async_runtime::spawn_blocking(move || rfd::FileDialog::new().set_title(&title).set_parent(&window).pick_folder().map(|p| p.to_string_lossy().into_owned()))
        .await
        .ok()
        .flatten()
}

/// The folder this process was started with, for the UI to open once the saved session is restored.
static LAUNCH_FOLDER: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

#[tauri::command]
fn launch_folder() -> Option<String> {
    LAUNCH_FOLDER.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take()
}

/// Un-minimize, show and focus the main window.
fn bring_forward(app: &AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

/// The single-instance plugin's message window ("<identifier>-siw") reports itself as visible, so tools that close
/// "the app's main window" (e.g. .NET CloseMainWindow) hit it and destroy it instead of closing Muxbird. Hidden, it
/// still receives the second-launch messages.
fn hide_single_instance_window(app: &AppHandle) {
    use windows::core::HSTRING;
    use windows::Win32::UI::WindowsAndMessaging::{FindWindowW, GetWindowThreadProcessId, ShowWindow, SW_HIDE};
    let id = &app.config().identifier;
    let Ok(h) = (unsafe { FindWindowW(&HSTRING::from(format!("{id}-sic")), &HSTRING::from(format!("{id}-siw"))) }) else {
        log::warn("single-instance window not found; not hidden");
        return;
    };
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    if pid == std::process::id() {
        let _ = unsafe { ShowWindow(h, SW_HIDE) };
    }
}

unsafe extern "system" {
    fn SetConsoleCtrlHandler(handler: *const std::ffi::c_void, add: i32) -> i32;
}

/// Portable mode (`portable.txt` next to the exe): the main webview's data folder goes into `data\local\webview`.
/// WebView2 reads this variable when it starts, so it must be set before the window exists. Only this process
/// is affected (the shells' environment is built separately in pty.rs, from the user's own).
fn portable_setup() {
    if let Some(local) = paths::local_dir().filter(|_| paths::is_portable()) {
        let webview = local.join("webview");
        let _ = std::fs::create_dir_all(&webview);
        // SAFETY: called first thing in run(), before any other thread exists
        unsafe { std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", webview) };
        log::info("portable mode: data is next to the exe");
    }
}

fn portable_window_file() -> Option<std::path::PathBuf> {
    Some(paths::config_dir()?.join("window.json"))
}

/// Portable mode: the window's position and size, in `data\config\window.json`.
fn portable_window_save(app: &AppHandle) {
    let (Some(file), Some(w)) = (portable_window_file(), app.get_webview_window("main")) else { return };
    let (Ok(pos), Ok(size), Ok(max)) = (w.outer_position(), w.outer_size(), w.is_maximized()) else { return };
    let _ = std::fs::create_dir_all(file.parent().unwrap_or(std::path::Path::new(".")));
    let _ = std::fs::write(file, serde_json::json!({ "x": pos.x, "y": pos.y, "width": size.width, "height": size.height, "maximized": max }).to_string());
}

fn portable_window_restore(app: &AppHandle) {
    let (Some(file), Some(w)) = (portable_window_file(), app.get_webview_window("main")) else { return };
    let Some(v) = std::fs::read_to_string(file).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(config::strip_bom(&t)).ok()) else { return };
    let n = |k: &str| v[k].as_i64();
    if let (Some(x), Some(y), Some(width), Some(height)) = (n("x"), n("y"), n("width"), n("height")) {
        // only if it still lands on a screen (a USB stick moves between PCs and monitors)
        let on_screen = w.available_monitors().ok().is_some_and(|ms| ms.iter().any(|m| {
            let (p, s) = (m.position(), m.size());
            x + 100 > p.x as i64 && x < p.x as i64 + s.width as i64 - 100 && y >= p.y as i64 && y < p.y as i64 + s.height as i64 - 100
        }));
        if on_screen {
            let _ = w.set_size(tauri::PhysicalSize::new(width.max(400) as u32, height.max(300) as u32));
            let _ = w.set_position(tauri::PhysicalPosition::new(x as i32, y as i32));
        }
        if v["maximized"].as_bool() == Some(true) {
            let _ = w.maximize();
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // If we were launched with Ctrl+C ignored (e.g. from a new process group), every shell
    // we spawn inherits that and Ctrl+C can't stop running commands. Clear it.
    unsafe { SetConsoleCtrlHandler(std::ptr::null(), 0) };
    log::install_panic_hook();
    portable_setup();
    let args: Vec<String> = std::env::args().collect();
    *LAUNCH_FOLDER.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = folder_arg(&args, &std::env::current_dir().unwrap_or_default());
    let mut builder = tauri::Builder::default();
    if !paths::is_portable() {
        // the plugin keeps its file in Tauri's own config folder (outside our control): portable mode saves the
        // window position itself (portable_window_*), so nothing is written to AppData
        builder = builder.plugin(tauri_plugin_window_state::Builder::new().with_state_flags(WINDOW_STATE).build());
    }
    builder
        // first, as its docs require: a second launch hands its arguments to this app and exits
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            bring_forward(app);
            if let Some(folder) = folder_arg(&args, std::path::Path::new(&cwd)) {
                let _ = app.emit("open-folder", folder);
            }
        }))
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // no link interception: it is injected into every webview and would swallow target=_blank clicks in
        // browser surfaces (whose IPC is denied); the main UI opens links explicitly with openUrl
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .manage(pty::PtyState::default())
        .manage(api::ApiState::default())
        .manage(browser::BrowserState::default())
        .setup(|app| {
            log::set_app(app.handle().clone());
            if paths::is_portable() {
                portable_window_restore(app.handle());
            }
            hide_single_instance_window(app.handle());
            round_corners(app.handle());
            api::start(app.handle().clone());
            config::start_watch(app.handle().clone());
            tray::create(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            pty::pty_spawn,
            log::log_write,
            shells::shells_list,
            config::config_write,
            hooks::agent_hooks,
            hooks::cmux_shim,
            log::problem_report,
            phone::phone_send,
            usage::agent_usage,
            spawn::git_available,
            spawn::spawn_prepare,
            spawn::spawn_groups,
            spawn::spawn_diff,
            spawn::spawn_merge,
            spawn::spawn_cleanup,
            log::log_open,
            pty::pty_write,
            pty::pty_resize,
            pty::pty_ack,
            pty::pty_kill,
            git::git_branch,
            ports::pty_ports,
            api::api_reply,
            browser::browser_create,
            browser::browser_set_bounds,
            browser::browser_show,
            browser::browser_focus,
            browser::browser_focus_main,
            browser::set_app_shortcuts,
            browser::browser_close_all,
            browser::browser_navigate,
            browser::browser_back,
            browser::browser_forward,
            browser::browser_reload,
            browser::browser_stop,
            browser::browser_zoom,
            browser::browser_devtools,
            browser::browser_close,
            browser::browser_cdp,
            browser::browser_logs,
            browser::browser_pending_dialog,
            browser::browser_dialog,
            browser::browser_eval,
            browser::browser_screenshot,
            session::session_save,
            session::session_load,
            session::session_export,
            session::session_read,
            app_quit,
            app_hold_quit,
            app_portable,
            launch_folder,
            pick_folder,
            app_request_quit,
            app_start_minimized,
            tray::set_unread,
            tray::set_close_to_tray,
            tray::set_close_ask,
            tray::app_hide_to_tray,
            tray::set_global_hotkey,
            config::config_path,
            config::config_read,
            config::config_init,
            config::config_open,
            config::theme_read,
            config::path_is_dir,
            hooks::claude_hooks_status,
            hooks::claude_hooks_fix,
            ports::pty_busy,
            ports::pty_runs_claude,
            clipboard::clipboard_probe,
            history::recent_chats,
            history::agents_on_path,
            history::usage_history,
            ports::pty_agents,
            ports::chat_names,
            history::chat_titles,
            records::snapshot_save,
            records::snapshot_list,
            records::snapshot_read,
            records::snapshot_delete,
            records::snapshot_rename,
            records::activity_append,
            records::activity_read,
            records::activity_days,
            records::dispatch_files,
            records::dispatch_slug,
            records::dispatch_result,
            records::dispatch_plan,
            records::dispatch_plan_cancel,
            records::git_state,
            records::git_make_repo,
            records::git_changed_files,
            records::git_merge_abort,
            records::agent_models,
            records::open_path,
        ])
        .on_window_event(|window, event| {
            // closing the window: let the frontend save the session first (it calls app_quit), 2s at most
            if let tauri::WindowEvent::CloseRequested { api, .. } = event
                && !QUITTING.load(Ordering::SeqCst)
            {
                api.prevent_close();
                // asked once per press: a second × while the question is open (or a hung UI) quits
                if tray::CLOSE_ASK.swap(false, Ordering::SeqCst) {
                    let _ = window.emit("close-asked", ());
                } else if tray::CLOSE_TO_TRAY.load(Ordering::SeqCst) {
                    let _ = window.hide(); // app.closeToTray: Quit lives in the tray menu (and Ctrl+Alt+Shift+Q)
                } else {
                    request_quit(window.app_handle(), "window close request");
                }
            }
            if let tauri::WindowEvent::Destroyed = event {
                pty::kill_all(&window.state::<pty::PtyState>());
                browser::close_all(window.app_handle());
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

/// Windows 11: ask DWM for rounded corners (and its native shadow/border) on the undecorated main window.
/// Windows 10 doesn't know the setting: the call fails and the corners stay square. A maximised window is square anyway.
fn round_corners(app: &tauri::AppHandle) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
    let Some(w) = app.get_webview_window("main") else { return };
    let Ok(hwnd) = w.hwnd() else { return };
    let pref = DWMWCP_ROUND;
    // SAFETY: a valid HWND of our own window; `pref` outlives the call and the size matches its type
    let r = unsafe { DwmSetWindowAttribute(HWND(hwnd.0), DWMWA_WINDOW_CORNER_PREFERENCE, &pref as *const _ as *const _, std::mem::size_of_val(&pref) as u32) };
    if let Err(e) = r {
        log::warn(&format!("rounded corners not available: {e}"));
    }
    let _ = w.set_shadow(true);
}

#[cfg(test)]
mod tests {
    use super::folder_arg;

    #[test]
    fn folder_args() {
        let tmp = std::env::temp_dir();
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let path = |v: Option<String>| v.map(std::path::PathBuf::from);
        let abs = std::path::absolute(&tmp).unwrap();
        assert_eq!(path(folder_arg(&a(&["app", &tmp.to_string_lossy()]), &tmp)), Some(abs.clone())); // absolute
        assert_eq!(path(folder_arg(&a(&["app", "."]), &tmp)), Some(abs)); // relative to the launcher's cwd
        assert_eq!(folder_arg(&a(&["app", "C:\""]), &tmp).as_deref(), Some("C:\\")); // Explorer's drive root
        assert_eq!(folder_arg(&a(&["app"]), &tmp), None);
        assert_eq!(folder_arg(&a(&["app", "--flag"]), &tmp), None);
        assert_eq!(folder_arg(&a(&["app", r"Z:\no\such\folder"]), &tmp), None);
    }
}
