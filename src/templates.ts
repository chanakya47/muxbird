// Workspace templates (muxbird.json "templates") and the snippet list: validation and conversion to a session-like
// layout. Pure: src/templates.test.ts.
import { planLayout, type LayoutJson, type SurfaceJson, type WorkspaceJson } from "./sessionmodel.ts";
import { cleanPrompt } from "./queue.ts";
import type { Snippet } from "./snippets.ts";

export type TabT = { kind: "terminal"; name?: string; command?: string; folder?: string; shell?: string } | { kind: "browser"; name?: string; url: string };
export type LayoutT = { split: "row" | "col"; ratio: number; a: LayoutT; b: LayoutT } | { tabs: TabT[] };
export type Template = { name: string; folder: string; layout: LayoutT };

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const opt = (x: unknown) => (typeof x === "string" && x ? x : undefined);

function layout(x: unknown, where: string, depth = 0): LayoutT {
  if (depth > 8 || !isObj(x)) throw new Error(`${where}: bad layout`);
  if (x.split === "row" || x.split === "col") {
    const ratio = typeof x.ratio === "number" && x.ratio > 0.05 && x.ratio < 0.95 ? x.ratio : 0.5;
    return { split: x.split, ratio, a: layout(x.a, where, depth + 1), b: layout(x.b, where, depth + 1) };
  }
  if (!Array.isArray(x.tabs) || !x.tabs.length || x.tabs.length > 20) throw new Error(`${where}: each pane needs a "tabs" list (1 to 20)`);
  return {
    tabs: x.tabs.map((t): TabT => {
      if (!isObj(t)) throw new Error(`${where}: a tab must be an object`);
      if (t.kind === "browser") {
        if (typeof t.url !== "string" || !/^(https?:\/\/|about:blank)/.test(t.url)) throw new Error(`${where}: a browser tab needs an http(s) "url"`);
        return { kind: "browser", url: t.url, ...(opt(t.name) ? { name: opt(t.name) } : {}) };
      }
      const command = opt(t.command);
      // one line: a template runs exactly the commands the user sees, nothing hidden after a newline
      if (command && /[\u0000-\u001f\u007f]/.test(command)) throw new Error(`${where}: a command must be one line`);
      return { kind: "terminal", ...(command ? { command } : {}), ...(opt(t.name) ? { name: opt(t.name) } : {}), ...(opt(t.folder) ? { folder: opt(t.folder) } : {}), ...(opt(t.shell) ? { shell: opt(t.shell) } : {}) };
    }),
  };
}

export function parseTemplates(v: unknown): Template[] {
  if (!Array.isArray(v)) throw new Error("expected a list");
  const names = new Set<string>();
  return v.map((x, i) => {
    if (!isObj(x) || typeof x.name !== "string" || !x.name.trim()) throw new Error(`template ${i + 1} needs a "name"`);
    if (names.has(x.name)) throw new Error(`two templates are called "${x.name}"`);
    names.add(x.name);
    return { name: x.name, folder: typeof x.folder === "string" ? x.folder : "", layout: layout(x.layout, `template "${x.name}"`) };
  });
}

export function parseSnippets(v: unknown): Snippet[] {
  if (!Array.isArray(v)) throw new Error("expected a list");
  return v.map((x, i) => {
    if (!isObj(x) || typeof x.name !== "string" || !x.name.trim() || typeof x.text !== "string") throw new Error(`snippet ${i + 1} needs "name" and "text"`);
    return { name: x.name, text: cleanPrompt(x.text) };
  });
}

/** A template as a workspace to restore, plus the command for each terminal in surface order (null = none). */
export function toWorkspace(t: Template): { ws: WorkspaceJson; commands: (string | null)[] } {
  const commands: (string | null)[] = [];
  const build = (l: LayoutT): LayoutJson => {
    if ("split" in l) return { split: l.split, ratio: l.ratio, a: build(l.a), b: build(l.b) };
    const surfaces = l.tabs.map((tab): SurfaceJson => {
      if (tab.kind === "browser") { commands.push(null); return { kind: "browser", name: tab.name ?? null, url: tab.url, zoom: 1 }; }
      commands.push(tab.command ?? null);
      return { kind: "terminal", name: tab.name ?? null, cwd: tab.folder ?? t.folder, scrollback: "", agent: null, ...(tab.shell ? { shell: tab.shell } : {}) };
    });
    return { pane: { activeSurface: 0, surfaces } };
  };
  return { ws: { name: t.name, activePaneIndex: 0, layout: planLayout(build(t.layout)) }, commands };
}

/** The layout of a workspace snapshot as a template; `command(i)` = the start command for the i-th surface. */
export function fromWorkspace(name: string, folder: string, ws: WorkspaceJson, command: (i: number) => string): Template {
  let i = 0;
  const walk = (l: LayoutJson): LayoutT => {
    if ("split" in l) return { split: l.split, ratio: Math.round(l.ratio * 100) / 100, a: walk(l.a), b: walk(l.b) };
    return {
      tabs: l.pane.surfaces.map((s): TabT => {
        const cmd = command(i++).trim();
        if (s.kind === "browser") return { kind: "browser", url: s.url, ...(s.name ? { name: s.name } : {}) };
        return { kind: "terminal", ...(s.name ? { name: s.name } : {}), ...(cmd ? { command: cmd } : {}), ...(s.cwd && s.cwd !== folder ? { folder: s.cwd } : {}), ...(s.shell ? { shell: s.shell } : {}) };
      }),
    };
  };
  return { name, folder, layout: walk(ws.layout) };
}
