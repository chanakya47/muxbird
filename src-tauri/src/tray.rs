// Tray icon (Windows' version of cmux's menu-bar extra) and the taskbar overlay badge (cmux's Dock badge).
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

const TRAY: &[u8] = include_bytes!("../icons/tray.png");
const TRAY_UNREAD: &[u8] = include_bytes!("../icons/tray-unread.png");

/// app.closeToTray: the window's × hides it instead of quitting (set by the UI from the config).
pub static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);
/// The user never chose what × does: the window asks (set by the UI).
pub static CLOSE_ASK: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub fn set_close_ask(on: bool) {
    CLOSE_ASK.store(on, Ordering::SeqCst);
}

#[tauri::command]
pub fn app_hide_to_tray(app: AppHandle) {
    if let Some(w) = app.get_window("main") {
        let _ = w.hide();
    }
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    // ids other than show-hide/quit are action ids from the UI's registry (src/actions.ts)
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let menu = Menu::with_items(
        app,
        &[
            &item("show-hide", "Show/Hide")?,
            &item("newWorkspace", "New workspace")?,
            &item("openFolder", "Open folder…")?,
            &item("toggleNotifications", "Notifications")?,
            &item("jumpToUnread", "Jump to latest unread")?,
            &item("usageDashboard", "Usage dashboard")?,
            &item("stopAllAgents", "Stop all agents…")?,
            &PredefinedMenuItem::separator(app)?,
            &item("shortcutSheet", "Keyboard shortcuts")?,
            &item("openSettings", "Settings")?,
            &item("quit", "Quit")?,
        ],
    )?;
    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(TRAY)?)
        .tooltip("Muxbird")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "show-hide" => toggle_window(app),
            "quit" => crate::request_quit(app, "tray menu"),
            action => {
                crate::bring_forward(app);
                let _ = app.emit("tray-action", action);
            }
        })
        .on_tray_icon_event(|tray, e| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
                toggle_window(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Shown (and not minimized) → hide; otherwise show, un-minimize and focus.
pub fn toggle_window(app: &AppHandle) {
    let Some(w) = app.get_window("main") else { return };
    if w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) {
        let _ = w.hide();
    } else {
        crate::bring_forward(app);
    }
}

/// The registered app.globalHotkey (re-registered on every config load).
static HOTKEY: std::sync::Mutex<Option<Shortcut>> = std::sync::Mutex::new(None);

/// app.globalHotkey: show/hide Muxbird from anywhere. `key` is the UI's canonical key ("ctrl+alt+shift+Period"),
/// or null = off. Errors: "in-use" (another app owns it) or "unsupported: …".
#[tauri::command]
pub fn set_global_hotkey(app: AppHandle, key: Option<String>) -> Result<(), String> {
    let gs = app.global_shortcut();
    if let Some(old) = HOTKEY.lock().unwrap_or_else(std::sync::PoisonError::into_inner).take() {
        let _ = gs.unregister(old);
    }
    let Some(key) = key else { return Ok(()) };
    let shortcut: Shortcut = key.parse().map_err(|e| format!("unsupported: {e}"))?;
    gs.on_shortcut(shortcut, |app, _, e| {
        if e.state == ShortcutState::Pressed {
            hotkey_toggle(app);
        }
    })
    .map_err(|_| "in-use".to_string())?;
    *HOTKEY.lock().unwrap_or_else(std::sync::PoisonError::into_inner) = Some(shortcut);
    Ok(())
}

/// Visible and focused → hide; otherwise show, un-minimize, focus, and focus the active surface.
fn hotkey_toggle(app: &AppHandle) {
    let Some(w) = app.get_window("main") else { return };
    if w.is_visible().unwrap_or(false) && in_front(&w) && !w.is_minimized().unwrap_or(false) {
        let _ = w.hide();
    } else {
        crate::bring_forward(app);
        let _ = app.emit("focus-current", ());
    }
}

#[tauri::command]
pub fn set_close_to_tray(on: bool) {
    CLOSE_TO_TRAY.store(on, Ordering::SeqCst);
}

/// The total unread count changed: tray tooltip + icon (notifications.trayBadge), taskbar badge (taskbarBadge).
/// Returns what was applied (`tray`/`overlay` = Windows accepted it), so the UI and tests can see failures.
#[tauri::command]
pub fn set_unread(app: AppHandle, count: u32, tray: bool, taskbar: bool, agents: Option<u32>) -> serde_json::Value {
    let mut tooltip = String::from("Muxbird");
    if let Some(n @ 1..) = agents {
        tooltip += &format!(" — {n} agent{} running", if n > 1 { "s" } else { "" });
    }
    if count > 0 {
        tooltip += &format!(" — {count} unread");
    }
    let tray_ok = app.tray_by_id("main").is_some_and(|t| {
        t.set_icon(Image::from_bytes(if tray && count > 0 { TRAY_UNREAD } else { TRAY }).ok()).is_ok()
            && t.set_tooltip(Some(&tooltip)).is_ok()
    });
    let badge_on = taskbar && count > 0;
    let overlay_ok = app
        .get_window("main")
        .is_some_and(|w| w.set_overlay_icon(badge_on.then(|| Image::new_owned(badge(count), 16, 16))).is_ok());
    serde_json::json!({ "tray": tray_ok, "tooltip": tooltip, "unreadIcon": tray && count > 0, "overlay": overlay_ok, "badge": badge_on })
}

// 3×5 pixel glyphs, one row per entry, 3 bits per row (MSB = left)
fn glyph(c: char) -> [u8; 5] {
    match c {
        '0' => [7, 5, 5, 5, 7],
        '1' => [2, 6, 2, 2, 7],
        '2' => [7, 1, 7, 4, 7],
        '3' => [7, 1, 7, 1, 7],
        '4' => [5, 5, 7, 1, 1],
        '5' => [7, 4, 7, 1, 7],
        '6' => [7, 4, 7, 5, 7],
        '7' => [7, 1, 1, 1, 1],
        '8' => [7, 5, 7, 5, 7],
        '9' => [7, 5, 7, 1, 7],
        _ => [0, 2, 7, 2, 0], // '+'
    }
}

/// A 16×16 RGBA badge: a blue (#4a9eff) circle with the count in white (1–9 doubled in size, then "9+").
pub fn badge(count: u32) -> Vec<u8> {
    let mut px = vec![0u8; 16 * 16 * 4];
    for y in 0..16 {
        for x in 0..16 {
            let d = ((x as f32 + 0.5 - 8.0).powi(2) + (y as f32 + 0.5 - 8.0).powi(2)).sqrt();
            let a = (8.0 - d).clamp(0.0, 1.0); // anti-aliased edge
            let i = (y * 16 + x) * 4;
            px[i..i + 4].copy_from_slice(&[0x4a, 0x9e, 0xff, (a * 255.0) as u8]);
        }
    }
    let (text, scale) = if count <= 9 { (count.to_string(), 2) } else { ("9+".to_string(), 1) };
    let width = text.len() * 3 * scale + (text.len() - 1) * scale;
    let (x0, y0) = ((16 - width) / 2, (16 - 5 * scale) / 2);
    for (n, c) in text.chars().enumerate() {
        for (row, bits) in glyph(c).iter().enumerate() {
            for col in 0..3 {
                if bits & (4 >> col) == 0 {
                    continue;
                }
                for dy in 0..scale {
                    for dx in 0..scale {
                        let x = x0 + n * 4 * scale + col * scale + dx;
                        let y = y0 + row * scale + dy;
                        let i = (y * 16 + x) * 4;
                        px[i..i + 4].copy_from_slice(&[255, 255, 255, 255]);
                    }
                }
            }
        }
    }
    px
}

#[cfg(test)]
mod tests {
    use super::badge;

    /// The badge as text: '#' white, 'o' blue, '.' transparent.
    fn ascii(px: &[u8]) -> Vec<String> {
        px.chunks(64)
            .map(|row| row.chunks(4).map(|p| if p[3] < 128 { '.' } else if p[0] == 255 { '#' } else { 'o' }).collect())
            .collect()
    }

    #[test]
    fn badges() {
        let one = ascii(&badge(1));
        assert_eq!(one.len(), 16);
        assert_eq!(&one[0][..3], "..."); // round: corners transparent
        assert_eq!(one[8].chars().filter(|&c| c == 'o').count() > 0, true);
        assert!(one.iter().any(|r| r.contains("##")), "the digit is drawn in white");
        let many = ascii(&badge(12));
        assert_ne!(many, ascii(&badge(9))); // "9+" vs "9"
        assert_eq!(ascii(&badge(10)), many); // 10 and more: "9+"
        assert_eq!(badge(5).len(), 16 * 16 * 4);
        // visual check: cargo test badges -- --nocapture
        for n in [3, 12] {
            println!("badge({n}):
{}", ascii(&badge(n)).join("
"));
        }
    }
}

/// Is Muxbird the window in front? (Compares the foreground window's root with ours, which also holds while
/// keyboard focus is inside a WebView2 child window.)
/// Note: the main window is looked up with `get_window`, not `get_webview_window`: the latter returns None as soon
/// as a browser surface adds a second webview, which silently disabled the hotkey, tray show/hide and the badge.
fn in_front(w: &tauri::Window) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetAncestor, GetForegroundWindow, GA_ROOT};
    let Ok(ours) = w.hwnd() else { return false };
    let front = unsafe { GetAncestor(GetForegroundWindow(), GA_ROOT) };
    !front.0.is_null() && front.0 as isize == ours.0 as isize
}
