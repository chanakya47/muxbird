// Session snapshots (1.9.0): the whole current setup saved under a name (%APPDATA%\Muxbird\snapshots\<name>.json, the same
// format as session.json), listed in Settings → Snapshots. Opening adds its workspaces; "Replace current" asks first.
// Agents in a snapshot made on this PC resume as after a restart; from another PC their resume command is typed, not run.
import { invoke } from "@tauri-apps/api/core";
import { buildSnapshot } from "./session";
import { planSnapshot } from "./sessionmodel";
import { closeWorkspace, restoreSnapshot, workspaces } from "./workspaces";
import { pickFolder } from "./folderpicker";
import { showNotice, hideNotice } from "./hooksnotice";
import { button, h } from "./overlay";
import { logError } from "./log";

export type SnapInfo = { name: string; saved_at: string; workspaces: number; machine: string };

export const snapshotList = () => invoke<SnapInfo[]>("snapshot_list").catch(() => [] as SnapInfo[]);

/** Saves the current setup. A name that exists is refused unless `overwrite`. */
export async function saveSnapshot(name: string, overwrite = false) {
  if (!workspaces.length) throw new Error("there is nothing to save: no workspaces are open");
  // the dispatch board is not part of a snapshot (its agents' tasks must not be re-sent)
  await invoke("snapshot_save", { name: name.trim(), json: JSON.stringify(buildSnapshot(false)), overwrite });
}

/** Adds the snapshot's workspaces; `replace` closes the current ones afterwards (after the new ones are up). Returns how many were added. */
export async function openSnapshot(name: string, replace = false): Promise<number> {
  const [text, mine] = await invoke<[string, boolean]>("snapshot_read", { name });
  const snap = planSnapshot(text);
  const old = workspaces.map((w) => w.id);
  const added = await restoreSnapshot(snap, { trusted: mine, selectSaved: true });
  if (replace) for (const id of old) closeWorkspace(id);
  return added.length;
}

export const deleteSnapshot = (name: string) => invoke("snapshot_delete", { name });
export const renameSnapshot = (from: string, to: string) => invoke("snapshot_rename", { from, to: to.trim() });

/** Export = a copy of the file in a folder the user picks (never overwrites). */
export async function exportSnapshot(name: string): Promise<string | null> {
  const dir = await pickFolder(`Export "${name}" to…`);
  if (!dir) return null;
  const [text] = await invoke<[string, boolean]>("snapshot_read", { name });
  const path = `${dir.replace(/[\\/]+$/, "")}\\${name}.json`;
  await invoke("session_export", { path, json: text, force: false });
  return path;
}

// --- Settings → Snapshots ---------------------------------------------------------------------------------------

let focusName = false;
/** The palette's "Save snapshot…" opens the Snapshots page with the name field ready. */
export const wantNameFocus = () => { focusName = true; };

export async function renderSnapshots(el: HTMLElement) {
  const say = h("div", "set-note");
  const fail = (e: unknown) => { say.className = "set-note error"; say.textContent = String(e instanceof Error ? e.message : e); logError("snapshot", e, "warn"); };
  const ok = (t: string) => { say.className = "set-note"; say.textContent = t; };
  const redraw = () => { el.replaceChildren(); void renderSnapshots(el); };

  el.append(h("div", "set-dim", "A snapshot saves all your workspaces, layouts, tabs, folders, browser pages and the agents to resume. Opening one adds its workspaces next to yours."));
  const row = h("div", "snap-row");
  const name = h("input", "snap-name");
  name.placeholder = "Snapshot name";
  name.setAttribute("aria-label", "Snapshot name");
  const save = async (overwrite: boolean) => {
    try { await saveSnapshot(name.value, overwrite); ok(`Saved "${name.value.trim()}".`); redraw(); } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      if (/already exists/.test(msg)) showNotice(`A snapshot called "${name.value.trim()}" exists.`, [["Replace it", () => { hideNotice(); void save(true); }], ["Keep it", hideNotice]]);
      else fail(e);
    }
  };
  name.addEventListener("keydown", (e) => { if (e.key === "Enter") void save(false); });
  row.append(name, button("Save current setup", () => void save(false)));
  el.append(row, say);

  const list = await snapshotList();
  if (!list.length) el.append(h("div", "set-dim", "No snapshots yet."));
  for (const s of list) {
    const r = h("div", "snap-item");
    r.append(h("b", "", s.name), h("span", "set-dim", ` ${s.workspaces} workspace${s.workspaces === 1 ? "" : "s"} · ${s.saved_at ? new Date(s.saved_at).toLocaleString() : ""}`));
    const tools = h("div", "snap-tools");
    tools.append(
      button("Open", () => void openSnapshot(s.name).then((n) => ok(`Added ${n} workspace${n === 1 ? "" : "s"}.`)).catch(fail)),
      button("Replace current…", () => showNotice(`Replace your ${workspaces.length} open workspace${workspaces.length === 1 ? "" : "s"} with "${s.name}"?`, [["Replace", () => { hideNotice(); void openSnapshot(s.name, true).then((n) => ok(`Opened ${n} workspace${n === 1 ? "" : "s"}; the old ones are closed.`)).catch(fail); }], ["Cancel", hideNotice]])),
      button("Rename", () => { // inline: Enter renames, Esc cancels (no native prompt in this webview)
        const input = h("input", "snap-name");
        input.value = s.name;
        input.setAttribute("aria-label", "New name");
        input.addEventListener("keydown", (e) => {
          if (e.key === "Escape") { e.stopPropagation(); redraw(); }
          if (e.key === "Enter") { const to = input.value.trim(); if (to && to !== s.name) void renameSnapshot(s.name, to).then(redraw).catch(fail); else redraw(); }
        });
        r.firstElementChild?.replaceWith(input);
        input.focus();
        input.select();
      }),
      button("Export…", () => void exportSnapshot(s.name).then((p) => p && ok(`Copied to ${p}`)).catch(fail)),
      button("Delete", () => showNotice(`Delete the snapshot "${s.name}"?`, [["Delete", () => { hideNotice(); void deleteSnapshot(s.name).then(redraw).catch(fail); }], ["Keep", hideNotice]])),
    );
    r.append(tools);
    el.append(r);
  }
  if (focusName) { focusName = false; name.focus(); }
}
