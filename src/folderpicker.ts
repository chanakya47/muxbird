// The native "pick a folder" dialog. It is a command of our own (Rust, rfd) and NOT tauri-plugin-dialog: that plugin
// injects a script into every webview that replaces window.alert / window.confirm (confirm() then returns a Promise,
// which is always truthy), so every `if (!confirm(...)) return` guard would be skipped, in the app and in web pages.
import { invoke } from "@tauri-apps/api/core";

/** The chosen folder, or null if the dialog was cancelled. */
export const pickFolder = (title: string) => invoke<string | null>("pick_folder", { title });
