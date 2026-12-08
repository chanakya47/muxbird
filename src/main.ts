import { invoke } from "@tauri-apps/api/core";
import { noteCurrent } from "./switcher";
import { checkForUpdates } from "./updater";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { homeDir } from "@tauri-apps/api/path";
import { isPermissionGranted, requestPermission } from "@tauri-apps/plugin-notification";
import { activeWorkspace, currentSurface, setContainer, setOnChange, createWorkspace, closeSurfaceByPty, startPolling, openFolderWorkspace, syncBadge, refocusCurrent, locateSurface, focusSurface } from "./workspaces";
import { dropText } from "./osc";
import { installGlobalHandlers, logError } from "./log";
import { showProblem } from "./problems";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { windowTitle } from "./panes";
import { initTitleBar, setTitleText } from "./titlebar";
installGlobalHandlers(showProblem);
listen<string>("app-problem", (e) => showProblem(e.payload)); // a Rust panic
import { loadShells } from "./shells";
loadShells(); // detect the shells early (the palette and the "+" menu list them)
import { initSidebar, renderSidebar, setHome, setQueueBadge } from "./sidebar";
import { setAppKeyFilter } from "./terminal";
import { startApi } from "./api";
import { initPanel } from "./notifpanel";
import { startCloseHandling } from "./closing";
import { openQueue } from "./queuepanel";
import { announcePaused, onQueueChange, queueBadge, startQueueRunner } from "./queuerunner";
import { openWorkspaceChats } from "./palette";
import { markDirty, restoreAtStartup, startSessionSaving } from "./session";
import { onDispatchChange, startDispatchWatcher } from "./dispatch";
import { initDispatchWindow } from "./dispatchwin";
import { listDays, setActivityResolver } from "./activity";
import { chatName } from "./panes";
import { total } from "./usage";
import { startBrowserEvents, scheduleSync } from "./browser";
import { applyBindings, eventKey, handleKey, isAppKey, runAction } from "./actions";
import { cfg } from "./configmodel";
import { loadConfig, startConfigWatch, refreshTerminals, firstRun } from "./config";
import { checkClaudeHooks } from "./hooksnotice";
import { maybeWelcome } from "./welcome";
import "./refresh.css"; // last: its rules win over the older stylesheets (styles.css, dispatch.css)

initTitleBar();
const main = document.getElementById("terminals")!;
initSidebar(document.getElementById("sidebar")!);
setContainer(main);
setQueueBadge(queueBadge);
onQueueChange(() => { renderSidebar(); markDirty(); });
document.addEventListener("muxbird-tree", () => markDirty());
document.addEventListener("muxbird-queue", (e) => openQueue((e as CustomEvent<string>).detail));
document.addEventListener("muxbird-more", (e) => openWorkspaceChats((e as CustomEvent<string>).detail));
initPanel(main);
let shownTitle = "";
setOnChange(() => {
  renderSidebar();
  noteCurrent();
  const ws = activeWorkspace();
  const title = windowTitle(ws?.name, ws && currentSurface(ws));
  if (title !== shownTitle) {
    shownTitle = title;
    setTitleText(title);
    getCurrentWindow().setTitle(title).catch((e) => logError("setTitle", e, "warn"));
  }
  scheduleSync(); // a sidebar re-render can shift the layout under a browser webview
  markDirty(); // saved 2s after the last change
  syncBadge(); // tray + taskbar unread count
});
homeDir().then((h) => { setHome(h); renderSidebar(); }).catch(() => {});
// ask once at startup; toasts are skipped silently if denied
isPermissionGranted().then((ok) => { if (!ok) requestPermission(); }).catch(() => {});

const warnings = applyBindings();
if (warnings.length) console.warn(warnings.join("\n"));
setAppKeyFilter(isAppKey);
window.addEventListener("keydown", (e) => {
  const k = eventKey(e);
  // preventDefault also keeps WebView2 from opening devtools (Ctrl+Shift+I) or reloading (Ctrl+Shift+R)
  if (k && handleKey(k)) e.preventDefault();
});

listen<{ id: string }>("pty-exit", ({ payload }) => closeSurfaceByPty(payload.id));
startBrowserEvents((k) => handleKey(k, true)); // keys pressed inside a web page arrive here (AcceleratorKeyPressed)

// the activity log names the workspace, chat and agent of a tab (and the tokens its chat has used so far)
setActivityResolver((id) => {
  const loc = locateSurface(id);
  if (!loc) return null;
  const s = loc.surface;
  const tokens = s.kind === "terminal" && s.usage ? Object.values(s.usage.byModel).reduce((n, t) => n + total(t), 0) : 0;
  return { ws: loc.ws.name, chat: chatName(s) ?? "", agent: s.kind === "terminal" ? (s.agent?.kind ?? "") : "", tokens };
});
startApi();
startCloseHandling();
// settings first (fonts, shell, shortcuts), then the saved session instead of the default "Workspace 1"
invoke("browser_close_all").catch(() => {}); // webviews left over from an earlier load of this page (dev reload)
loadConfig().then(() => {
  if (cfg().app.startMinimized) invoke("app_start_minimized").catch(() => {});
  return restoreAtStartup();
}).then(async (restored) => {
  // started with a folder (`muxbird.exe C:\code`, Explorer): a workspace there, after the restored session
  const folder = await invoke<string | null>("launch_folder").catch(() => null);
  try {
    if (folder) await openFolderWorkspace(folder);
    else if (!restored) await createWorkspace();
  } catch (e) {
    logError("startup workspace", e); // saving, queues and the Dispatch watcher must still start
  }
  startSessionSaving();
  announcePaused();
  startQueueRunner();
  startDispatchWatcher();
  initDispatchWindow();
  onDispatchChange(markDirty);
  void listDays(cfg().agents.activityDays); // also deletes days older than the setting
  await checkClaudeHooks(); // read-only: offers a Fix if the hooks call another exe
  maybeWelcome(firstRun); // a brand-new user: the welcome screen, once
  // opt-in only (app.checkForUpdates, default off): a quiet check a few seconds after startup
  if (cfg().app.checkForUpdates) setTimeout(() => checkForUpdates(false), 8000);
});
// the global hotkey brought the window forward: focus the active surface
listen("focus-current", () => refocusCurrent());
// tray menu items run registry actions (newWorkspace, openFolder, toggleNotifications, jumpToUnread, openSettings)
listen<string>("tray-action", ({ payload }) => runAction(payload));
// a second launch with a folder (the single-instance plugin hands it to this app)
listen<string>("open-folder", ({ payload }) => { openFolderWorkspace(payload); });
startPolling();
startConfigWatch();

// the cell width depends on the loaded font and the display scaling: recompute when either changes
document.fonts.ready.then(() => refreshTerminals());
const watchScaling = () => matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener("change", () => { refreshTerminals(); watchScaling(); }, { once: true });
watchScaling();

// files dropped from Explorer onto a terminal: their paths, quoted when they contain spaces (how Claude Code attaches
// dropped images). Web pages get their own drops (the browser webviews don't use Tauri's drop handler).
getCurrentWebview().onDragDropEvent(({ payload }) => {
  if (payload.type !== "drop" || !payload.paths.length) return;
  const el = document.elementFromPoint(payload.position.x / devicePixelRatio, payload.position.y / devicePixelRatio);
  const id = el?.closest<HTMLElement>(".surface")?.dataset.surfaceId;
  const s = id ? locateSurface(id)?.surface : null;
  if (s?.kind !== "terminal" || !s.handle) return;
  s.handle.term.paste(dropText(payload.paths));
  s.typedAt = Date.now(); // a queued prompt must not be added to it
  focusSurface(s.id);
});
