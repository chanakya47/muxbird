// Save a workspace as a template, start one, insert a snippet, and their Settings pages.
import { invoke } from "@tauri-apps/api/core";
import { allSurfaces } from "./panes";
import { activeWorkspace, currentSurface, restoreSnapshot, whenReady } from "./workspaces";
import { buildSnapshot } from "./session";
import { cfg } from "./configmodel";
import { updateConfig } from "./config";
import { createOverlay, button, h } from "./overlay";
import { fromWorkspace, toWorkspace, parseTemplates, type Template } from "./templates";
import { fillSnippet, pasteable, type Snippet } from "./snippets";
import { SCHEMA_VERSION } from "./sessionmodel";
import { logError } from "./log";

const dialog = createOverlay("templates", "tplpanel");
const START: Record<string, string> = { claude: "claude", codex: "codex", gemini: "gemini", qwen: "qwen", aider: "aider", copilot: "copilot", cursor: "cursor-agent", opencode: "opencode", amp: "amp", goose: "goose session", agy: "agy", hermes: "hermes" };

const header = (title: string) => {
  const head = h("div", "dash-head");
  head.append(h("div", "ov-title", title), button("×", () => dialog.close(), "about-close"));
  return head;
};
const fail = (what: string) => (e: unknown) => { logError(what, e, "warn"); alert(`${what}: ${e instanceof Error ? e.message : e}`); };

export function saveAsTemplate() {
  const ws = activeWorkspace();
  if (!ws) return;
  const snap = buildSnapshot().workspaces.find((w) => w.name === ws.name);
  if (!snap) return;
  const surfaces = allSurfaces(ws.root);
  const folder = surfaces.find((s) => s.kind === "terminal" && s.cwd)?.cwd ?? "";
  const name = h("input", "tpl-input");
  name.value = ws.name;
  name.setAttribute("aria-label", "Template name");
  const rows = surfaces.map((s, i) => {
    const row = h("label", "tpl-row");
    const input = h("input", "tpl-input");
    input.value = s.agent ? START[s.agent.kind] ?? "" : "";
    input.placeholder = s.kind === "browser" ? s.url : "command to run (empty = just a shell)";
    input.disabled = s.kind !== "terminal";
    row.append(h("span", "", `Tab ${i + 1}`), input);
    return { row, input };
  });
  const save = async () => {
    const t = fromWorkspace(name.value.trim(), folder, snap, (i) => rows[i]?.input.value ?? "");
    const others = cfg().templates.filter((x) => x.name !== t.name);
    if (others.length !== cfg().templates.length && !confirm(`Replace the template "${t.name}"?`)) return;
    parseTemplates([...others, t]); // the same checks the settings file gets
    await updateConfig([[["templates"], [...others, t]]]);
    dialog.close();
  };
  dialog.el.replaceChildren(header("Save workspace as template"), h("div", "q-note", `Folder: ${folder || "(your start folder)"}. These commands run each time you use the template.`),
    name, ...rows.map((r) => r.row), button("Save", () => { save().catch(fail("Saving the template")); }));
  dialog.open();
  name.select();
}

export async function newFromTemplate(name: string) {
  const t = cfg().templates.find((x) => x.name === name);
  if (!t) throw new Error(`no template called "${name}"`);
  const { ws, commands } = toWorkspace(t as Template);
  const restored = await restoreSnapshot({ schemaVersion: SCHEMA_VERSION, savedAt: "", activeWorkspace: 0, workspaces: [ws] }, { trusted: true, selectSaved: true, fresh: true });
  const created = restored[0];
  if (!created) throw new Error("the workspace couldn't be created");
  const surfaces = allSurfaces(created.root);
  await Promise.all(surfaces.map(async (s, i) => {
    const cmd = commands[i];
    if (!cmd || s.kind !== "terminal") return;
    await whenReady(s);
    if (!s.exited) await invoke("pty_write", { id: s.id, data: cmd + "\r" }); // the user's own template
  }));
  return created;
}

function pickList(title: string, empty: string, items: { label: string; hint: string; run(): void }[]) {
  dialog.el.replaceChildren(header(title), ...(items.length ? items.map((it) => {
    const b = button("", () => { dialog.close(); it.run(); }, "ov-item");
    b.append(h("span", "", it.label), h("span", "tree-hint", `  ${it.hint}`));
    return b;
  }) : [h("div", "q-note", empty)]));
  dialog.open();
  dialog.el.querySelector<HTMLElement>(".ov-item")?.focus();
}

export const pickTemplate = () => pickList("New workspace from template", "No templates yet: use “Save workspace as template” first.",
  cfg().templates.map((t) => ({ label: t.name, hint: t.folder, run: () => { newFromTemplate(t.name).catch(fail("Starting the template")); } })));

/** Pastes into the active terminal. Never presses Enter. */
export function insertSnippetText(snippet: Snippet) {
  const ws = activeWorkspace();
  const s = ws && currentSurface(ws);
  if (s?.kind !== "terminal" || !s.handle) return;
  const text = fillSnippet(snippet.text, { cwd: s.cwd, branch: s.branch ?? "", date: new Date() });
  s.handle.term.paste(pasteable(text, s.handle.term.modes.bracketedPasteMode));
  s.typedAt = Date.now(); // a queued prompt must not be added on top of it
  s.handle.term.focus();
}

export const pickSnippet = () => pickList("Insert snippet", "No snippets yet: add them in Settings → Snippets.",
  cfg().snippets.map((sn) => ({ label: sn.name, hint: sn.text.slice(0, 60), run: () => insertSnippetText(sn) })));

// --- Settings pages ----------------------------------------------------------------------------------------

export function renderTemplateSettings(el: HTMLElement) {
  const draw = () => {
    const list = cfg().templates;
    el.replaceChildren(h("div", "set-sub", "Templates (create one with the palette: Save workspace as template)"), ...list.map((t, i) => {
      const row = h("div", "set-row key");
      const name = h("input", "tpl-input");
      name.value = t.name;
      name.setAttribute("aria-label", "Template name");
      name.addEventListener("change", () => {
        const next = list.map((x, j) => (j === i ? { ...x, name: name.value.trim() } : x));
        updateConfig([[["templates"], next]]).then(draw, fail("Renaming the template"));
      });
      row.append(name, h("span", "set-dim", t.folder), button("Delete", () => {
        if (confirm(`Delete the template "${t.name}"?`)) updateConfig([[["templates"], list.filter((_, j) => j !== i)]]).then(draw, fail("Deleting the template"));
      }));
      return row;
    }), ...(list.length ? [] : [h("div", "set-dim", "None yet.")]));
  };
  draw();
}

export function renderSnippetSettings(el: HTMLElement) {
  const draw = () => {
    const list = cfg().snippets;
    const write = (next: Snippet[]) => updateConfig([[["snippets"], next]]).then(draw, fail("Saving snippets"));
    const edit = (sn: Snippet, i: number) => {
      const box = h("div", "snip");
      const name = h("input", "tpl-input");
      name.value = sn.name;
      name.placeholder = "Name";
      name.setAttribute("aria-label", "Snippet name");
      const text = h("textarea", "q-new");
      text.value = sn.text;
      text.rows = 3;
      text.placeholder = "Text. {{cwd}}, {{branch}} and {{date}} are filled in.";
      text.setAttribute("aria-label", "Snippet text");
      const row = h("div", "q-row");
      row.append(button(i < 0 ? "Add snippet" : "Save", () => {
        if (!name.value.trim() || !text.value.trim()) return;
        const item = { name: name.value.trim(), text: text.value };
        write(i < 0 ? [...list, item] : list.map((x, j) => (j === i ? item : x)));
      }));
      if (i >= 0) row.append(button("Delete", () => { if (confirm(`Delete the snippet "${sn.name}"?`)) write(list.filter((_, j) => j !== i)); }));
      box.append(name, text, row);
      return box;
    };
    el.replaceChildren(h("div", "set-sub", "Snippets are pasted without pressing Enter (Ctrl+Alt+Shift+S)."), ...list.map(edit), h("div", "set-sub", "New snippet"), edit({ name: "", text: "" }, -1));
  };
  draw();
}
