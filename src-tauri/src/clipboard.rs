//! What the clipboard holds besides text, so Ctrl+V can attach images in coding agents (read only; nothing is
//! copied out except the paths of files the user copied).
use windows::Win32::System::DataExchange::{CloseClipboard, GetClipboardData, IsClipboardFormatAvailable, OpenClipboard, RegisterClipboardFormatW};
use windows::Win32::UI::Shell::{DragQueryFileW, HDROP};

const CF_BITMAP: u32 = 2;
const CF_DIB: u32 = 8;
const CF_HDROP: u32 = 15;

#[derive(serde::Serialize, Default)]
pub struct Probe {
    pub image: bool,
    pub files: Vec<String>,
}

#[tauri::command]
pub fn clipboard_probe() -> Probe {
    let mut out = Probe::default();
    unsafe {
        let png = RegisterClipboardFormatW(windows::core::w!("PNG"));
        out.image = [CF_BITMAP, CF_DIB, png].iter().any(|&f| f != 0 && IsClipboardFormatAvailable(f).is_ok());
        if IsClipboardFormatAvailable(CF_HDROP).is_ok() && OpenClipboard(None).is_ok() {
            if let Ok(h) = GetClipboardData(CF_HDROP) {
                let drop = HDROP(h.0);
                for i in 0..DragQueryFileW(drop, u32::MAX, None).min(50) {
                    let mut buf = vec![0u16; DragQueryFileW(drop, i, None) as usize + 1];
                    let n = DragQueryFileW(drop, i, Some(&mut buf)) as usize;
                    out.files.push(String::from_utf16_lossy(&buf[..n]));
                }
            }
            let _ = CloseClipboard();
        }
    }
    out
}
