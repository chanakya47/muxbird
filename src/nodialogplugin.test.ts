// Self-check: tauri-plugin-dialog must stay out. Its init script replaces window.confirm with an async function (a
// Promise is always truthy) and window.alert with an IPC call, in EVERY webview including the built-in browser, so
// every `if (!confirm(...)) return` guard in the app is skipped and web pages lose confirm()/alert().
// Run: node src/nodialogplugin.test.ts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
assert.ok(!/^\s*tauri-plugin-dialog\s*=/m.test(read("../src-tauri/Cargo.toml")), "Cargo.toml must not depend on tauri-plugin-dialog");
assert.ok(!/tauri_plugin_dialog/.test(read("../src-tauri/src/lib.rs")), "lib.rs must not register the dialog plugin");
assert.ok(!/plugin-dialog/.test(read("../package.json")), "package.json must not depend on @tauri-apps/plugin-dialog");
assert.ok(!/dialog:/.test(read("../src-tauri/capabilities/default.json")), "the main capability must not grant dialog:*");
// the folder picker is our own command, granted to the main window only
assert.ok(/"pick_folder"/.test(read("../src-tauri/build.rs")) && /allow-pick-folder/.test(read("../src-tauri/capabilities/default.json")));
console.log("nodialogplugin self-check: all assertions passed");
