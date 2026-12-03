// "Something went wrong" (a Rust panic or an unhandled error in the UI): a small banner with Copy report and
// Report on GitHub. Nothing is sent automatically: the report is built locally (mb diagnostics --report, the user's
// folder and name replaced by <user>) and only copied, or opened as a pre-filled new GitHub issue in the browser.
import { invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";
import { hideNotice, showNotice } from "./hooksnotice";

// TODO (Phase 15): the real repository address once it's public
export const REPO_URL = "https://github.com/Chanakya47/muxbird";
export const SITE_URL = "https://Chanakya47.github.io/muxbird/";
export const DONATE_URL = "https://github.com/sponsors/Chanakya47";

let lastShown = 0;

const diagnose = () => invoke<string>("problem_report").catch((e) => `(diagnostics unavailable: ${e})`);

async function report(what: string): Promise<string> {
  const diag = await diagnose();
  return `**What happened**\n${what}\n\n**What I was doing**\n(please describe)\n\n**Diagnostics**\n\`\`\`\n${diag.trim()}\n\`\`\`\n`;
}

/** The bug-report form, pre-filled by field id (.github/ISSUE_TEMPLATE/bug_report.yml; blank issues are off, so a
 *  plain `?body=` would be dropped). Kept under GitHub's URL limit. */
export function issueUrl(title: string, what: string, diagnostics: string): string {
  const d = diagnostics.length > 6000 ? diagnostics.slice(0, 6000) + "\n…(cut)" : diagnostics;
  return `${REPO_URL}/issues/new?template=bug_report.yml&title=${encodeURIComponent(title)}&what=${encodeURIComponent(what)}&diagnostics=${encodeURIComponent(d)}`;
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
      await openUrl(issueUrl(`Problem: ${what.slice(0, 80)}`, what, (await diagnose()).trim())).catch(() => {});
      hideNotice();
    }],
    ["×", hideNotice],
  ]);
}
