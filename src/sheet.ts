// "Keyboard shortcuts" (Ctrl+Shift+/): every action with its current keys, from the registry. A row runs it.
import { actions, keyLabel, runAction } from "./actions";
import { createOverlay, button, h } from "./overlay";
import { openSettingsScreen } from "./settings";
import { GROUPS, groupOf } from "./sheetgroups";

const sheet = createOverlay("sheet", "sheet");

export function openShortcutSheet() {
  if (sheet.isOpen()) return sheet.close();
  const search = h("input", "tpl-input sheet-search");
  search.placeholder = "Search shortcuts…";
  search.setAttribute("aria-label", "Search shortcuts");
  const grid = h("div", "sheet-grid");
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    grid.replaceChildren(...GROUPS.map((group) => {
      const rows = actions.filter((a) => groupOf(a) === group).filter((a) => !q || `${a.title} ${keyLabel(a.id)}`.toLowerCase().includes(q));
      if (!rows.length) return "";
      const box = h("div", "sheet-group");
      box.append(h("div", "dash-h", group), ...rows.map((a) => {
        const b = button("", () => { sheet.close(); runAction(a.id); }, "sheet-row");
        b.append(h("span", "tree-text", a.title), h("span", "sheet-key", keyLabel(a.id) || "palette"));
        b.title = a.when ? `${a.title} (in a ${a.when})` : a.title;
        return b;
      }));
      return box;
    }));
    if (!grid.children.length) grid.append(h("div", "q-note", "Nothing matches."));
  };
  search.addEventListener("input", draw);
  const head = h("div", "dash-head");
  head.append(h("div", "ov-title", "Keyboard shortcuts"), search, button("Customize", () => { sheet.close(false); openSettingsScreen("Shortcuts"); }), button("×", () => sheet.close(), "about-close"));
  sheet.el.replaceChildren(head, grid);
  draw();
  sheet.open();
  search.focus();
}
