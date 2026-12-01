/// <reference types="vite/client" />
// "About Muxbird" (palette): version, licence, links and the open-source credits. An overlay like the palette.
import { openUrl } from "@tauri-apps/plugin-opener";
import { checkForUpdates } from "./updater";
import { REPO_URL, SITE_URL, DONATE_URL } from "./problems";
import { getVersion } from "@tauri-apps/api/app";
import { ensureMainFocus, setOverlay } from "./browser";
import { refocusCurrent } from "./workspaces";
import { CREDITS } from "./credits";
import mark from "../assets/logo-mark.svg";

const root = document.createElement("div");
root.className = "palette about";
root.hidden = true;
root.tabIndex = -1;
document.body.appendChild(root);

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export async function openAbout() {
  const version = await getVersion().catch(() => "?");
  root.innerHTML = `
    <div class="about-head">
      <img src="${mark}" alt="" width="56" height="56">
      <div><div class="about-name">Muxbird ${esc(version)}</div>
      <div class="about-dim">Run every agent. Know who needs you.</div></div>
      <button class="about-close" title="Close (Esc)">×</button>
    </div>
    <div class="about-body">
      <p>Free and open source under the MIT licence. No telemetry, no account.</p>
      <p class="about-dim">Muxbird is a hobby project by an independent developer, built out of curiosity. It&#39;s free and open source. Updates and fixes come when I have time, so please be patient.</p>
      <p class="about-dim">Inspired by cmux; not affiliated with cmux or wmux.</p>
      <p class="about-links"><a data-url="${REPO_URL}">GitHub</a> · <a data-url="${SITE_URL}">Website</a> · <a data-url="${DONATE_URL}">Donate</a> · <a data-url="${REPO_URL}/blob/main/PRIVACY.md">Privacy</a></p>
      <p><button class="set-btn about-update">Check for updates</button></p>
      <div class="about-credits-title">Open-source components</div>
      <div class="about-credits">${CREDITS.map(([n, l]) => `<div><span>${esc(n)}</span><span class="about-dim">${esc(l)}</span></div>`).join("")}</div>
    </div>`;
  root.querySelector(".about-close")!.addEventListener("click", () => closeAbout());
  root.querySelector(".about-update")!.addEventListener("click", () => { closeAbout(); checkForUpdates(true); });
  root.querySelectorAll<HTMLAnchorElement>("a[data-url]").forEach((a) => a.addEventListener("click", () => openUrl(a.dataset.url!).catch(() => {})));
  root.hidden = false;
  setOverlay("about", true);
  ensureMainFocus(); // a web page may hold native focus
  root.focus();
}

export function closeAbout() {
  if (root.hidden) return;
  root.hidden = true;
  setOverlay("about", false);
  refocusCurrent();
}

root.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeAbout();
  }
});
document.addEventListener("mousedown", (e) => {
  if (!root.hidden && !root.contains(e.target as Node)) closeAbout();
});
