// Content of the two hand-written docs pages (guides, free ways to run agents). gen-site.mjs renders them; every
// shortcut comes from the action registry (k) and every `mb` command is checked against the CLI help there.

/** A small animated terminal: each line appears at its time (the 17.2 scene styles). */
const mock = (label, lines) => `<div class="mock scene gmock" data-scene data-t="${lines.map((_, i) => 500 + i * 800).join(",")}" role="img" aria-label="${label}">
<button type="button" class="replay js-only" data-replay>Replay</button>
<div class="card-m" aria-hidden="true"><pre class="term small">${lines.map((l, i) => `<span class="reveal-line" data-at="${i + 1}">${l}</span>`).join("\n")}</pre></div></div>`;

const guide = (id, title, need, steps, wrong, art = "") => `<h2 id="${id}">${title}</h2>
<p class="need"><strong>You'll need:</strong> ${need}</p>
<ol>${steps.map((s) => `<li>${s}</li>`).join("")}</ol>
${art}
<div class="callout"><strong>What can go wrong</strong><ul>${wrong.map((w) => `<li>${w}</li>`).join("")}</ul></div>`;

const TOC = [
  ["parallel", "Run several agents on one project without clashes"],
  ["split", "Split one job into parts"],
  ["review", "Let one agent review another's work"],
  ["needs-you", "Know who needs you"],
  ["preview", "Preview a local site in the built-in browser"],
  ["restart", "Pick up after a restart"],
  ["chats", "Switch between chats"],
  ["queue", "Queue tasks overnight safely"],
  ["dispatch", "Split one goal across several agents (Dispatch)"],
  ["snapshots", "Save your setup and see what your agents did"],
];

export function pageGuides(k) {
  return `<h1>Guides</h1>
<p class="lede">Ten common jobs, step by step. The examples use a project folder called <code>shop</code>; use your own.</p>
<ul>${TOC.map(([id, t]) => `<li><a href="#${id}">${t}</a></li>`).join("")}</ul>

${guide("parallel", "1. Run several agents on one project without clashes",
  "a Git project with everything committed, and at least one coding agent installed.",
  [`Why: two agents editing the same folder overwrite each other. A <em>git worktree</em> is a second folder of the same project on its own branch, so each agent gets its own copy.`,
   `The short way: in a pane inside the project, run <code>mb spawn 3 claude 'fix the flaky test'</code> (also <code>codex</code>, <code>gemini</code> or <code>qwen</code>). You get three folders next to the project, each on its own branch, side by side in a new workspace, plus a <em>Review</em> tab. The same thing is in the command palette (${k("commandPalette")}) as <em>Spawn agents on git worktrees…</em>.`,
   `By hand, for any agent: make a folder per agent with <code>git worktree add ../shop-api -b api</code>.`,
   `Split the pane with ${k("splitRight")} or ${k("splitDown")}, go into one folder per pane with <code>cd</code>, and start an agent in each.`,
   `When an agent is done, commit on its branch, then merge from the main folder with <code>git merge api</code>.`,
   `Remove a folder you no longer need with <code>git worktree remove ../shop-api</code>.`],
  [`<code>mb spawn</code> stops if the project has uncommitted changes. Commit them first.`,
   `Some agents' sandboxes can't commit inside a worktree. Commit from the main folder instead: <code>git -C ../shop-api add -A</code>, then <code>git -C ../shop-api commit</code>.`,
   `A new worktree has no installed packages (<code>node_modules</code> and the like). Install them there if the agent needs to run the code.`],
  mock("Three agents, each in its own worktree and branch", [
    `<span class="a">&gt;</span> mb spawn 3 claude 'fix the flaky test'`,
    `<span class="m">shop-flaky-1  on flaky/1</span>  <span class="b">working</span>`,
    `<span class="m">shop-flaky-2  on flaky/2</span>  <span class="w">needs you</span>`,
    `<span class="m">shop-flaky-3  on flaky/3</span>  <span class="g">done</span>`]))}

${guide("split", "2. Split one job into parts",
  "a Git project, and one pane per part (for a web page: HTML, CSS and JavaScript).",
  [`Write a short plan file, for example <code>PLAN.md</code>: what the whole thing should do, who owns which files, and the names the parts share (class names, element ids, function names).`,
   `Commit the plan, so every worktree starts with it: <code>git add PLAN.md</code>, then <code>git commit -m "plan"</code>.`,
   `Make a worktree per part: <code>git worktree add ../shop-html -b html</code>, and the same for <code>css</code> and <code>js</code>.`,
   `Open a pane per part with ${k("splitRight")} and ${k("splitDown")}, and start an agent in each folder.`,
   `Tell each one: “Read PLAN.md first. You own only the HTML files (or CSS, or JS). Commit when you are done.”`,
   `When all three are done, ask one agent in the main folder to merge: “Merge the branches html, css and js, fix conflicts, and check the page against PLAN.md.”`],
  [`Two agents editing the same file leads to merge conflicts. Give every file one owner.`,
   `If the parts don't fit together, the plan was missing a shared name. Add it to <code>PLAN.md</code>, commit, and tell the agents to read it again.`],
  mock("A plan file read by three agents, then merged", [
    `<span class="m">PLAN.md</span>  who owns what, shared names`,
    `<span class="b">html</span>  reads PLAN.md, edits index.html`,
    `<span class="b">css</span>   reads PLAN.md, edits style.css`,
    `<span class="b">js</span>    reads PLAN.md, edits app.js`,
    `<span class="g">merge</span> one agent merges html + css + js`]))}

${guide("review", "3. Let one agent review another's work",
  "worktrees made by <code>mb spawn</code> (guide 1), with some work in them.",
  [`Open the Review tab: it is already there after <code>mb spawn</code>; later, run <code>mb review</code> in the project.`,
   `Pick a worktree to see what it changed. <kbd>J</kbd> and <kbd>K</kbd> move between files, <kbd>N</kbd> and <kbd>P</kbd> between changes, <kbd>R</kbd> reloads.`,
   `For a second opinion, open a pane in that worktree's folder, start another agent and ask: “Review the changes on this branch against main. List problems; don't change files.”`,
   `Happy with one? <em>Merge this one</em> shows the exact git commands before running them.`,
   `<em>Clean up the others</em> removes the other worktrees and their branches, after asking.`],
  [`A merge conflict stops the merge. Muxbird never resolves it for you: fix it in the project folder, or ask an agent to.`,
   `<em>Clean up the others</em> deletes their work for good. Merge or copy anything you want to keep first.`])}

${guide("needs-you", "4. Know who needs you",
  "agents running in a few panes or workspaces.",
  [`Watch the sidebar: a blue dot means working, amber means it needs you, green means done.`,
   `For the most precise state, let the agent report it: <code>mb install-hooks claude</code> (see the <a href="agents.html">Agents page</a> for the others). It backs up the agent's settings file first.`,
   `Press ${k("jumpToUnread")} to jump straight to an agent that needs you.`,
   `Press ${k("agentNavigator")} to list every agent, waiting ones first.`,
   `Going away from the desk? Turn on <a href="phone-alerts.html">phone alerts</a> in Settings (${k("openSettings")}).`],
  [`Without a hook, Muxbird guesses from the process, title and output, and may show “done” while the agent is still thinking.`,
   `No phone alert? It is sent only while you are away from Muxbird. Use <em>Send test</em> in Settings.`])}

${guide("preview", "5. Preview a local site in the built-in browser",
  "a project with a local web server (or any static folder).",
  [`Start the server in a pane, for example <code>npm run dev</code> or <code>python -m http.server 8000</code>.`,
   `Within a few seconds the port (such as <code>:8000</code>) appears under the workspace name in the sidebar.`,
   `Click it: the page opens in the built-in browser beside your terminal.`,
   `Or open a browser tab yourself with ${k("newBrowserTab")}; <kbd>F5</kbd> reloads and ${k("devtools")} opens the developer tools.`,
   `An agent can look at the page too: <code>mb browser snapshot --interactive</code>.`],
  [`No port in the sidebar? The server must be started from a pane in that workspace.`,
   `The click opens your normal browser instead if “open local links in the app” is off in Settings.`],
  mock("A server's port appears in the sidebar and opens in the built-in browser", [
    `<span class="a">&gt;</span> npm run dev`,
    `<span class="m">listening on http://localhost:5173</span>`,
    `<span class="m">sidebar:</span> shop  <span class="b">:5173</span>`,
    `<span class="g">click</span> → page opens beside the terminal`]))}

${guide("restart", "6. Pick up after a restart",
  "nothing special: Muxbird saves the session by itself.",
  [`Close Muxbird and open it again. Workspaces, splits and tabs, folders, scrollback, browser pages and the window position come back.`,
   `For an agent with a resume command, Muxbird types it into the pane (for example <code>claude --resume</code>). The <a href="agents.html">Agents page</a> lists them.`,
   `Closed something you wanted? ${k("reopenClosedTab")} reopens a tab; ${k("reopenPreviousSession")} adds the previous session's workspaces.`],
  [`Running programs do <strong>not</strong> survive: dev servers, builds and watchers must be started again.`,
   `Browser back/forward history is not restored.`,
   `Some agents can't resume an exact conversation; you get the latest one in that folder, or nothing.`])}

${guide("chats", "7. Switch between chats",
  "a workspace where you have used Claude Code or Codex before.",
  [`Click the arrow beside a workspace to list its open chats. Click one to go to it; ${k("nextChat")} and ${k("previousChat")} step through them.`,
   `Open <em>Recent</em> for the folder's chats, as Claude Code's agents view (<code>claude agents</code>) lists them. Click one to open it in a new tab (<code>claude attach</code>): you can keep an Opus chat and a Sonnet chat open side by side instead of quitting one to resume the other.`,
   `<em>+ New chat</em> starts a new one (only the agents installed on your PC are listed).`,
   `Click the arrow again to close it (right-click a recent chat to hide it); ${k("commandPalette")} then “Go to chat” finds any chat by name.`],
  [`Claude chats come from its agents view; a chat belongs to the folder it was started in. Codex's past chats are listed only on a PC without that view.`,
   `Opening types <code>claude attach</code> into a new tab; if the agent asks something, you answer it.`])}

${guide("queue", "8. Queue tasks overnight safely",
  "Claude Code (or Gemini CLI, Antigravity, Hermes) with Muxbird's hooks turned on (Settings → Agents).",
  [`Start the agent and let it finish its greeting. Press ${k("chatQueue")} and add one prompt per task, small and independent. <code>mb queue add "text"</code> does the same.`,
   `For later, set <em>Start at</em> in the queue panel, or run <code>mb queue start --at 23:30</code>.`,
   `Decide beforehand what the agent may do without asking, using the agent's own permission settings. Any question pauses the queue until you answer it.`,
   `Leave Muxbird running (the tray is fine) and stop the PC from sleeping: Muxbird does not wake it. A queue whose time passed during sleep starts on wake and says it was late.`,
   `Commit your work first, so you can look at the changes in the morning and undo them.`],
  [`A question, a permission prompt or an error stops the queue where it is. Muxbird never answers for you.`,
   `If you type into the terminal without sending, the queue waits, so your text is never mixed with a prompt.`,
   `After a restart queues come back paused: press Resume.`,
   `Codex and Aider can't be queued: they give no signal that tells “finished” apart from “asking you”.`])}

${guide("dispatch", "9. Split one goal across several agents (Dispatch)",
  "at least one coding agent installed. For each agent to get its own copy of your work, the folder should be a project you have saved with Git (Muxbird can set that up for you).",
  [`Press ${k("dispatch")} (or use <em>Dispatch…</em> in the command palette or the “+” menu). A small box opens: describe what you want, and pick the agents below it (for example <em>Claude · sonnet</em> and <em>Codex</em>). The <em>+</em> adds another agent (up to 8); the model list for each agent comes from the agent itself.`,
   `Press <em>Start</em>. A cheap helper (Claude Haiku, then Sonnet; or just your own parts if it is offline) splits the goal into one part per agent and writes a short shared plan, so every agent uses the same file names. If you write the parts yourself (<code>Study for the exam: maths, science</code>, or one per line) Muxbird keeps them.`,
   `A preview shows <em>part → agent</em> for each agent. <em>Edit</em> renames parts or swaps agents; <em>Go</em> starts. If the folder is a saved Git project each agent works on its own copy and you combine them at the end; otherwise all agents work in the folder. If the folder is not its own project yet, the preview offers <em>Make this folder a project</em> (it shows what it runs). <em>Customize</em> opens the detailed view (parts, models, code or no code, layout, head chef).`,
   `A small <em>Dispatch window</em> floats over your work with one line per part: state, time, click to jump to its pane. If an agent asks you something first (for example “Do you trust this folder?” in a new copy), its line says <em>needs you</em>: answer it in its pane, Muxbird never answers for you. An agent that is not sent its task automatically shows <em>▶ Send task</em> (in the window and in its pane). When parts are done, tick them and press <em>Combine selected</em>; Muxbird stops at the first clash, says which parts changed the same file, and offers <em>Open the file</em> and <em>Undo this combine</em>. <em>Open result</em> shows the page in the built-in browser (the window folds into its pill so the page is visible). Minimise the window to a <code>⇶ 2/3</code> pill; reopen it from the workspace’s pill in the sidebar or <em>Dispatch window</em> in the palette. <em>Review changes</em> (palette) reopens the review tab.`,
   `From a shell: <code>mb dispatch "Study" --part "Maths=claude:opus" --part "Science=codex" --no-code</code>, then <code>mb dispatch status</code>.`],
  [`<strong>Usage.</strong> Starting N agents at once means N× the usage of one chat, each on its own plan or quota. Muxbird says so before you press Start.`,
   `Muxbird never answers for an agent. If one asks a question (for example to trust a new folder) that part waits for you; nothing is pasted until Claude's hook says it is ready or you click Send task. An agent that merely went quiet shows "probably done" (use Mark done); only its own stop signal counts as done.`,
   `If an agent stops without writing its file or committing, the window says “finished without a result” instead of hiding it.`,
   `The agents are independent: they cannot see each other's work, so give each a part that does not depend on another's output.`])}

${guide("snapshots", "10. Save your setup and see what your agents did",
  "nothing special.",
  [`Save everything you have open (workspaces, layouts, tabs, folders, browser pages, the agents to resume) under a name: command palette → <em>Save snapshot…</em>, or <code>mb snapshot save NAME</code>. They are listed in Settings → Snapshots.`,
   `<em>Open</em> adds a snapshot's workspaces next to yours; <em>Replace current…</em> asks first, then opens it and closes what was open. You can also rename, export and delete snapshots.`,
   `A snapshot made on this PC resumes its agents like a normal restart. A snapshot from another PC only <em>types</em> each resume command; you press Enter.`,
   `Press ${k("activityLog")} for the activity timeline: when each agent started, worked, waited for you (with the first line of its question, if a notification carried one), finished or closed, plus dispatch and queue events. Pick a day, filter by workspace or agent, click an event to jump to its tab.`],
  [`The activity log holds only what Muxbird itself saw (states and notifications), never what is on an agent's screen. It stays on this PC and is deleted after 30 days (a setting).`,
   `A snapshot does not keep running programs, only how to start them again.`])}`;
}

const AGENTS_TABLE = [
  ["Claude Code", "https://claude.com/product/claude-code", "Run <code>claude</code> and log in with your Claude account. No API key needed.", "Needs a paid Claude plan (Pro or higher); the free plan does not include it.", "An API key from Anthropic's Console also works, billed by use."],
  ["Codex", "https://github.com/openai/codex", "Run <code>codex</code> and choose <em>Sign in with ChatGPT</em>.", "Part of paid ChatGPT plans (Plus, Pro, Business and others).", "An API key is possible instead, with extra setup."],
  ["Antigravity CLI (<code>agy</code>)", "https://antigravity.google", "Run <code>agy</code> and sign in with your Google account.", "Free plan with a weekly quota; paid Google AI plans raise it.", "Replaced Gemini CLI for free personal accounts."],
  ["OpenCode", "https://opencode.ai", "Run <code>opencode</code>, then <code>/connect</code> and sign in to an OpenCode account; <code>/models</code> picks a model.", "Some built-in models are free; others are paid.", "Which models are free changes over time."],
  ["Aider", "https://aider.chat", "Give it a key from a model provider.", "The provider bills you by use.", "It can also be pointed at a model running on your own PC."],
  ["Hermes Agent", "https://hermes-agent.nousresearch.com", "Run its setup and pick: the free starter model, an account sign-in, or a provider API key.", "A free starter model needs no account or key; other models are billed by their provider or subscription.", "For serious work you will likely want a sign-in or a key."],
  ["Gemini CLI", "https://geminicli.com", "For organisation licences and paid API keys.", "No longer free for personal accounts.", "Google moved free and Google One users to Antigravity CLI in June 2026."],
];

export function pageFree() {
  return `<h1>Free ways to run agents</h1>
<div class="callout"><strong>As of December 2026.</strong> Plans change often; check each tool's own site.</div>
<p class="lede">Do you need an API key? Not for the tools you sign in to with a subscription or an account.</p>
<p>Muxbird includes no AI model and no keys. It runs the tools you install, with your own accounts.</p>
<div class="tw"><table><thead><tr><th>Agent</th><th>How to sign in</th><th>Cost</th><th>Notes</th></tr></thead><tbody>${AGENTS_TABLE.map(([name, url, sign, cost, notes]) => `<tr><th scope="row"><a href="${url}">${name}</a></th><td>${sign}</td><td>${cost}</td><td>${notes}</td></tr>`).join("")}</tbody></table></div>
<h2 id="start">Starting with no money</h2>
<p>Try <code>agy</code> with a Google account, OpenCode with one of its free models, or Hermes with its free starter model. Free quotas are small and can change; read each tool's terms before you give it private code.</p>`;
}

/** The only third-party links the site may have: each tool's own site, on the free-agents page. */
export const TOOL_SITES = AGENTS_TABLE.map((r) => r[1]);

export const WHY = "Mux comes from multiplexing: bringing many sessions into one place. Bird stands for freedom and effortless navigation. Since the app is also free and open source, I thought the name Muxbird perfectly represented what I wanted to build.";
