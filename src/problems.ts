// "Something went wrong" (a Rust panic or an unhandled error in the UI): a small banner with Copy report and
// Report on GitHub. Nothing is sent automatically: the report is built locally (mb diagnostics --report, the user's
// folder and name replaced by <user>) and only copied, or opened as a pre-filled new GitHub issue in the browser.
import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { hideNotice, showNotice } from "./hooksnotice";

// TODO (Phase 15): the real repository address once it's public
export const REPO_URL = "https://github.com/007shreehari/muxbird";
export const SITE_URL = "https://007shreehari.github.io/muxbird/";
export const DONATE_URL = "https://github.com/sponsors/007shreehari";

let lastShown = 0;

async function report(what: string): Promise<string> {
  const diag = await invoke<string>("problem_report").catch((e) => `(diagnostics unavailable: ${e})`);
  return `**What happened**\n${what}\n\n**What I was doing**\n(please describe)\n\n**Diagnostics**\n\`\`\`\n${diag.trim()}\n\`\`\`\n`;
}

/** GitHub's pre-filled new-issue address (title + body as URL parameters; kept under GitHub's URL limit). */
export function issueUrl(title: string, body: string): string {
  const b = body.length > 6000 ? body.slice(0, 6000) + "\n…(cut)" : body;
  return `${REPO_URL}/issues/new?labels=bug&title=${encodeURIComponent(title)}&body=${encodeURIComponent(b)}`;
}

export function showProblem(message: string) {
  if (Date.now() - lastShown < 60_000) return; // one banner a minute, even if errors repeat
  lastShown = Date.now();
  const what = message.split("\n")[0].slice(0, 300);
  showNotice("Something went wrong.", [
    ["Copy report", async () => {
      await writeText(await report(what)).catch(() => {});
      hideNotice();
    }],
    ["Report on GitHub", async () => {
      await openUrl(issueUrl(`Problem: ${what.slice(0, 80)}`, await report(what))).catch(() => {});
      hideNotice();
    }],
    ["×", hideNotice],
  ]);
}
