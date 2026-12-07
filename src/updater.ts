// Updates: tauri-plugin-updater against the GitHub Releases `latest.json` (signed; the public key is in
// tauri.conf.json). Nothing is checked unless the user presses "Check for updates" or turned on
// app.checkForUpdates (default off), and nothing is installed without a click. The session is saved first.
// A portable copy only says that a new version exists and links to the release (an installer must not run for it).
import { invoke } from "@tauri-apps/api/core";
import { check } from "@tauri-apps/plugin-updater";
import { openUrl } from "@tauri-apps/plugin-opener";
import { getVersion } from "@tauri-apps/api/app";
import { hideNotice, showNotice } from "./hooksnotice";
import { saveNow } from "./session";
import { REPO_URL } from "./problems";
import { logError } from "./log";

let busy = false;

/** `manual`: the user asked (always answer, also "up to date" and errors); otherwise only an update is shown. */
export async function checkForUpdates(manual: boolean): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    const portable = await invoke<boolean>("app_portable").catch(() => false);
    const update = await check();
    if (!update) {
      if (manual) showNotice(`Muxbird is up to date (${await getVersion().catch(() => "")}).`, [["OK", hideNotice]], true);
      return;
    }
    const text = `Muxbird ${update.version} is available (you have ${update.currentVersion}).`;
    if (portable) {
      showNotice(`${text} This is a portable copy: download the new ZIP.`, [
        ["Open the release page", () => { openUrl(`${REPO_URL}/releases/latest`).catch(() => {}); hideNotice(); }],
        ["Later", hideNotice],
      ]);
      return;
    }
    showNotice(`${text} It installs only now, when you click; your session is saved first.`, [
      ["Install and restart", () => install(update)],
      ["Later", hideNotice],
    ]);
  } catch (e) {
    logError("update check", e);
    if (manual) showNotice(`Couldn't check for updates: ${e instanceof Error ? e.message : String(e)}`, [["OK", hideNotice]], true);
  } finally {
    busy = false;
  }
}

async function install(update: NonNullable<Awaited<ReturnType<typeof check>>>) {
  hideNotice();
  try {
    await saveNow(); // the session (layout, folders, scrollback) is on disk before the installer closes the app
    let total = 0;
    let got = 0;
    let shown = -1;
    await update.downloadAndInstall((ev) => {
      if (ev.event === "Started") total = ev.data.contentLength ?? 0;
      else if (ev.event === "Progress") {
        got += ev.data.chunkLength;
        const pct = total ? Math.floor((got / total) * 100) : 0;
        if (pct >= shown + 20) {
          shown = pct;
          hideNotice();
          showNotice(`Downloading Muxbird ${update.version}… ${pct}%`, []);
        }
      } else if (ev.event === "Finished") {
        hideNotice();
        showNotice(`Installing Muxbird ${update.version}… it restarts by itself.`, []);
      }
    });
    // on Windows the installer closes the app; reaching this line means it didn't
    showNotice(`Muxbird ${update.version} is installed. Restart Muxbird to use it.`, [["OK", hideNotice]], true);
  } catch (e) {
    logError("update install", e);
    hideNotice();
    showNotice(`The update failed: ${e instanceof Error ? e.message : String(e)}. Your current version is untouched.`, [["OK", hideNotice]], true);
  }
}
