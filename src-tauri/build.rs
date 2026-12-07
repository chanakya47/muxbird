// App commands are declared in an app manifest so each one needs an explicit permission.
// Only the main UI webview's capability grants them: browser surfaces (child webviews) can't
// call any app command, whatever page or origin they show.
const COMMANDS: &[&str] = &[
    "pty_spawn", "pty_write", "pty_resize", "pty_kill", "pty_ack",
    "git_branch", "pty_ports", "api_reply",
    "browser_create", "browser_set_bounds", "browser_show", "browser_focus", "browser_focus_main", "browser_navigate",
    "browser_back", "browser_forward", "browser_reload", "browser_stop", "browser_zoom", "browser_devtools",
    "browser_close", "browser_cdp", "browser_logs", "browser_pending_dialog", "browser_dialog",
    "browser_eval", "browser_screenshot",
    "session_save", "session_load", "session_export", "session_read", "app_quit",
    "set_app_shortcuts", "browser_close_all", "app_hold_quit", "app_portable", "config_path", "config_read", "config_init", "config_open", "theme_read", "path_is_dir", "log_write", "shells_list", "pty_agents", "chat_names", "chat_titles", "config_write", "agent_hooks", "cmux_shim", "problem_report", "phone_send", "agent_usage", "git_available", "spawn_prepare", "spawn_groups", "spawn_diff", "spawn_merge", "spawn_cleanup", "log_open", "pty_runs_claude", "claude_hooks_status", "claude_hooks_fix", "pty_busy", "launch_folder", "app_request_quit", "app_start_minimized", "set_unread", "set_close_to_tray", "set_global_hotkey", "pick_folder", "clipboard_probe", "recent_chats", "agents_on_path", "usage_history", "set_close_ask", "app_hide_to_tray",
    "snapshot_save", "snapshot_list", "snapshot_read", "snapshot_delete", "snapshot_rename", "activity_append", "activity_read", "activity_days", "dispatch_files", "dispatch_slug", "dispatch_result", "dispatch_plan", "dispatch_plan_cancel",
    "git_state", "git_make_repo", "git_changed_files", "git_merge_abort", "agent_models", "open_path",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("failed to run tauri-build");
}
