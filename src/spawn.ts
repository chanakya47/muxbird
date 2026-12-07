// mb spawn: N coding agents in N git worktrees of the current repo, side by side in a new workspace, plus a Review
// tab (diff + merge). Also the palette's small form and "Review spawned work" (finds the groups again via git).
import { invoke } from "@tauri-apps/api/core";
import { allPanes, allSurfaces, type Pane } from "./panes";
import { cfg } from "./configmodel";
import { createWorkspace, equalizeWorkspace, focusSurface, newTab, splitAt, whenReady, workspaces, activeWorkspace, currentSurface } from "./workspaces";
import { SPAWN_AGENTS, spawnCommand, tilePlan } from "./spawncmd";
import { ensureMainFocus, setOverlay } from "./browser";
import { refocusCurrent } from "./workspaces";

type Worktree = { path: string; branch: string };
type Plan = { root: string; base: string; worktrees: Worktree[] };
type Groups = { root: string; current: string; groups: { prefix: string; worktrees: Worktree[] }[] };

export type SpawnReq = { cwd: string; n: number; agent: string; prompt: string; base?: string | null; name?: string | null };

/** Spawned panes run PowerShell (the prompt is quoted for it): the default shell if that's a PowerShell, else powershell. */
function spawnShell(): string | null {
  const sh = cfg().terminal.shell;
  return sh === null || /^(pwsh|powershell)$/i.test(sh) || /\\(pwsh|powershell)\.exe$/i.test(sh) ? sh : "powershell";
}

export async function spawnAgents(r: SpawnReq) {
  const n = Math.floor(r.n);
  if (!(n >= 1 && n <= 8)) throw new Error("N must be 1 to 8");
  if (!SPAWN_AGENTS[r.agent]) throw new Error(`spawn supports ${Object.keys(SPAWN_AGENTS).join(", ")} (they take a first prompt)`);
  if (!r.prompt.trim()) throw new Error("the prompt is empty");
  if (!(await invoke<boolean>("git_available"))) throw new Error("git isn't installed (or not on PATH)");
  const prefix = (r.name ?? "").trim() || `spawn-${new Date().toISOString().slice(5, 16).replace(/[-T:]/g, "")}`;
  const plan = await invoke<Plan>("spawn_prepare", { cwd: r.cwd, n, prefix, base: r.base ?? null });
  const ws = await createWorkspace({ cwd: plan.worktrees[0].path, name: `${prefix} · ${r.agent} ×${n}`, shell: spawnShell() });
  const panes: Pane[] = [allPanes(ws.root)[0]];
  for (const [i, [from, dir]] of tilePlan(n).entries()) {
    const { pane } = await splitAt(ws, panes[from].id, dir, false, "terminal", "", plan.worktrees[i + 1].path);
    panes.push(pane);
  }
  equalizeWorkspace(ws);
  const cmd = spawnCommand(r.agent, r.prompt)!;
  await Promise.all(panes.map(async (p) => {
    const s = p.surfaces[0];
    await whenReady(s, 10_000);
    await invoke("pty_write", { id: s.id, data: cmd + "\r" });
  }));
  await newTab(ws, panes[0], { kind: "diff", diff: { root: plan.root, base: plan.base, prefix, worktrees: plan.worktrees }, background: true });
  return { workspaceId: ws.id, root: plan.root, base: plan.base, worktrees: plan.worktrees };
}

/** Opens a Review tab for the newest spawn group of the repo `cwd` is in (or the one called `name`). */
export async function openReview(cwd: string, name?: string | null) {
  const g = await invoke<Groups>("spawn_groups", { cwd });
  const group = name ? g.groups.find((x) => x.prefix === name) : g.groups[g.groups.length - 1];
  if (!group) throw new Error(name ? `no spawned worktrees called ${name} in ${g.root}` : `no spawned worktrees in ${g.root}`);
  // reuse an open Review tab of this group
  for (const ws of workspaces) {
    for (const s of allSurfaces(ws.root)) {
      if (s.kind === "diff" && s.prefix === group.prefix && s.root.toLowerCase() === g.root.toLowerCase()) {
        focusSurface(s.id);
        return s.id;
      }
    }
  }
  const ws = activeWorkspace();
  const pane = ws && allPanes(ws.root).find((p) => p.id === ws.activePaneId);
  if (!ws || !pane) throw new Error("no workspace");
  const s = await newTab(ws, pane, { kind: "diff", diff: { root: g.root, base: g.current || "main", prefix: group.prefix, worktrees: group.worktrees } });
  focusSurface(s.id); // after it loaded: j/k/n/p work right away
  return s.id;
}

// --- the palette's small form -----------------------------------------------------------------------------
const form = document.createElement("div");
form.className = "spawn-form";
form.hidden = true;
document.body.appendChild(form);

function closeForm() {
  form.hidden = true;
  setOverlay("spawn", false);
  refocusCurrent();
}

export async function openSpawnForm() {
  const cur = (() => { const ws = activeWorkspace(); return ws ? currentSurface(ws) : undefined; })();
  const cwd = cur?.kind === "terminal" ? cur.cwd : "";
  if (!(await invoke<boolean>("git_available").catch(() => false))) return alert("Spawning agents needs git, which isn't installed (or not on PATH).");
  form.innerHTML = `<div class="set-head"><b>Spawn agents on git worktrees</b><button class="set-close" title="Close (Esc)">×</button></div>
    <div class="spawn-body">
      <label>Repository folder <input class="sp-cwd"></label>
      <label>How many <input class="sp-n" type="number" min="1" max="8" value="2"></label>
      <label>Agent <select class="sp-agent">${Object.keys(SPAWN_AGENTS).map((a) => `<option>${a}</option>`).join("")}</select></label>
      <label>Prompt <textarea class="sp-prompt" rows="4" placeholder="What each agent should do"></textarea></label>
      <label>Base branch <input class="sp-base" placeholder="the current branch"></label>
      <label>Name <input class="sp-name" placeholder="spawn-…  (branches name/1…N)"></label>
      <p class="set-dim">Each agent gets its own worktree next to the repo (../repo-name-1…N) on a new branch, so they can't
        get in each other's way. The repo must have no uncommitted changes. Agents such as Claude Code ask to trust each new
        folder the first time: answer in each pane. Review and merge in the “Review” tab.</p>
      <div><button class="set-btn sp-go">Spawn</button> <span class="set-note sp-note"></span></div>
    </div>`;
  const $ = <T extends HTMLElement>(c: string) => form.querySelector<T>(c)!;
  $<HTMLInputElement>(".sp-cwd").value = cwd;
  $(".set-close").addEventListener("click", closeForm);
  form.onkeydown = (e) => { if (e.key === "Escape") { e.preventDefault(); closeForm(); } };
  $(".sp-go").addEventListener("click", async (ev) => {
    const go = ev.currentTarget as HTMLButtonElement;
    if (go.disabled) return;
    go.disabled = true; // a double click must not make the worktrees twice
    const note = $(".sp-note");
    note.className = "set-note sp-note";
    note.textContent = "creating worktrees…";
    try {
      await spawnAgents({
        cwd: $<HTMLInputElement>(".sp-cwd").value.trim(), n: Number($<HTMLInputElement>(".sp-n").value),
        agent: $<HTMLSelectElement>(".sp-agent").value, prompt: $<HTMLTextAreaElement>(".sp-prompt").value,
        base: $<HTMLInputElement>(".sp-base").value.trim() || null, name: $<HTMLInputElement>(".sp-name").value.trim() || null,
      });
      form.hidden = true;
      setOverlay("spawn", false);
    } catch (e) {
      note.className = "set-note sp-note error";
      note.textContent = String(e);
    } finally {
      go.disabled = false;
    }
  });
  form.hidden = false;
  setOverlay("spawn", true);
  ensureMainFocus();
  $<HTMLTextAreaElement>(".sp-prompt").focus();
}

export async function reviewCurrent() {
  const ws = activeWorkspace();
  const cur = ws ? currentSurface(ws) : undefined;
  const cwd = cur?.kind === "terminal" ? cur.cwd : cur?.kind === "diff" ? cur.root : "";
  if (!cwd) return alert("Open this from a terminal inside the repository.");
  await openReview(cwd).catch((e) => alert(String(e)));
}
