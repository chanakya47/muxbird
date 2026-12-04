// mb spawn: the pure parts (no DOM, no Tauri), self-checked by src/spawncmd.test.ts.

/** Agents that take a first prompt on their command line, and how (spawned panes run PowerShell). */
export const SPAWN_AGENTS: Record<string, (quoted: string) => string> = {
  claude: (p) => `claude ${p}`,
  codex: (p) => `codex ${p}`,
  gemini: (p) => `gemini -i ${p}`,
  qwen: (p) => `qwen -i ${p}`,
};

/** A PowerShell single-quoted string. PowerShell ends such a string at ' AND at the typographic quotes
 *  \u2018 \u2019 \u201A \u201B, so every one of them is doubled; control characters (a lone CR, ESC, Ctrl-C, NUL, line
 *  and paragraph separators) become spaces, so the text stays one command line and can't press keys in the pane. */
export const psQuote = (s: string) =>
  `'${s.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").replace(/['\u2018\u2019\u201A\u201B]/g, (q) => q + q)}'`;

/** The command typed into a spawned pane, or null for an agent that can't take a prompt this way. */
export function spawnCommand(agent: string, prompt: string): string | null {
  const f = SPAWN_AGENTS[agent];
  return f ? f(psQuote(prompt)) : null;
}

/** How N panes are tiled: up to 3 side by side; more = two rows (columns first, then the lower row).
 *  Each step: [index of the pane to split, "row" (right) | "col" (down)]; pane i gets worktree i. */
export function tilePlan(n: number): [number, "row" | "col"][] {
  const cols = n <= 3 ? n : Math.ceil(n / 2);
  const steps: [number, "row" | "col"][] = [];
  for (let i = 1; i < cols; i++) steps.push([i - 1, "row"]);
  for (let j = 0; j < n - cols; j++) steps.push([j, "col"]);
  return steps;
}
