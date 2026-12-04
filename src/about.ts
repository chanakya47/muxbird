/// <reference types="vite/client" />
// "About Muxbird" (palette): version, licence, links and the open-source credits. An overlay like the palette.
import { openUrl } from "@tauri-apps/plugin-opener";
import { checkForUpdates } from "./updater";
import { REPO_URL, SITE_URL, DONATE_URL } from "./problems";
import { getVersion } from "@tauri-apps/api/app";
import { ensureMainFocus, setOverlay } from "./browser";
import { refocusCurrent } from "./workspaces";
import { CREDITS } from "./credits";
import { runAction } from "./actions";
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
      <p class="about-why"><b>Why Muxbird?</b> Mux comes from multiplexing: bringing many sessions into one place. Bird stands for freedom and effortless navigation. Since the app is also free and open source, I thought the name Muxbird perfectly represented what I wanted to build.</p>
      <p>Free and open source under the MIT licence. No telemetry, no account.</p>
      <p class="about-dim">Thank you for trying Muxbird. It&#39;s a small hobby project, built by one person in their spare time, out of curiosity. It&#39;s free and open source. I can&#39;t always reply or fix things as quickly as I&#39;d like, and I&#39;m sorry when that happens. If something goes wrong, <a href="#" data-url="${REPO_URL}/issues/new/choose">I&#39;d be grateful if you told me</a>. The easiest way is to open an issue on GitHub. For questions or ideas, use <a href="#" data-url="${REPO_URL}/discussions">Discussions</a>. Security problems: please report them privately (see <a href="#" data-url="${REPO_URL}/blob/main/SECURITY.md">Security</a>). I&#39;ll do my best. Thank you for understanding.</p>
      <p class="about-dim">Inspired by cmux; not affiliated with cmux or wmux.</p>
      <p class="about-links"><a href="#" data-url="${REPO_URL}">GitHub</a> · <a href="#" data-url="${SITE_URL}">Website</a> · <a href="#" data-url="${DONATE_URL}">Donate</a> · <a href="#" data-url="${REPO_URL}/blob/main/PRIVACY.md">Privacy</a></p>
      <p><button class="set-btn about-update">Check for updates</button> <button class="set-btn about-keys">Keyboard shortcuts</button></p>
      <div class="about-credits-title">Open-source components</div>
      <div class="about-credits">${CREDITS.map(([n, l]) => `<div><span>${esc(n)}</span><span class="about-dim">${esc(l)}</span></div>`).join("")}</div>
    </div>`;
  root.querySelector(".about-close")!.addEventListener("click", () => closeAbout());
  root.querySelector(".about-keys")!.addEventListener("click", () => { closeAbout(); runAction("shortcutSheet"); });
  root.querySelector(".about-update")!.addEventListener("click", () => { closeAbout(); checkForUpdates(true); });
  root.querySelectorAll<HTMLAnchorElement>("a[data-url]").forEach((a) => a.addEventListener("click", (e) => { e.preventDefault(); openUrl(a.dataset.url!).catch(() => {}); }));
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
