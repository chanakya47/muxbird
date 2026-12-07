#!/usr/bin/env node
// Generates the website's documentation from the source, so it can't drift from the app:
//   node scripts/gen-site.mjs            writes site/docs/*.html, site/changelog.html and fills the shared
//                                        header / footer / keyboard-tour blocks in site/index.html
//   node scripts/gen-site.mjs --check    writes nothing; exits 1 if any generated file is out of date, or if the home
//                                        page claims a shortcut or `mb` command that doesn't exist in the code
// Sources: src/actions.ts (shortcuts), src-tauri/src/bin/mb.rs (CLI help, hook files), src/configmodel.ts (settings),
// src/agents.ts + src-tauri/src/ports.rs (agents), src/spawncmd.ts, CHANGELOG.md, PRIVACY.md.
// Needs Node 24 (it imports src/configmodel.ts directly).
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { pathToFileURL } from "node:url";
import { pageGuides, pageFree, TOOL_SITES, WHY } from "./site-guides.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const CHECK = process.argv.includes("--check");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const REPO = (read("src/problems.ts").match(/REPO_URL = "(https:\/\/github\.com\/[^"]+)"/) || [])[1];
if (!REPO) throw new Error("REPO_URL not found in src/problems.ts");
const SPONSOR = (read("src/problems.ts").match(/DONATE_URL = "([^"]+)"/) || [])[1] || REPO;
const VERSION = JSON.parse(read("package.json")).version;
// the public address of the site (share previews, sitemap, 404 page); owner-based, from the app's own constant
const SITE = (read("src/problems.ts").match(/SITE_URL = "(https:\/\/[^"]+\/)"/) || [])[1];
if (!SITE) throw new Error("SITE_URL not found in src/problems.ts");
const HOME_TITLE = "Muxbird: every agent in one window";
const HOME_DESC = "A free, open-source Windows terminal for many AI coding agents, side by side. Know which one needs you.";
const SHORT = "A one-person hobby project, free and open source. Fixes may take a little time. Sorry, and thank you for understanding.";

// ------------------------------------------------------------------------------------------------ source readers

/** The shortcut registry: evaluates the array literal in src/actions.ts with every identifier stubbed (nothing runs). */
function loadActions() {
  const src = read("src/actions.ts");
  const start = src.indexOf("const range =");
  const arrStart = src.indexOf("export const actions: Action[] = [");
  const arrEnd = src.indexOf("\n];", arrStart);
  if (start < 0 || arrStart < 0 || arrEnd < 0) throw new Error("src/actions.ts: layout changed, update gen-site.mjs");
  const prelude = src.slice(start, arrStart).replace(/\(n: number\)/g, "(n)").replace(/: Action\b/g, "").replace(/ as const/g, "");
  const GROUPS = ["workspaces", "panes", "tabs (surfaces)", "notifications", "terminal and pane commands",
    "find in terminal (in a browser, the page's own Ctrl+F)", "palette", "settings", "session", "browser"];
  const LABEL = { workspaces: "Workspaces", panes: "Panes", "tabs (surfaces)": "Tabs", notifications: "Agents and notifications",
    "terminal and pane commands": "Terminal and layout", "find in terminal (in a browser, the page's own Ctrl+F)": "Find",
    palette: "Palette", settings: "Settings", session: "Session", browser: "Browser" };
  const lines = src.slice(arrStart + "export const actions: Action[] = [".length, arrEnd).split("\n");
  const segs = []; let cur = { name: "workspaces", text: [] };
  for (const l of lines) {
    const m = /^  \/\/ (.+)$/.exec(l);
    if (m && GROUPS.includes(m[1])) { segs.push(cur); cur = { name: m[1], text: [] }; } else cur.text.push(l);
  }
  segs.push(cur);
  const noop = () => 0;
  const out = [];
  for (const s of segs) {
    const body = s.text.join("\n").replace(/: Action\b/g, "").replace(/ as const/g, "").replace(/ as ("[^"]+"( \| )?)+/g, "").replace(/import\.meta\.env\.DEV/g, "false");
    const t = {}; Object.assign(t, { Array, Object, Math, String, Number });
    const ctx = vm.createContext(new Proxy(t, { has: () => true, get: (o, k) => (k === Symbol.unscopables ? undefined : k in o ? o[k] : noop) }));
    const arr = vm.runInContext(`${prelude}\n[${body}\n]`, ctx);
    for (const a of arr) out.push({ id: a.id, title: a.title, keys: a.defaultKeys, when: a.when || "any", group: LABEL[s.name] });
  }
  if (out.length < 60) throw new Error(`only ${out.length} actions found; actions.ts changed shape`);
  return out;
}

/** The CLI help text compiled into mb.exe. */
function loadUsage() {
  const src = read("src-tauri/src/bin/mb.rs");
  const a = src.indexOf('const USAGE: &str = "') + 'const USAGE: &str = "'.length;
  const b = src.indexOf('";\n', a);
  const text = src.slice(a, b).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  const sections = []; let cur = null;
  for (const l of text.split("\n")) {
    if (/^[a-z][^ ].*:$/.test(l) && !l.startsWith(" ") && !/^mb /.test(l)) { cur = { title: l.slice(0, -1), lines: [] }; sections.push(cur); }
    else if (cur) cur.lines.push(l);
  }
  const head = text.split("\n")[0];
  const commands = new Set();
  for (const l of text.split("\n")) { const m = /^\s+mb ([a-z][a-z-]*)/.exec(l); if (m) commands.add(m[1]); }
  commands.add("browser");
  return { head, sections, commands, text };
}

/** Agents: names and resume commands (src/agents.ts), process names (ports.rs), hook files (mb.rs), spawn (spawncmd.ts). */
function loadAgents() {
  const info = {};
  for (const m of read("src/agents.ts").matchAll(/^\s+(\w+): \{ name: "([^"]+)", letter: "(\w)", resume: \((?:id)?\) => (.+?) \},/gm)) {
    let resume = m[4].trim();
    const t = /^\(id \? `(.+?)` : "(.+?)"\)$/.exec(resume);
    resume = t ? t[1].replace("${id}", "<session id>") + "  (or  " + t[2] + "  without an id)" : resume === "null" ? null : resume.replace(/^"|"$/g, "");
    info[m[1]] = { kind: m[1], name: m[2], resume };
  }
  const ports = read("src-tauri/src/ports.rs");
  const byName = {};
  const block = ports.slice(ports.indexOf("let by_name = match exe {"), ports.indexOf("let has = "));
  for (const m of block.matchAll(/"([\w-]+)" => Some\("(\w+)"\)/g)) (byName[m[2]] ||= []).push(m[1]);
  const launchers = {};
  const rest = ports.slice(ports.indexOf("let has = "), ports.indexOf("/// parent pid"));
  for (const m of rest.matchAll(/\("([@\w-]+)", "(\w+)"\)/g)) (launchers[m[2]] ||= []).push(m[1]);
  const mb = read("src-tauri/src/bin/mb.rs");
  const hooked = (mb.match(/const HOOK_AGENTS: \[&str; \d+\] = \[(.+?)\];/) || [])[1].split(",").map((s) => s.trim().replace(/"/g, ""));
  const files = {};
  const hf = mb.slice(mb.indexOf("fn hook_file("), mb.indexOf("/// `mb install-hooks"));
  for (const m of hf.matchAll(/"(\w+)" => (.+?),\n/g)) {
    const raw = m[2];
    files[m[1]] = m[1] === "codex" ? "~/.codex/config.toml (or $CODEX_HOME/config.toml)"
      : m[1] === "hermes" ? "%LOCALAPPDATA%/hermes/config.yaml (or $HERMES_HOME/config.yaml)"
      : "~/" + (raw.match(/r"([^"]+)"/) || raw.match(/"([^"]+)"/))[1].replace(/\\/g, "/");
  }
  const spawn = [...read("src/spawncmd.ts").matchAll(/^\s+(\w+): \(p\) =>/gm)].map((m) => m[1]);
  for (const k of Object.keys(info)) Object.assign(info[k], { exe: byName[k] || [], launchers: launchers[k] || [], hooked: hooked.includes(k), file: files[k] || null, spawn: spawn.includes(k) });
  return info;
}

async function loadConfig(actions) {
  const mod = await import(pathToFileURL(path.join(ROOT, "src/configmodel.ts")).href);
  const tpl = mod.template(actions.map((a) => ({ id: a.id, title: a.title + (a.keys.length > 1 ? ` (also ${a.keys.slice(1).join(", ")})` : ""), keys: a.keys[0] ?? "" })));
  const rows = [];
  const walk = (o, p) => {
    for (const [k, v] of Object.entries(o)) {
      const q = p ? p + "." + k : k;
      if (v && typeof v === "object" && !Array.isArray(v)) { if (q !== "usage.prices") walk(v, q); else rows.push([q, "(table of per-model prices)"]); }
      else rows.push([q, JSON.stringify(v)]);
    }
  };
  walk(mod.DEFAULTS, "");
  return { template: tpl, rows, enums: mod.ENUMS || {}, defaults: mod.DEFAULTS };
}

// ------------------------------------------------------------------------------------------------ rendering helpers

const KEYNAME = { pageup: "PageUp", pagedown: "PageDown", enter: "Enter", tab: "Tab", left: "Left", right: "Right", up: "Up", down: "Down", escape: "Esc", f5: "F5", f12: "F12" };
const keyParts = (k) => (k.endsWith("++") ? [...k.slice(0, -2).split("+"), "+"] : k.split("+")).map((p) => KEYNAME[p] || (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1)));
const kbd = (k) => keyParts(k).map((p) => `<kbd>${esc(p)}</kbd>`).join("");
const keyText = (k) => keyParts(k).join("+");

function inline(s) {
  const parts = s.split(/(`[^`]+`)/g);
  return parts.map((p) => {
    if (p.startsWith("`") && p.endsWith("`") && p.length > 1) return `<code>${esc(p.slice(1, -1))}</code>`;
    let t = esc(p);
    t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, text, href) => {
      const h = /^(https?:|#|mailto:)/.test(href) ? href : `${REPO}/blob/main/${href.replace(/^\.?\//, "")}`;
      return `<a href="${h}">${text}</a>`;
    });
    t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, "$1<em>$2</em>");
    return t;
  }).join("");
}

/** A small Markdown subset: headings, lists (one nested level), fenced code, tables, paragraphs, inline code/links/bold/italic. */
function md(text, { h1 = false } = {}) {
  const lines = text.split("\n");
  const out = []; let i = 0;
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9.]+/g, "-").replace(/^-|-$/g, "");
  while (i < lines.length) {
    const l = lines[i];
    if (/^```/.test(l)) { const buf = []; i++; while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]); i++; out.push(`<pre><code>${esc(buf.join("\n"))}</code></pre>`); continue; }
    const hm = /^(#{1,4}) (.+)$/.exec(l);
    if (hm) { const n = hm[1].length + (h1 ? 0 : 1); const lvl = Math.min(n, 4); out.push(`<h${lvl} id="${slug(hm[2].replace(/[\[\]]/g, ""))}">${inline(hm[2])}</h${lvl}>`); i++; continue; }
    if (/^\|/.test(l) && /^\|[\s:|-]+\|?$/.test(lines[i + 1] || "")) {
      const cells = (r) => r.replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const head = cells(l); i += 2; const rows = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(`<div class="tw"><table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`);
      continue;
    }
    if (/^\s*([-*]|\d+\.) /.test(l)) {
      const ordered = /^\s*\d+\./.test(l); const items = [];
      while (i < lines.length && (/^\s*([-*]|\d+\.) /.test(lines[i]) || (/^\s+\S/.test(lines[i]) && items.length))) {
        const li = lines[i];
        const m = /^(\s*)([-*]|\d+\.) (.*)$/.exec(li);
        if (m && m[1].length >= 2 && items.length) { items[items.length - 1].sub.push(m[3]); }
        else if (m) items.push({ text: m[3], sub: [] });
        else items[items.length - 1].text += " " + li.trim();
        i++;
      }
      const tag = ordered ? "ol" : "ul";
      out.push(`<${tag}>${items.map((it) => `<li>${inline(it.text)}${it.sub.length ? `<ul>${it.sub.map((s) => `<li>${inline(s)}</li>`).join("")}</ul>` : ""}</li>`).join("")}</${tag}>`);
      continue;
    }
    if (/^\s*$/.test(l)) { i++; continue; }
    const buf = [lines[i++]]; // always takes one line: a stray "|" line that is not a table used to loop for ever
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,4} |```|\|)/.test(lines[i]) && !/^\s*([-*]|\d+\.) /.test(lines[i])) buf.push(lines[i++]);
    out.push(`<p>${inline(buf.join(" "))}</p>`);
  }
  return out.join("\n");
}

const DOCS = [
  ["getting-started", "Getting started"], ["guides", "Guides"], ["free-agents", "Free ways to run agents"], ["shortcuts", "Keyboard shortcuts"], ["cli", "CLI reference"], ["agents", "Agents"],
  ["configuration", "Configuration"], ["browser", "Browser automation"], ["phone-alerts", "Phone alerts"],
  ["troubleshooting", "Troubleshooting"], ["privacy", "Privacy"],
];

const header = (R) => `<a class="skip" href="#main">Skip to content</a>
<header class="top">
  <div class="wrap bar">
    <a class="brand" href="${R}index.html#top"><img src="${R}logo-mark.svg" alt="" width="32" height="32"><span>Muxbird</span></a>
    <button class="menu-btn" type="button" aria-expanded="false" aria-controls="nav">Menu</button>
    <nav id="nav" class="main" aria-label="Main">
      <a href="${R}index.html#features">Features</a>
      <a href="${R}index.html#agents">Agents</a>
      <span class="has-sub"><a href="${R}docs/index.html">Docs</a><span class="sub"><a href="${R}docs/guides.html">Guides</a><a href="${R}docs/free-agents.html">Free ways to run agents</a></span></span>
      <a href="${R}index.html#compare">Compare</a>
      <a href="${R}index.html#install">Install</a>
      <a href="${R}index.html#faq">FAQ</a>
      <a href="${REPO}">GitHub</a>
      <a class="btn primary small" href="${REPO}/releases/latest/download/Muxbird-setup.exe">Download</a>
    </nav>
  </div>
</header>`;

const footer = (R) => `<footer>
  <div class="wrap">
    <p class="short">${esc(SHORT)} &middot; <a href="${REPO}/issues/new/choose">Report a problem</a></p>
    <div class="foot-row">
      <span>Muxbird &middot; MIT &middot; &copy; 2026 The Muxbird Authors &middot; no cookies, no trackers</span>
      <span class="links">
        <a href="${REPO}">GitHub</a>
        <a href="${R}docs/index.html">Docs</a>
        <a href="${R}changelog.html">Changelog</a>
        <a href="${R}docs/privacy.html">Privacy</a>
        <a href="${REPO}/blob/main/SECURITY.md">Security</a>
        <a href="${SPONSOR}">Donate</a>
      </span>
    </div>
    <p class="small">Inspired by <a href="https://github.com/manaflow-ai/cmux">cmux</a>, a macOS app; Muxbird brings its layout and workflow to Windows. Not affiliated with cmux or wmux. The code is original. Product names belong to their owners.</p>
  </div>
</footer>`;

/** Share preview, icons and theme colour: the same block on every page. */
const meta = (file, title, desc, R) => `<meta name="theme-color" content="#0b0b0c">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Muxbird">
  <meta property="og:title" content="${esc(title)}">
  <meta property="og:description" content="${esc(desc)}">
  <meta property="og:url" content="${SITE}${file === "index.html" ? "" : file}">
  <meta property="og:image" content="${SITE}og.png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Muxbird: every agent in one window">
  <meta name="twitter:card" content="summary_large_image">
  <link rel="icon" href="${R}logo-mark.svg" type="image/svg+xml">
  <link rel="icon" href="${R}favicon-32.png" type="image/png" sizes="32x32">
  <link rel="apple-touch-icon" href="${R}apple-touch-icon.png">`;

function page({ file, title, desc, R, body, active }) {
  const nav = `<nav class="docs-nav" aria-label="Documentation"><h2>Docs</h2>${DOCS.map(([s, t]) => `<a href="${R}docs/${s}.html"${active === s ? ' aria-current="page"' : ""}>${esc(t)}</a>`).join("")}<a href="${R}changelog.html"${active === "changelog" ? ' aria-current="page"' : ""}>Changelog</a></nav>`;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; font-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'">
  <title>${esc(title)} · Muxbird</title>
  <meta name="description" content="${esc(desc)}">
  ${meta(file, `${title} · Muxbird`, desc, R)}
  <link rel="preload" href="${R}fonts/dm-serif-display-latin-400-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="${R}fonts/inter-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="${R}style.css">
  <script src="${R}site.js" defer></script>
</head>
<body>
${header(R)}
<main id="main">
${active === "404" ? `  <div class="wrap">
    <article class="prose lost">
${body}
    </article>
  </div>` : `  <div class="wrap docs-wrap">
    ${nav}
    <article class="prose">
${body}
    </article>
  </div>`}
</main>
${footer(R)}
</body>
</html>
`;
  return { file, html };
}

// ------------------------------------------------------------------------------------------------ pages

function pageGettingStarted(a) {
  const k = (id) => { const x = a.find((y) => y.id === id); if (!x) throw new Error("unknown action " + id); return kbd(x.keys[0]); };
  return `<h1>Getting started</h1>
<p class="lede">From download to your first agent in about five minutes.</p>
<h2 id="install">1. Install</h2>
<p>Windows 10 (22H2) or 11, x64. Pick one:</p>
<ul>
<li><strong>Installer:</strong> <code>Muxbird-setup.exe</code> from the <a href="${REPO}/releases/latest">latest release</a>. It installs for your user only, so no administrator rights are needed.</li>
<li><strong>Portable ZIP:</strong> <code>Muxbird-portable.zip</code>, unzipped anywhere. Everything is kept in a <code>data</code> folder next to <code>muxbird.exe</code>; delete <code>portable.txt</code> to switch to the normal locations.</li>
<li><strong>Scoop:</strong> <code>scoop bucket add muxbird ${REPO}</code> then <code>scoop install muxbird</code>.</li>
<li><strong>winget:</strong> <code>winget install Muxbird.Muxbird</code>, once the package has been accepted into the winget repository.</li>
</ul>
<p>Windows may say &ldquo;Windows protected your PC&rdquo; the first time, because the installer isn't signed with a paid certificate yet. See <a href="troubleshooting.html#smartscreen">Troubleshooting</a>. Each release lists <code>SHA256SUMS.txt</code> so you can check the file.</p>
<h2 id="first-workspace">2. Open your first workspace</h2>
<p>A short welcome appears the first time (it is always available again from the command palette: <em>Show welcome</em>). Then:</p>
<ul>
<li>${k("openFolder")} opens a folder as a new workspace; ${k("newWorkspace")} makes an empty one.</li>
<li>${k("splitRight")} and ${k("splitDown")} split the pane; ${k("newSurface")} adds a tab.</li>
<li>${k("workspaceSwitcher")} jumps between workspaces by name; <kbd>Ctrl</kbd><kbd>1</kbd> to <kbd>Ctrl</kbd><kbd>8</kbd> go to workspace 1&ndash;8.</li>
</ul>
<h2 id="run-an-agent">3. Run an agent</h2>
<p>Type the command you always use: <code>claude</code>, <code>codex</code>, <code>gemini</code>, <code>aider</code> and so on. Muxbird recognises the agent from its process and shows a status dot next to the workspace: blue while it works, amber when it needs you, green when it is done. <a href="agents.html">The Agents page</a> lists which agents are recognised and what else Muxbird can do for each one.</p>
<h2 id="hooks">4. Turn on &ldquo;needs you&rdquo; notifications</h2>
<p>Recognising a process tells Muxbird that an agent is running. To know the moment it is <em>waiting for you</em>, Muxbird uses the agent's own hook. Setting one up edits that agent's settings file, so it only happens when you ask:</p>
<pre><code>mb install-hooks claude      # or: gemini, codex, aider, agy, hermes, --all
mb hooks-status              # what is installed and hooked up</code></pre>
<p>A backup of the file is made first, and <code>mb uninstall-hooks</code> removes only what was added. Without a hook Muxbird still works; it falls back to the terminal title and output.</p>
<h2 id="jump">5. Jump to whoever needs you</h2>
<ul>
<li>${k("jumpToUnread")} goes straight to an agent that needs you, or the latest unread notification.</li>
<li>${k("agentNavigator")} lists every agent in every workspace, waiting ones first.</li>
<li>${k("toggleNotifications")} shows the notification panel.</li>
</ul>
<h2 id="settings">6. Make it yours</h2>
<p>${k("openSettings")} opens the settings screen. Every key is also in <code>muxbird.json</code> (JSON with comments, reloaded when you save), described on the <a href="configuration.html">Configuration page</a>. ${k("commandPalette")} opens the command palette, which lists every action and its shortcut.</p>
<p>Use <code>mb</code> from any terminal to script the app: see the <a href="cli.html">CLI reference</a>. The installer can add <code>mb</code> to your PATH; inside a Muxbird pane it always works.</p>
<h2 id="data">Where things are kept</h2>
<ul>
<li>Settings and session: <code>%APPDATA%\\Muxbird\\</code> (<code>muxbird.json</code>, <code>session.json</code>)</li>
<li>Browser profile and logs: <code>%LOCALAPPDATA%\\Muxbird-data\\</code></li>
<li>Portable copy: the <code>data</code> folder next to <code>muxbird.exe</code></li>
</ul>
<h2 id="updates">Updates</h2>
<p><em>Check for updates</em> in the command palette or the About box asks GitHub for the newest signed version and installs it only when you click. A check at startup exists but is off by default (Settings &rarr; General). A portable copy only tells you when a new ZIP exists.</p>`;
}

function pageShortcuts(a) {
  const groups = [...new Set(a.map((x) => x.group))];
  let rows = "";
  for (const g of groups) {
    rows += `<tr><th colspan="4" class="grp">${esc(g)}</th></tr>`;
    for (const x of a.filter((y) => y.group === g)) {
      const keys = x.keys.length ? x.keys.map((k) => `<span class="kk">${kbd(k)}</span>`).join(" or ") : "<em>palette only</em>";
      rows += `<tr><td>${esc(x.title)}</td><td>${keys}</td><td>${x.when === "any" ? "anywhere" : x.when === "browser" ? "in a browser tab" : "in a terminal"}</td><td><code>${esc(x.id)}</code></td></tr>`;
    }
  }
  return `<h1>Keyboard shortcuts</h1>
<p class="lede">Generated from Muxbird's action registry, so it always matches the app. Everything here is also in the command palette (${kbd(a.find((x) => x.id === "commandPalette").keys[0])}).</p>
<p>Plain <kbd>Ctrl</kbd>+letter always goes to your shell, so Muxbird's own shortcuts use Shift or Alt as well. In a browser tab, shortcuts marked &ldquo;in a browser tab&rdquo; apply; in a terminal, the ones marked &ldquo;in a terminal&rdquo; do (the same key can do different things in each).</p>
<h2 id="rebind">Changing a shortcut</h2>
<p>In <code>muxbird.json</code>, under <code>shortcuts.bindings</code>, use the action id from the last column. A key looks like <code>"ctrl+shift+t"</code> or <code>"alt+1"</code>; <code>["ctrl+b", "c"]</code> is a chord (press <kbd>Ctrl</kbd><kbd>B</kbd>, then <kbd>C</kbd>); <code>null</code> removes the shortcut.</p>
<pre><code>"shortcuts": { "bindings": { "splitRight": "ctrl+alt+d", "newWorkspace": ["ctrl+b", "c"] } }</code></pre>
<h2 id="all">All shortcuts</h2>
<input class="filter" type="search" placeholder="Filter shortcuts (for example: split, browser, F5)" aria-label="Filter shortcuts" data-filter="#keytable">
<div class="tw"><table id="keytable"><thead><tr><th>Action</th><th>Keys</th><th>Where</th><th>Id</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function pageCli(u) {
  const SEC = { workspaces: "Workspaces", "panes and tabs": "Panes and tabs", input: "Sending input", notifications: "Notifications", sidebar: "Sidebar status, progress and log", session: "Session", other: "Other", agents: "Agent hooks" };
  let body = "";
  for (const s of u.sections) {
    if (s.title.startsWith("browser")) { body += `<h2 id="browser">Browser</h2><p><code>mb browser</code> drives the built-in browser; see <a href="browser.html">Browser automation</a>.</p>`; continue; }
    const lines = s.lines.filter((l, i, arr) => !(l === "" && i === arr.length - 1));
    const tail = lines.findIndex((l) => /^IDs can be/.test(l));
    const cmds = tail < 0 ? lines : lines.slice(0, tail);
    const id = (SEC[s.title] || s.title).toLowerCase().replace(/[^a-z]+/g, "-");
    body += `<h2 id="${id}">${esc(SEC[s.title] || s.title)}</h2><pre><code>${esc(cmds.join("\n").replace(/\s+$/, ""))}</code></pre>`;
  }
  const last = u.sections[u.sections.length - 1].lines;
  const notes = last.slice(last.findIndex((l) => /^IDs can be/.test(l))).join("\n").trim();
  return `<h1>CLI reference</h1>
<p class="lede"><code>mb</code> controls the running app over the named pipe <code>\\\\.\\pipe\\muxbird</code>. Only the Windows user that runs Muxbird can connect. Inside a Muxbird pane it targets that pane by default.</p>
<p>Generated from the help text compiled into <code>mb.exe</code> (<code>mb --help</code> prints the same). It also understands cmux's command names, flags and refs (such as <code>new-split</code>, <code>focus-panel --panel</code>, <code>workspace:2</code>), so scripts written for cmux work; panes get <code>CMUX_WORKSPACE_ID</code> and <code>CMUX_SURFACE_ID</code>.</p>
<input class="filter" type="search" placeholder="Filter commands is easier with Ctrl+F: this page is one list" aria-label="Hint" hidden>
${body}
<h2 id="notes">Notes</h2>
<pre><code>${esc(notes)}</code></pre>
<h2 id="examples">Examples</h2>
<pre><code>mb new --cwd C:\\work\\api --name api
mb split right --command "claude"
mb send "npm test" --enter
mb set-status build "passing" --color #6fd36f
mb notify "Build finished" --title web
mb spawn 3 claude "fix the flaky test"</code></pre>`;
}

function pageAgents(ag, u) {
  const order = ["claude", "codex", "gemini", "aider", "qwen", "copilot", "cursor", "opencode", "amp", "goose", "agy", "hermes"];
  let rows = "";
  for (const k of order) {
    const x = ag[k]; if (!x) throw new Error("agent missing: " + k);
    const det = x.exe.map((e) => `<code>${esc(e)}</code>`).join(", ") + (x.launchers.length ? " (also when node or bun runs its package)" : k === "aider" || k === "hermes" ? " (also when python runs it)" : "");
    rows += `<tr><th scope="row">${esc(x.name)}</th><td>${det}</td><td>${x.hooked ? `Yes: <code>${esc(x.file)}</code>` : "No (process detection only)"}</td><td>${x.resume ? `<code>${esc(x.resume)}</code>` : "None"}</td><td>${x.spawn ? "Yes" : "No"}</td></tr>`;
  }
  return `<h1>Agents</h1>
<p class="lede">What Muxbird knows about each coding agent. This page is generated from the code, so a new agent shows up here when it is added to the app.</p>
<h2 id="states">States and where they come from</h2>
<p>Every agent in a pane has a state: <strong>working</strong>, <strong>waiting for you</strong>, <strong>done</strong> or <strong>idle</strong>. Muxbird takes it from the most trustworthy source available, in this order:</p>
<ol>
<li><strong>The agent's hook:</strong> the agent runs <code>mb agent-hook</code> on events such as &ldquo;needs permission&rdquo; and &ldquo;finished&rdquo;. Most precise; set up with <code>mb install-hooks</code> after you allow it.</li>
<li><strong>A terminal notification:</strong> OSC 9, 99 or 777 sequences (or <code>mb notify</code>).</li>
<li><strong>The terminal title:</strong> spinner characters and titles that agents set.</li>
<li><strong>Output activity:</strong> whether the pane is printing.</li>
<li><strong>The process itself:</strong> the agent is running, state unknown (shown as idle).</li>
</ol>
<h2 id="table">Per agent</h2>
<div class="tw"><table><thead><tr><th>Agent</th><th>Detected from process</th><th>Hook (changes this file, after you allow it)</th><th>Resume command typed after a restart</th><th><code>mb spawn</code></th></tr></thead><tbody>${rows}</tbody></table></div>
<p>&ldquo;Resume command&rdquo; is what Muxbird types into the pane after a restart if that agent was running. It is typed for you to see and confirm; Muxbird never answers an agent's own prompts. <code>mb spawn</code> gives each agent its own git worktree and a first prompt; it needs an agent that takes a prompt on its command line.</p>
<h2 id="hooks">Installing and removing hooks</h2>
<pre><code>mb install-hooks claude|gemini|codex|aider|agy|hermes|--all
mb uninstall-hooks AGENT|--all
mb hooks-status [--json]</code></pre>
<p>Both commands make a backup of the agent's file first and change only the entries Muxbird added. Antigravity CLI has no documented &ldquo;waiting for approval&rdquo; event, so its hooks report working and finished only. Hermes asks you once to approve each hook, and if your <code>config.yaml</code> already has a <code>hooks:</code> section Muxbird leaves it alone. The Antigravity and Hermes hooks follow their documentation but have not yet been tried with a signed-in agent. The <code>mb.exe</code> path is stored in the hook, so if you move Muxbird a notice offers to point the hooks at the new location (it edits the file only when you click).</p>
<h2 id="usage">Usage and cost</h2>
<p>For Claude Code and Codex, Muxbird reads the session files those programs already keep (read only) to add up tokens, and multiplies by an editable price table in <code>muxbird.json</code> (<code>usage.prices</code>) for an <em>estimate</em>. Other agents show no numbers. See <code>mb usage</code>.</p>`;
}

function pageConfig(c) {
  return `<h1>Configuration</h1>
<p class="lede">Settings live in <code>muxbird.json</code>: JSON with <code>//</code> comments and trailing commas allowed. <kbd>Ctrl</kbd><kbd>Shift</kbd><kbd>,</kbd> opens the settings screen; <code>mb config-path</code> prints where the file is.</p>
<p>Saved changes apply within about two seconds (<code>mb reload-config</code> reloads now). A mistake shows a red banner and the previous settings stay active. Delete the file to get a fresh copy with every default.</p>
<h2 id="keys">All keys and their defaults</h2>
<p>Generated from the settings model in the app.</p>
<input class="filter" type="search" placeholder="Filter settings (for example: font, phone, browser)" aria-label="Filter settings" data-filter="#cfgtable">
<div class="tw"><table id="cfgtable"><thead><tr><th>Key</th><th>Default</th></tr></thead><tbody>${c.rows.map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td><code>${esc(v.length > 120 ? v.slice(0, 117) + "…" : v)}</code></td></tr>`).join("")}</tbody></table></div>
<h2 id="file">The settings file Muxbird writes on first start</h2>
<p>Every setting at its default, with the comments that explain it, and every shortcut listed:</p>
<pre><code>${esc(c.template)}</code></pre>`;
}

function pageBrowser(u) {
  const b = u.sections.find((s) => s.title.startsWith("browser"));
  return `<h1>Browser automation</h1>
<p class="lede">Muxbird has a built-in browser (WebView2) in a pane or tab, and <code>mb browser</code> can drive it: open pages, click, type, wait, read the page's structure, take screenshots. Scripts and agents can use it to look at the app they just built.</p>
<h2 id="basics">Basics</h2>
<ul>
<li>Open one with <kbd>Ctrl</kbd><kbd>Alt</kbd><kbd>Shift</kbd><kbd>L</kbd> (a tab) or from the command line: <code>mb browser open http://localhost:5173</code>.</li>
<li>Links to <code>localhost</code> in a terminal open in a browser tab beside it (a setting turns this off).</li>
<li>It keeps its own profile in <code>%LOCALAPPDATA%\\Muxbird-data</code>, so logins and cookies survive a restart.</li>
<li>Pages in the built-in browser have <strong>no access</strong> to any Muxbird command: the app's commands are granted to the main window only.</li>
</ul>
<h2 id="targets">Targets and snapshots</h2>
<p>A <em>target</em> is a CSS selector or a snapshot ref like <code>@e12</code>. <code>mb browser snapshot --interactive</code> prints the page's structure with a ref next to every element you can interact with, so you can click without writing selectors:</p>
<pre><code>mb browser snapshot --interactive
mb browser click @e4
mb browser fill @e2 "me@example.com"
mb browser wait --text "Signed in"
mb browser screenshot --out C:\\temp\\page.png</code></pre>
<p>Add <code>--snapshot-after</code> to an action to print a fresh snapshot when it finishes. <code>--json</code> prints JSON.</p>
<h2 id="all">Every subcommand</h2>
<pre><code>${esc(b.lines.join("\n").replace(/\s+$/, ""))}</code></pre>
<h2 id="limits">Limits</h2>
<p>Back and forward history isn't restored after a restart. There is no frame or download automation. Muxbird only asks the page to do what a user could: it does not bypass the page's own security.</p>`;
}

function pagePhone(c) {
  const p = c.defaults.notifications.phone;
  return `<h1>Phone alerts</h1>
<p class="lede">Optional. When an agent is waiting for you and you are away from Muxbird, a short message can reach your phone through ntfy (ntfy.sh), a free notification service. It is off until you switch it on.</p>
<h2 id="setup">Setting it up</h2>
<ol>
<li>Install the ntfy app on your phone (Android or iPhone; no account needed).</li>
<li>In Muxbird: Settings &rarr; Notifications &rarr; Phone alerts. Turn it on. Muxbird makes a random topic name on your PC and shows a QR code.</li>
<li>Scan the code (or subscribe to the topic in the app), then press <em>Send test</em>.</li>
</ol>
<h2 id="when">When it sends</h2>
<ul>
<li>Only while you are away from Muxbird: by default after ${esc(String(p.awaySeconds ?? 60))} seconds away from the Muxbird window.</li>
<li>At most one alert per terminal every two minutes.</li>
<li>Only for an agent that starts waiting for you.</li>
</ul>
<h2 id="what">What is sent</h2>
<ul>
<li>Your topic (a random name like <code>muxbird-k3x9&hellip;</code>).</li>
<li>A title: <code>&lt;agent&gt; needs you &mdash; &lt;workspace&gt; / &lt;chat name&gt;</code>.</li>
<li>The text &ldquo;Open Muxbird to see it.&rdquo; &mdash; or, only if you turn on &ldquo;Include the agent's message text&rdquo;, the agent's notification text.</li>
</ul>
<p>Nothing else: no file contents, no folders, no account, no device id. <strong>Anyone who knows your topic can read your alerts</strong>, so keep it private; <em>New topic</em> in Settings makes another one. The topic is never written to Muxbird's logs or to bug reports.</p>
<h2 id="own-server">Your own server</h2>
<p>ntfy.sh is a public service run by a third party. You can point Muxbird at your own ntfy server instead (<code>notifications.phone.server</code>). The default settings:</p>
<div class="tw"><table><thead><tr><th>Key</th><th>Default</th></tr></thead><tbody>${Object.entries(p).map(([k, v]) => `<tr><td><code>notifications.phone.${esc(k)}</code></td><td><code>${esc(JSON.stringify(v))}</code></td></tr>`).join("")}</tbody></table></div>
<p>See the <a href="privacy.html">privacy page</a> for every request Muxbird can make.</p>`;
}

function pageTrouble() {
  return `<h1>Troubleshooting</h1>
<p class="lede">The common snags, and how to report one that isn't here.</p>
<h2 id="smartscreen">Windows says &ldquo;Windows protected your PC&rdquo;</h2>
<p>The installer isn't signed with a paid code-signing certificate yet, so SmartScreen is cautious about a new download. Choose <em>More info</em>, then <em>Run anyway</em>. To be sure the file is the one that was published, compare its checksum with <code>SHA256SUMS.txt</code> on the release page:</p>
<pre><code>Get-FileHash .\\Muxbird-setup.exe -Algorithm SHA256</code></pre>
<p>Updates inside the app are signed with a separate key and are checked before anything is installed.</p>
<h2 id="mb-not-running">mb says Muxbird isn't running</h2>
<p><code>mb</code> talks to the running app (exit code 2 means it isn't running). Start Muxbird first. Only the Windows user that started Muxbird can connect, so run <code>mb</code> as the same user, not as administrator in another session.</p>
<h2 id="no-notifications">An agent never shows as waiting</h2>
<ul>
<li>Run <code>mb hooks-status</code>: is that agent installed and hooked up? If not, <code>mb install-hooks AGENT</code> (it asks nothing else and makes a backup).</li>
<li>If a notice says the hooks call another exe, Muxbird was moved or reinstalled; the notice's button points the hooks at the current <code>mb.exe</code> (a backup is made).</li>
<li>Without a hook Muxbird still follows the process, the terminal title and the output, but it can't tell &ldquo;waiting for you&rdquo; from &ldquo;thinking&rdquo; as reliably.</li>
</ul>
<h2 id="queue-paused">A queue is paused or not sending</h2>
<p>The queue panel says why: the agent asked something, a prompt failed, you typed without sending, or Muxbird was restarted. It sends only when the agent's own hook reports it has finished, so without hooks nothing is sent.</p>
<h2 id="restore">After a restart some things are gone</h2>
<p>Muxbird restores layout, folders, scrollback, browser pages and the window position, and types the resume command for agents that have one. <strong>Running processes do not survive a restart</strong>: shells start fresh, and a dev server or build must be started again.</p>
<h2 id="reset">Reset the settings</h2>
<p>Close Muxbird and delete <code>%APPDATA%\\Muxbird\\muxbird.json</code>; a fresh one with every default is written on the next start. <code>session.json</code> in the same folder holds the saved session. A portable copy keeps these under its <code>data</code> folder.</p>
<h2 id="diagnostics">Collect the details: mb diagnostics</h2>
<p><code>mb diagnostics</code> prints the Muxbird version, Windows version, WebView2 version, the folders in use and the last 50 log lines. Your user folder and name are replaced by <code>&lt;user&gt;</code>. The command-palette action <em>Open log folder</em> opens <code>%LOCALAPPDATA%\\Muxbird-data\\logs</code>.</p>
<h2 id="report">Report a bug</h2>
<p>Please <a href="${REPO}/issues/new/choose">open an issue</a>; for questions or ideas, use <a href="${REPO}/discussions">Discussions</a>. The &ldquo;Something went wrong&rdquo; banner in the app has <em>Copy report</em> and <em>Report on GitHub</em> buttons; the report is built on your PC and sent nowhere unless you choose to post it. A security problem should go through the <a href="${REPO}/blob/main/SECURITY.md">private advisory form</a> instead. Muxbird is a one-person hobby project, so fixes may take a little time.</p>
<h2 id="limits">Known limitations</h2>
<ul>
<li>Windows 10 (22H2) support is built but has not been tried on a real Windows 10 PC; WSL has not been tried on a real distribution.</li>
<li>Windows Terminal's built-in colour schemes can't be read; only schemes in your own Windows Terminal <code>settings.json</code> can be imported.</li>
<li>Emoji outside the common blocks may be measured differently by Windows' ConPTY and the terminal.</li>
<li>Remote machines are not managed: an agent running over <code>ssh</code> is not recognised as an agent.</li>
</ul>`;
}

function pageHub() {
  const D = { "getting-started": "Install, your first workspace, turning on notifications.", guides: "Step by step: several agents, review, previews, restarts.", "free-agents": "Do you need an API key? Sign-in and cost per agent.", shortcuts: "Every shortcut, generated from the app.", cli: "Every mb command.", agents: "What Muxbird does for each coding agent.", configuration: "Every setting and its default.", browser: "Driving the built-in browser from scripts.", "phone-alerts": "Optional alerts on your phone, and exactly what is sent.", troubleshooting: "SmartScreen, diagnostics, reporting a bug.", privacy: "Every network request Muxbird can make." };
  return `<h1>Documentation</h1>
<p class="lede">Muxbird ${esc(VERSION)}. The shortcut table, CLI reference, agent list and settings are generated from the source code, so they match the app.</p>
<div class="doc-cards">${DOCS.map(([s, t]) => `<a href="${s}.html"><b>${esc(t)}</b><span>${esc(D[s])}</span></a>`).join("")}<a href="../changelog.html"><b>Changelog</b><span>What changed in each version.</span></a></div>
<h2 id="about">About: why Muxbird?</h2>
<p>${esc(WHY)}</p>`;
}

// ------------------------------------------------------------------------------------------------ the home page blocks

const KEYS_TOUR = [
  ["Workspaces", [["newWorkspace", "Opens a fresh workspace, ready for a project."], ["workspaceSwitcher", "Type a few letters of a workspace name and jump to it."], ["nextWorkspace", "Cycle to the next workspace."]]],
  ["Panes", [["splitRight", "Splits the current pane, new terminal on the right."], ["splitDown", "Splits the current pane, new terminal below."], ["zoomPane", "Fills the window with this pane; press again to bring the others back."]]],
  ["Agents", [["agentNavigator", "Lists every agent in every workspace, the ones waiting for you first."], ["jumpToUnread", "Goes straight to an agent that needs you, or the latest unread notification."], ["toggleNotifications", "Shows or hides the notification panel."]]],
  ["Browser", [["newBrowserTab", "Opens a built-in browser tab next to your terminal."], ["focusAddressBar", "In a browser tab: jumps to the address bar."], ["devtools", "In a browser tab: opens the developer tools."]]],
];
function keysBlock(a) {
  return `<div class="kt">${KEYS_TOUR.map(([g, items]) => `<div class="kt-g"><h3>${esc(g)}</h3>${items.map(([id, cap]) => {
    const x = a.find((y) => y.id === id); if (!x) throw new Error("keyboard tour: unknown action " + id);
    return `<button type="button" class="key" aria-label="${esc(keyText(x.keys[0]) + ": " + x.title)}" data-keys="${esc(keyText(x.keys[0]))}" data-cap="${esc(cap)}">${kbd(x.keys[0])}<span class="lbl">${esc(x.title)}</span></button>`;
  }).join("")}</div>`).join("")}</div>`;
}

/** Every shortcut and mb command a hand-written page shows must exist in the code. Returns a list of problems. */
function verifyHome(html, a, u) {
  const bad = [];
  const all = new Set(a.flatMap((x) => x.keys.map((k) => k.toLowerCase())));
  const outside = html.replace(/<!--@keys-->[\s\S]*?<!--@\/keys-->/, "");
  for (const m of outside.matchAll(/(?:<kbd>[^<]+<\/kbd>)+/g)) {
    const seq = [...m[0].matchAll(/<kbd>([^<]+)<\/kbd>/g)].map((x) => x[1].toLowerCase());
    if (seq.length < 2 || seq.every((s) => ["enter", "esc"].includes(s))) continue;
    if (!all.has(seq.join("+"))) bad.push("shortcut not in src/actions.ts: " + seq.join("+"));
  }
  const cmds = [...outside.matchAll(/<code>(mb [^<]+)<\/code>/g)].map((m) => m[1]).concat([...outside.matchAll(/data-type=(?:"|')(mb [^"']+)(?:"|')/g)].map((m) => m[1]))
    .concat([...outside.matchAll(/&gt;<\/span> (mb [^<]+)/g)].map((m) => m[1])); // commands typed in a mock terminal
  for (const c of cmds) {
    const w = c.split(/\s+/)[1];
    if (!u.commands.has(w)) bad.push("mb command not in the CLI help: " + c);
  }
  return bad;
}

// ------------------------------------------------------------------------------------------------ main

const actions = loadActions();
const usage = loadUsage();
const agents = loadAgents();
const config = await loadConfig(actions);

const files = [];
const add = (p) => files.push(page(p));
add({ file: "docs/index.html", title: "Documentation", desc: "Muxbird documentation: getting started, shortcuts, CLI, agents, settings.", R: "../", body: pageHub(), active: "" });
add({ file: "docs/getting-started.html", title: "Getting started", desc: "Install Muxbird, open your first workspace, run an agent and turn on notifications.", R: "../", body: pageGettingStarted(actions), active: "getting-started" });
const k = (id) => { const x = actions.find((y) => y.id === id); if (!x?.keys.length) throw new Error("guide: no shortcut for " + id); return kbd(x.keys[0]); };
const guides = pageGuides(k), free = pageFree();
add({ file: "docs/guides.html", title: "Guides", desc: "Step by step: several agents on one project, review, notifications, previews, restarts.", R: "../", body: guides, active: "guides" });
add({ file: "docs/free-agents.html", title: "Free ways to run agents", desc: "Do you need an API key? How to sign in and what it costs, per coding agent.", R: "../", body: free, active: "free-agents" });
add({ file: "docs/shortcuts.html", title: "Keyboard shortcuts", desc: "Every Muxbird keyboard shortcut, generated from the app.", R: "../", body: pageShortcuts(actions), active: "shortcuts" });
add({ file: "docs/cli.html", title: "CLI reference", desc: "Every mb command, generated from the app's own help text.", R: "../", body: pageCli(usage), active: "cli" });
add({ file: "docs/agents.html", title: "Agents", desc: "What Muxbird detects and does for each coding agent.", R: "../", body: pageAgents(agents, usage), active: "agents" });
add({ file: "docs/configuration.html", title: "Configuration", desc: "Every muxbird.json setting and its default.", R: "../", body: pageConfig(config), active: "configuration" });
add({ file: "docs/browser.html", title: "Browser automation", desc: "Drive Muxbird's built-in browser from scripts with mb browser.", R: "../", body: pageBrowser(usage), active: "browser" });
add({ file: "docs/phone-alerts.html", title: "Phone alerts", desc: "Optional ntfy alerts on your phone, and exactly what is sent.", R: "../", body: pagePhone(config), active: "phone-alerts" });
add({ file: "docs/troubleshooting.html", title: "Troubleshooting", desc: "SmartScreen, diagnostics, resetting settings, reporting a bug.", R: "../", body: pageTrouble(), active: "troubleshooting" });
add({ file: "docs/privacy.html", title: "Privacy", desc: "Every network request Muxbird can make, and where your data stays.", R: "../", body: md(read("PRIVACY.md"), { h1: true }), active: "privacy" });
add({ file: "changelog.html", title: "Changelog", desc: "What changed in each Muxbird version.", R: "", body: md(read("CHANGELOG.md"), { h1: true }).replace(/<a href="https:\/\/(?:keepachangelog\.com|semver\.org)[^"]*">([^<]*)<\/a>/g, "$1"), active: "changelog" }); // the site links only to GitHub and itself

// the shared blocks in the hand-written home page
let home = fs.readFileSync(path.join(ROOT, "site/index.html"), "utf8").replace(/\r\n/g, "\n"); // CRLF checkouts (Windows) compare equal
const fill = (src, name, content) => src.replace(new RegExp(`<!--@${name}-->[\\s\\S]*?<!--@/${name}-->`), () => `<!--@${name}-->\n${content}\n<!--@/${name}-->`);
home = fill(home, "meta", "  " + meta("index.html", HOME_TITLE, HOME_DESC, ""));
home = fill(home, "header", header(""));
home = fill(home, "footer", footer(""));
home = fill(home, "keys", keysBlock(actions));
home = home.replace(/<!--@ver-->[^<]*<!--@\/ver-->/, () => `<!--@ver-->${VERSION}<!--@/ver-->`); // the version in the hero's facts row
files.push({ file: "index.html", html: home });
if (!home.includes(WHY)) throw new Error("home page: the 'Why Muxbird?' text differs from scripts/site-guides.mjs");
if (!read("src/about.ts").includes(WHY)) throw new Error("src/about.ts: the 'Why Muxbird?' text differs from the site's");

add({ file: "404.html", title: "Page not found", desc: "This page doesn't exist.", R: new URL(SITE).pathname, active: "404",
  body: `<h1>Nothing perched here</h1>\n<p class="lede">That page doesn't exist, or it moved.</p>\n<p class="actions"><a class="btn primary" href="${new URL(SITE).pathname}index.html">Home</a> <a class="btn" href="${new URL(SITE).pathname}docs/index.html">Docs</a></p>` });
const pages = files.map((f) => f.file).filter((f) => f !== "404.html").sort();
files.push({ file: "sitemap.xml", html: `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${pages.map((f) => `  <url><loc>${SITE}${f === "index.html" ? "" : f}</loc></url>`).join("\n")}\n</urlset>\n` });
files.push({ file: "robots.txt", html: `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n` });
for (const f of ["og.png", "favicon-32.png", "apple-touch-icon.png", "logo-mark.svg"])
  if (!fs.existsSync(path.join(ROOT, "site", f))) throw new Error("site/" + f + " is missing");

const problems = [home, guides, free].flatMap((h) => verifyHome(h, actions, usage));
if (problems.length) { console.error("A page claims things the code doesn't have:\n  " + problems.join("\n  ")); process.exit(1); }
// third-party links: only each tool's own site, only on the free-agents page
for (const f of files.filter((x) => x.file.endsWith(".html")))
  for (const m of f.html.matchAll(/<a [^>]*href="(https?:[^"]+)"/g)) {
    const ours = m[1].startsWith(REPO) || m[1].startsWith(SITE) || m[1].startsWith(SPONSOR) || m[1] === "https://github.com/manaflow-ai/cmux";
    if (!ours && !(f.file === "docs/free-agents.html" && TOOL_SITES.includes(m[1]))) throw new Error(`${f.file}: unexpected external link ${m[1]}`);
  }

let stale = 0;
for (const f of files) {
  const p = path.join(ROOT, "site", f.file);
  const cur = fs.existsSync(p) ? fs.readFileSync(p, "utf8").replace(/\r\n/g, "\n") : null;
  if (cur === f.html) continue;
  if (CHECK) { console.error("out of date: site/" + f.file); stale++; continue; }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, f.html);
  console.log("wrote site/" + f.file);
}
if (CHECK) { if (stale) { console.error(`${stale} generated file(s) out of date: run node scripts/gen-site.mjs`); process.exit(1); } console.log(`site check passed: ${files.length} files up to date, page claims verified against the code (${actions.length} actions, ${usage.commands.size} mb commands)`); }
else console.log(`generated ${files.length} pages from ${actions.length} actions, ${usage.commands.size} mb commands, ${Object.keys(agents).length} agents`);
