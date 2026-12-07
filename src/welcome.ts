// First-run welcome (only when this start created muxbird.json, or from the palette "Show welcome"): 4 short
// pages. Nothing is written until Finish; agent integrations go through the same `mb install-hooks` as the
// settings screen (backup first). Unchecked agents are not touched.
/// <reference types="vite/client" />
import { openUrl } from "@tauri-apps/plugin-opener";
import { REPO_URL } from "./problems";
import { invoke } from "@tauri-apps/api/core";
import { homeDir } from "@tauri-apps/api/path";
import { pickFolder } from "./folderpicker";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { isAppKey, keyLabel } from "./actions";
import { ensureMainFocus, setOverlay } from "./browser";
import { updateConfig } from "./config";
import { cfg } from "./configmodel";
import { hookStatus } from "./settings";
import { loadShells } from "./shells";
import { refocusCurrent } from "./workspaces";
import mark from "../assets/logo-mark.svg";

const root = document.createElement("div");
root.className = "palette welcome";
root.hidden = true;
root.tabIndex = -1;
document.body.appendChild(root);

let page = 0;
const choice = { shell: null as string | null, folder: null as string | null, agents: new Set<string>(), updates: false };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

async function body(): Promise<string> {
  if (page === 0) {
    const keys: [string, string][] = [
      ["newWorkspace", "New workspace"], ["splitRight", "Split right"], ["newSurface", "New tab"],
      ["agentNavigator", "Agents: who needs you"], ["jumpToUnread", "Jump to what needs you"], ["commandPalette", "Command palette"],
    ];
    return `<div class="wel-hero"><img src="${mark}" alt="" width="64" height="64"><div><div class="about-name">Welcome to Muxbird</div>
      <div class="about-dim">Run every agent. Know who needs you.</div></div></div>
      <p>Workspaces on the left, terminals and agents on the right. The keys worth knowing:</p>
      <div class="wel-keys">${keys.map(([id, t]) => `<div><span class="set-key">${esc(keyLabel(id) || "—")}</span> ${esc(t)}</div>`).join("")}</div>`;
  }
  if (page === 1) {
    const shells = await loadShells();
    const home = await homeDir().catch(() => "your user folder");
    // "Default" keeps the setting empty (PowerShell 7 if installed, else Windows PowerShell); a custom exe path set in muxbird.json stays selectable, so Next never changes it
    const cur = choice.shell ?? "";
    const opts = [{ id: "", name: "Default" }, ...shells, ...(cur && !shells.some((s) => s.id === cur) ? [{ id: cur, name: cur }] : [])];
    return `<p><b>Your shell</b></p><select class="wel-shell">${opts.map((s) => `<option value="${esc(s.id)}"${cur === s.id ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select>
      <p><b>Start folder for new workspaces</b></p><div class="set-inline"><input class="wel-folder" type="text" placeholder="${esc(home)}" value="${esc(choice.folder ?? "")}"><button class="set-btn wel-browse">Browse…</button></div>`;
  }
  if (page === 2) {
    const list = (await hookStatus().catch(() => [])).filter((h) => h.found);
    if (!list.length) return `<p>No coding agents found on this PC yet (Claude Code, Codex, Gemini CLI, Aider…). You can turn them on later in Settings → Agents.</p>`;
    return `<p>Let Muxbird show <b>“needs you”</b> and <b>“finished”</b> for these agents? Each one changes the agent's own settings file (a backup is made first). Unchecked = not touched.</p>
      ${list.map((h) => `<label class="set-row check"><input type="checkbox" data-agent="${esc(h.agent)}"${choice.agents.has(h.agent) || h.installed ? " checked" : ""}${h.installed ? " disabled" : ""}>
        <span class="set-label">${esc(h.name)}${h.installed ? " (already set up)" : ""}<br><span class="set-dim">changes ${esc(h.file ?? "?")}</span></span></label>`).join("")}`;
  }
  return `<p><b>All set.</b> Muxbird asks Windows for permission to show notifications when an agent needs you.</p>
    <label class="set-row check"><input type="checkbox" class="wel-updates"${choice.updates ? " checked" : ""}>
      <span class="set-label">Check for updates when Muxbird starts<br><span class="set-dim">Asks GitHub whether a newer version exists (it sends your version and Windows type, nothing else). Off by default; an update only installs when you click. You can also use “Check for updates” any time.</span></span></label>
    <p class="about-dim">Press <b>Ctrl+Shift+/</b> any time to see every keyboard shortcut. The README has the full CLI reference. A one-person hobby project, free and open source. Fixes may take a little time. Sorry, and thank you for understanding.</p>
    <p class="about-dim about-links">If something goes wrong, <a href="#" data-url="${REPO_URL}/issues/new/choose">I&#39;d be grateful if you told me</a>. The easiest way is to open an issue on GitHub. For questions or ideas, use <a href="#" data-url="${REPO_URL}/discussions">Discussions</a>. Security problems: please report them privately (see <a href="#" data-url="${REPO_URL}/blob/main/SECURITY.md">Security</a>).</p>`;
}

async function render() {
  root.innerHTML = `<div class="wel-page">${await body()}</div><div class="wel-foot">
    <button class="set-btn wel-skip">Skip</button><span class="about-dim">${page + 1} / 4</span>
    ${page > 0 ? `<button class="set-btn wel-back">Back</button>` : ""}<button class="set-btn wel-next">${page === 3 ? "Finish" : "Next"}</button></div>`;
  root.querySelectorAll<HTMLAnchorElement>("a[data-url]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openUrl(a.dataset.url!).catch(() => {}); }));
  root.querySelector(".wel-skip")!.addEventListener("click", () => closeWelcome());
  root.querySelector(".wel-back")?.addEventListener("click", () => { keep(); page--; render(); });
  root.querySelector(".wel-next")!.addEventListener("click", () => { keep(); if (page === 3) finish(); else { page++; render(); } });
  root.querySelector(".wel-browse")?.addEventListener("click", async () => {
    const dir = await pickFolder("Start folder for new workspaces").catch(() => null);
    if (typeof dir === "string") root.querySelector<HTMLInputElement>(".wel-folder")!.value = dir;
  });
}

/** Remembers the current page's choices (nothing is written yet). */
function keep() {
  const shell = root.querySelector<HTMLSelectElement>(".wel-shell");
  if (shell) choice.shell = shell.value || null;
  const updates = root.querySelector<HTMLInputElement>(".wel-updates");
  if (updates) choice.updates = updates.checked;
  const folder = root.querySelector<HTMLInputElement>(".wel-folder");
  if (folder) choice.folder = folder.value.trim() || null;
  root.querySelectorAll<HTMLInputElement>("input[data-agent]").forEach((c) => {
    if (c.disabled) return;
    if (c.checked) choice.agents.add(c.dataset.agent!); else choice.agents.delete(c.dataset.agent!);
  });
}

async function finish() {
  const errors: string[] = [];
  try {
    await updateConfig([[["terminal", "shell"], choice.shell], [["app", "defaultWorkspacePath"], choice.folder], [["app", "checkForUpdates"], choice.updates]]);
  } catch (e) {
    errors.push(`settings: ${e}`);
  }
  for (const agent of choice.agents) {
    await invoke("agent_hooks", { action: "install", agent }).catch((e) => errors.push(`${agent}: ${e}`));
  }
  if (!(await isPermissionGranted().catch(() => true))) await requestPermission().catch(() => {});
  localStorage.setItem("muxbird.welcomeDone", "1");
  if (errors.length) alert(`Some choices weren't saved:\n${errors.join("\n")}`);
  closeWelcome();
}

export async function openWelcome() {
  page = 0;
  choice.shell = cfg().terminal.shell;
  choice.folder = cfg().app.defaultWorkspacePath;
  choice.agents.clear();
  await render();
  root.hidden = false;
  setOverlay("welcome", true);
  ensureMainFocus();
  root.focus();
}

export function closeWelcome() {
  if (root.hidden) return;
  root.hidden = true;
  localStorage.setItem("muxbird.welcomeDone", "1"); // Skip also counts: it shows only once by itself
  setOverlay("welcome", false);
  refocusCurrent();
}

/** At startup: only for a brand-new user (this start created muxbird.json). */
export function maybeWelcome(firstRun: boolean) {
  if (firstRun && !localStorage.getItem("muxbird.welcomeDone")) openWelcome();
}

root.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeWelcome();
  }
});

// An app shortcut (new workspace, split…) acts behind the box and moves focus away, so Esc no longer reaches it and the box
// stays on top of work the user has started. A shortcut means they are done with the tour: close it, let the key run.
window.addEventListener("keydown", (e) => {
  if (root.hidden) return;
  if (e.key === "Escape") { e.preventDefault(); closeWelcome(); } else if (isAppKey(e)) closeWelcome();
}, true);
