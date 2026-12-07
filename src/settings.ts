// The settings screen (Ctrl+Shift+, / palette "Settings"): muxbird.json stays the source of truth; every control
// edits it through updateConfig (comments and formatting kept) and applies live. The controls are generated from
// one schema (SECTIONS) plus the defaults and enums in configmodel.ts, not written by hand per key.
import { invoke } from "@tauri-apps/api/core";
import { pickFolder } from "./folderpicker";
import { actions, bindingOwner, keyLabel } from "./actions";
import { AGENT_INFO, AGENT_KINDS } from "./agents";
import { ensureMainFocus, setOverlay } from "./browser";
import { openSettings as openSettingsFile, updateConfig } from "./config";
import { DEFAULTS, ENUMS, cfg } from "./configmodel";
import { canonical, formatKey } from "./keys";
import { eventKey } from "./actions";
import { loadShells } from "./shells";
import { refocusCurrent } from "./workspaces";
import { openAbout } from "./about";
import qrcode from "qrcode-generator";
import { newTopic } from "./phone";
import { sendPhone } from "./phonealerts";
import { renderSnippetSettings, renderTemplateSettings } from "./templateui";
import { renderSnapshots } from "./snapshots";

type Field = { path: string; label: string; kind?: "folder" | "shell" | "list" | "nullable" | "bool" };
type Section = { title: string; fields?: Field[]; custom?: (el: HTMLElement) => void | Promise<void> };

const SECTIONS: Section[] = [
  { title: "General", fields: [
    { path: "app.defaultWorkspacePath", label: "Start folder for new workspaces (empty = your user folder)", kind: "folder" },
    { path: "terminal.shell", label: "Default shell", kind: "shell" },
    { path: "app.theme", label: "Theme" },
    { path: "app.newWorkspacePlacement", label: "New workspaces go at the" },
    { path: "app.closeToTray", label: "The window's × hides Muxbird to the tray (unchecked: it quits)", kind: "bool" },
    { path: "app.startMinimized", label: "Start minimized" },
    { path: "app.globalHotkey", label: "Show/hide hotkey from any app (empty = off)", kind: "nullable" },
    { path: "app.autoResumeAgents", label: "Resume coding agents after a restart" },
    { path: "agents.activityDays", label: "Days of agent activity history kept on this PC (Ctrl+Alt+Shift+Y)" },
    { path: "app.confirmQuitWithRunning", label: "Ask before quitting while an agent works or a command runs" },
    { path: "app.checkForUpdates", label: "Check for updates when Muxbird starts (asks GitHub; nothing installs without a click)" },
  ], custom: renderCompat },
  { title: "Appearance", fields: [
    { path: "terminal.theme", label: 'Theme (empty = built-in, "ghostty", "windows-terminal:<scheme>")', kind: "nullable" },
    { path: "terminal.fontFamily", label: "Font" },
    { path: "terminal.fontSize", label: "Font size" },
    { path: "terminal.lineHeight", label: "Line height" },
    { path: "terminal.cursorStyle", label: "Cursor" },
    { path: "terminal.cursorBlink", label: "Blinking cursor" },
    { path: "terminal.copyOnSelect", label: "Copy on select" },
    { path: "sidebar.width", label: "Sidebar width (px)" },
    { path: "sidebar.collapsed", label: "Hiding the sidebar leaves" },
    { path: "tabs.alwaysShow", label: "Tab bar on every pane (even with one tab)" },
    { path: "sidebar.visible", label: "Show the sidebar" },
    { path: "sidebar.showChatName", label: "Sidebar: chat name and agent dots" },
    { path: "sidebar.showBranch", label: "Sidebar: git branch" },
    { path: "sidebar.showPorts", label: "Sidebar: listening ports" },
    { path: "sidebar.showNotificationMessage", label: "Sidebar: latest notification" },
    { path: "sidebar.showStatus", label: "Sidebar: status pills" },
    { path: "sidebar.showProgress", label: "Sidebar: progress bar" },
    { path: "sidebar.showLog", label: "Sidebar: log line" },
    { path: "sidebar.chatTree", label: "Sidebar: list of chats under each workspace" },
    { path: "sidebar.showUsage", label: "Sidebar: agents' token usage and estimated cost" },
  ], custom: (el) => {
    const tip = document.createElement("div");
    tip.className = "set-dim";
    tip.textContent = "Tip: with the Light theme, also switch your agent's own theme (Claude Code: /theme). Muxbird lifts low-contrast text on light backgrounds, but the agent's own light theme looks best.";
    el.append(tip);
  } },
  { title: "Snapshots", custom: renderSnapshots },
  { title: "Notifications", fields: [
    { path: "notifications.toast", label: "Windows notifications (toasts)" },
    { path: "notifications.suppressWhenAppFocused", label: "No toasts while Muxbird is the active window" },
    { path: "notifications.reorderOnNotification", label: "Move a workspace to the top when it needs you" },
    { path: "notifications.taskbarBadge", label: "Unread count on the taskbar icon" },
    { path: "notifications.trayBadge", label: "Unread dot on the tray icon" },
    { path: "notifications.sound", label: "Sound when an agent starts waiting for you" },
  ], custom: renderPhone },
  { title: "Browser", fields: [
    { path: "browser.searchUrl", label: "Search URL ({query} = what you typed)" },
    { path: "browser.openLocalLinksInApp", label: "Open localhost links in the built-in browser" },
    { path: "browser.hostsToOpenInApp", label: "Hosts that open in the built-in browser (comma-separated)", kind: "list" },
  ] },
  { title: "Agents", custom: renderAgents },
  { title: "Templates", custom: renderTemplateSettings },
  { title: "Snippets", custom: renderSnippetSettings },
  { title: "Shortcuts", custom: renderShortcuts },
  { title: "About", custom: (el) => {
    el.append(button("About Muxbird", () => { closeSettings(); openAbout(); }), " ",
      button("Open settings file", () => { closeSettings(); openSettingsFile(); }));
  } },
];

const get = (o: unknown, path: string) => path.split(".").reduce((v, k) => (v as Record<string, unknown> | undefined)?.[k], o);

const root = document.createElement("div");
root.className = "settings";
root.hidden = true;
root.tabIndex = -1;
document.body.appendChild(root);
let section = 0;

function button(label: string, run: () => void) {
  const b = document.createElement("button");
  b.className = "set-btn";
  b.textContent = label;
  b.addEventListener("click", run);
  return b;
}

/** Saves one key; shows the result (or the reason it wasn't saved) next to the control. false = not saved (the caller puts the old value back). */
async function save(path: string, value: unknown, note: HTMLElement): Promise<boolean> {
  note.textContent = "…";
  note.className = "set-note";
  try {
    await updateConfig([[path.split("."), value]]);
    note.textContent = "saved";
    setTimeout(() => { if (note.textContent === "saved") note.textContent = ""; }, 1500);
    return true;
  } catch (e) {
    note.textContent = String(e);
    note.className = "set-note error";
    return false;
  }
}

async function control(f: Field): Promise<HTMLElement> {
  const row = document.createElement("label");
  row.className = "set-row";
  const note = document.createElement("span");
  note.className = "set-note";
  const label = document.createElement("span");
  label.className = "set-label";
  label.textContent = f.label;
  const def = get(DEFAULTS, f.path);
  const cur = get(cfg(), f.path);
  let input: HTMLElement;
  if (typeof def === "boolean" || f.kind === "bool") { // "bool": a null default ("ask") is still a checkbox
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = cur === true;
    c.addEventListener("change", () => { void save(f.path, c.checked, note).then((ok) => { if (!ok) c.checked = get(cfg(), f.path) === true; }); });
    row.classList.add("check");
    row.append(c, label, note);
    return row;
  } else if (f.kind === "shell") {
    const s = document.createElement("select");
    const shells = await loadShells();
    s.append(new Option("Automatic (PowerShell 7 if installed, else Windows PowerShell)", ""), ...shells.map((x) => new Option(x.name, x.id)));
    if (cur && !shells.some((x) => x.id === cur)) s.append(new Option(String(cur), String(cur)));
    s.value = typeof cur === "string" ? cur : "";
    s.addEventListener("change", () => { void save(f.path, s.value || null, note).then((ok) => { if (!ok) { const v = get(cfg(), f.path); s.value = typeof v === "string" ? v : ""; } }); });
    input = s;
  } else if (ENUMS[f.path]) {
    const s = document.createElement("select");
    s.append(...ENUMS[f.path].map((v) => new Option(v, v)));
    s.value = String(cur);
    s.addEventListener("change", () => { void save(f.path, s.value, note).then((ok) => { if (!ok) s.value = String(get(cfg(), f.path)); }); });
    input = s;
  } else {
    const t = document.createElement("input");
    t.type = typeof def === "number" ? "number" : "text";
    if (typeof def === "number") t.step = "any";
    t.value = Array.isArray(cur) ? cur.join(", ") : cur == null ? "" : String(cur);
    const commit = () => {
      const v = t.value.trim();
      if (typeof def === "number" && (v === "" || !Number.isFinite(Number(v)))) { // an empty box would save 0
        const old = get(cfg(), f.path);
        t.value = old == null ? "" : String(old);
        note.className = "set-note error";
        note.textContent = "enter a number";
        return;
      }
      const value = typeof def === "number" ? Number(v)
        : f.kind === "list" ? v.split(",").map((x) => x.trim()).filter(Boolean)
        : (f.kind === "nullable" || f.kind === "folder") && !v ? null : v;
      save(f.path, value, note);
    };
    t.addEventListener("change", commit);
    input = t;
    if (f.kind === "folder") {
      const wrap = document.createElement("span");
      wrap.className = "set-inline";
      wrap.append(t, button("Browse…", async () => {
        const dir = await pickFolder("Start folder for new workspaces").catch(() => null);
        if (typeof dir === "string") { t.value = dir; commit(); }
      }));
      input = wrap;
    }
  }
  row.append(label, input, note);
  return row;
}

// --- cmux compatibility: the optional `cmux` command (a cmux.cmd next to mb.exe) ---
async function renderCompat(el: HTMLElement) {
  const head = document.createElement("div");
  head.className = "set-sub";
  head.textContent = "Compatibility";
  const row = document.createElement("label");
  row.className = "set-row check";
  const c = document.createElement("input");
  c.type = "checkbox";
  const note = document.createElement("span");
  note.className = "set-note";
  const text = document.createElement("span");
  text.className = "set-label";
  text.innerHTML = `Make <code>cmux</code> commands work (for scripts written for cmux)<br><span class="set-dim">Adds a small cmux.cmd next to mb.exe that runs mb with cmux's command names (new-split, send, notify, …).
    Muxbird is not affiliated with cmux; this is only compatibility.</span>`;
  const state = await invoke<string>("cmux_shim", { action: "status" }).catch((e) => `error: ${e}`);
  c.checked = state === "on";
  if (state.startsWith("other")) {
    c.disabled = true;
    note.textContent = `another cmux.cmd is already there (${state.slice(7)}); left alone`;
  }
  c.addEventListener("change", async () => {
    note.className = "set-note";
    try {
      const r = await invoke<string>("cmux_shim", { action: c.checked ? "on" : "off" });
      c.checked = r === "on";
      note.textContent = r === "on" ? "on — new terminals can run cmux …" : "off";
    } catch (e) {
      c.checked = !c.checked;
      note.className = "set-note error";
      note.textContent = String(e);
    }
  });
  row.append(c, text, note);
  el.append(head, row);
}

// --- Phone alerts (ntfy): off by default; turning it on makes a private topic and shows how to subscribe ---
async function renderPhone(el: HTMLElement) {
  const head = document.createElement("div");
  head.className = "set-sub";
  head.textContent = "Phone alerts";
  const intro = document.createElement("p");
  intro.className = "set-dim";
  intro.textContent = "Get “<agent> needs you” on your phone when an agent waits while you're away from Muxbird. Uses the free ntfy app (no account). Only the agent, workspace and chat name are sent — the message text only if you allow it.";
  el.append(head, intro);
  const p = cfg().notifications.phone;
  const on = document.createElement("label");
  on.className = "set-row check";
  const c = document.createElement("input");
  c.type = "checkbox";
  c.checked = p.enabled;
  const note = document.createElement("span");
  note.className = "set-note";
  const label = document.createElement("span");
  label.className = "set-label";
  label.textContent = "Send phone alerts";
  c.addEventListener("change", async () => {
    try {
      const changes: [string[], unknown][] = [[["notifications", "phone", "enabled"], c.checked]];
      if (c.checked && !cfg().notifications.phone.topic) {
        changes.push([["notifications", "phone", "topic"], newTopic((n) => crypto.getRandomValues(new Uint8Array(n)))]);
      }
      await updateConfig(changes);
      render(); // shows (or hides) the topic, QR code and test button
    } catch (e) {
      c.checked = !c.checked;
      note.textContent = String(e);
      note.className = "set-note error";
    }
  });
  on.append(c, label, note);
  el.append(on);
  if (!p.enabled || !p.topic) return;
  const link = `${p.server}/${p.topic}`;
  const box = document.createElement("div");
  box.className = "set-phone";
  const qr = qrcode(0, "M");
  qr.addData(link);
  qr.make();
  const text = document.createElement("div");
  text.innerHTML = `<p>1. Install <b>ntfy</b> on your phone (Android / iPhone, free).<br>2. Scan this code, or subscribe to the topic below in the app.</p>
    <p class="set-dim">Topic: <code class="set-topic"></code><br>Link: <a class="set-link" href="#"></a></p>
    <p class="set-dim">Anyone who knows the topic can read your alerts, so keep it private. “New topic” makes another one.</p>`;
  text.querySelector(".set-topic")!.textContent = p.topic;
  const a = text.querySelector<HTMLAnchorElement>(".set-link")!;
  a.textContent = link;
  a.addEventListener("click", (e) => { e.preventDefault(); navigator.clipboard?.writeText(link).catch(() => {}); a.title = "copied"; });
  const testNote = document.createElement("span");
  testNote.className = "set-note";
  text.append(
    button("Send test", async () => {
      testNote.textContent = "…";
      testNote.className = "set-note";
      try {
        const code = await sendPhone("Muxbird test", "If you can read this, phone alerts work.");
        testNote.textContent = code >= 200 && code < 300 ? "sent — check your phone" : `the server answered ${code}`;
        if (code < 200 || code >= 300) testNote.className = "set-note error";
      } catch (e) {
        testNote.textContent = String(e);
        testNote.className = "set-note error";
      }
    }), " ",
    button("New topic", async () => {
      if (!confirm("Make a new topic? Phones subscribed to the old one stop getting alerts.")) return;
      try {
        await updateConfig([[["notifications", "phone", "topic"], newTopic((n) => crypto.getRandomValues(new Uint8Array(n)))]]);
        render();
      } catch (e) {
        testNote.textContent = String(e);
        testNote.className = "set-note error";
      }
    }), " ", testNote);
  const code = document.createElement("div");
  code.className = "set-qr";
  code.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); // our own SVG, built from the link
  box.append(code, text);
  el.append(box);
  for (const f of [
    { path: "notifications.phone.server", label: "ntfy server (https://ntfy.sh or your own)" },
    { path: "notifications.phone.awaySeconds", label: "Only when Muxbird has been in the background for (seconds)" },
    { path: "notifications.phone.includeMessage", label: "Include the agent's message text" },
  ]) el.append(await control(f));
}

// --- Agents: integrations (the same mb install-hooks as the CLI and the welcome screen) + resume per agent ---
type HookStatus = { agent: string; name: string; file: string | null; installed: boolean; found: boolean };

export async function hookStatus(): Promise<HookStatus[]> {
  return JSON.parse(await invoke<string>("agent_hooks", { action: "status" }));
}

async function renderAgents(el: HTMLElement) {
  const intro = document.createElement("p");
  intro.className = "set-dim";
  intro.textContent = "Let Muxbird show “needs you” and “finished” for an agent. This changes the agent's own settings file (a backup is made first); turning it off removes only what Muxbird added.";
  el.append(intro);
  const list = await hookStatus().catch(() => [] as HookStatus[]);
  for (const h of list) {
    const row = document.createElement("label");
    row.className = "set-row check";
    const c = document.createElement("input");
    c.type = "checkbox";
    c.checked = h.installed;
    const note = document.createElement("span");
    note.className = "set-note";
    const text = document.createElement("span");
    text.className = "set-label";
    text.innerHTML = `${h.name}${h.found ? "" : " <span class='set-dim'>(not installed on this PC)</span>"}<br><span class='set-dim set-file'></span>`;
    text.querySelector(".set-file")!.textContent = `changes ${h.file ?? "?"}`;
    c.addEventListener("change", async () => {
      const install = c.checked;
      if (!confirm(`${install ? "Change" : "Remove Muxbird's lines from"} ${h.file}? A backup is made first.`)) {
        c.checked = !install;
        return;
      }
      note.textContent = "…";
      try {
        await invoke("agent_hooks", { action: install ? "install" : "uninstall", agent: h.agent });
        note.textContent = install ? "set up — restart the agent" : "removed";
        note.className = "set-note";
      } catch (e) {
        c.checked = !install;
        note.textContent = String(e);
        note.className = "set-note error";
      }
    });
    row.append(c, text, note);
    el.append(row);
  }
  const resume = document.createElement("div");
  resume.className = "set-sub";
  resume.textContent = "Resume after a restart";
  el.append(resume);
  for (const k of AGENT_KINDS) {
    if (!AGENT_INFO[k].resume()) continue; // no documented resume command
    el.append(await control({ path: `agents.resume.${k}`, label: `${AGENT_INFO[k].name}: ${AGENT_INFO[k].resume()}` }));
  }
}

// --- Shortcuts: a searchable list; click a key to press a new one (with a conflict warning) ---
function renderShortcuts(el: HTMLElement) {
  const search = document.createElement("input");
  search.className = "set-search";
  search.placeholder = "Search actions…";
  const list = document.createElement("div");
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...actions.filter((a) => !q || a.title.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)).map((a) => {
      const row = document.createElement("div");
      row.className = "set-row key";
      const name = document.createElement("span");
      name.className = "set-label";
      name.textContent = a.title;
      const key = button(keyLabel(a.id) || "—", () => capture(a.id, key, note, draw));
      key.classList.add("set-key");
      const note = document.createElement("span");
      note.className = "set-note";
      const reset = button("Default", () => save(`shortcuts.bindings.${a.id}`, undefined, note).then(draw));
      row.append(name, key, reset, note);
      return row;
    }));
  };
  search.addEventListener("input", draw);
  el.append(search, list);
  draw();
}

let capturing: ((e: KeyboardEvent) => void) | null = null;
function capture(id: string, btn: HTMLButtonElement, note: HTMLElement, redraw: () => void) {
  if (capturing) window.removeEventListener("keydown", capturing, true);
  btn.textContent = "press a key… (Esc = cancel)";
  capturing = (e: KeyboardEvent) => {
    e.preventDefault();
    e.stopImmediatePropagation(); // the key must not run its current action while it's being chosen
    if (["Shift", "Control", "Alt", "Meta", "AltGraph"].includes(e.key)) return;
    window.removeEventListener("keydown", capturing!, true);
    capturing = null;
    if (e.key === "Escape") return void redraw();
    const k = eventKey(e);
    if (!k) return void redraw();
    if (!k.code || !formatKey(canonical(k)).match(/[^+]$/)) {
      // no physical key code (synthetic input, some IME keys): it couldn't be matched later, so don't save it
      redraw();
      note.className = "set-note error";
      note.textContent = "that key can't be used for a shortcut";
      return;
    }
    const canon = canonical(k);
    const owner = bindingOwner(canon, id);
    const text = formatKey(canon);
    const apply = () => save(`shortcuts.bindings.${id}`, text, note).then(redraw);
    if (owner) {
      btn.textContent = text;
      note.className = "set-note error";
      note.textContent = `also used by “${actions.find((a) => a.id === owner)?.title ?? owner}”. `;
      note.append(button("Use anyway", apply), " ", button("Cancel", redraw));
    } else apply();
  };
  window.addEventListener("keydown", capturing, true);
}

function render() {
  root.innerHTML = `<div class="set-head"><b>Settings</b><span class="set-dim"> — saved to muxbird.json (comments kept), applied right away</span><button class="set-close" title="Close (Esc)">×</button></div>
    <div class="set-body"><div class="set-nav"></div><div class="set-page"></div></div>`;
  root.querySelector(".set-close")!.addEventListener("click", closeSettings);
  const nav = root.querySelector<HTMLElement>(".set-nav")!;
  nav.append(...SECTIONS.map((s, i) => {
    const b = document.createElement("div");
    b.className = "set-tab" + (i === section ? " active" : "");
    b.textContent = s.title;
    b.addEventListener("click", () => { section = i; render(); });
    return b;
  }));
  const page = root.querySelector<HTMLElement>(".set-page")!;
  const s = SECTIONS[section];
  (async () => {
    if (s.fields) for (const f of s.fields) page.append(await control(f));
    if (s.custom) await s.custom(page);
  })();
}

export function openSettingsScreen(title?: string) {
  section = Math.max(0, SECTIONS.findIndex((s) => s.title === title));
  render();
  root.hidden = false;
  setOverlay("settings", true);
  ensureMainFocus();
  root.focus();
}

export function closeSettings() {
  if (root.hidden) return;
  if (capturing) window.removeEventListener("keydown", capturing, true);
  capturing = null;
  root.hidden = true;
  setOverlay("settings", false);
  refocusCurrent();
}

root.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !capturing) {
    e.preventDefault();
    closeSettings();
  }
});
