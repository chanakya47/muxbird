import assert from "node:assert/strict";
import { ANSI_NAMES, THEME_IDS, THEMES, contrast } from "./apptheme.ts";

assert.ok(Math.abs(contrast("#000000", "#ffffff") - 21) < 0.01);
const fails: string[] = [];
const rows: string[] = [];
const need = (theme: string, what: string, a: string, b: string, min: number) => {
  const r = contrast(a, b);
  rows.push(`${theme.padEnd(7)} ${what.padEnd(34)} ${r.toFixed(2)}`);
  if (r < min) fails.push(`${theme}: ${what} ${r.toFixed(2)} < ${min}`);
};
for (const id of THEME_IDS) {
  const { ui, term } = THEMES[id];
  assert.equal(term.ansi.length, 16, id);
  for (const c of [...Object.values(ui), term.background, term.foreground, term.cursor, term.selection, ...term.ansi]) assert.match(c, /^#[0-9a-f]{6}$/i, `${id}: ${c}`);
  // text and controls: WCAG AA (4.5:1 for text)
  need(id, "text on background", ui.text, ui.bg, 4.5);
  need(id, "text on sidebar", ui.text, ui.sidebar, 4.5);
  need(id, "dim text on background", ui.dim, ui.bg, 4.5);
  need(id, "dim text on sidebar", ui.dim, ui.sidebar, 4.5);
  need(id, "dim text on hover/active", ui.dim, ui.hover, 4.5);
  need(id, "text on active row", ui.text, ui.active, 4.5);
  need(id, "button text on accent", ui.accentFg, ui.accent, 4.5);
  need(id, "accent on background (controls 3:1)", ui.accent, ui.bg, 3);
  for (const k of ["ok", "warn", "bad"] as const) need(id, `${k} on background`, ui[k], ui.bg, 3);
  need(id, "terminal text", term.foreground, term.background, 4.5);
  need(id, "terminal cursor (3:1)", term.cursor, term.background, 3);
  // every ANSI colour must stay readable on the terminal background (black / bright black may be dark on dark themes)
  term.ansi.forEach((c, i) => { if (i !== 0 && i !== 8) need(id, `ansi ${ANSI_NAMES[i]}`, c, term.background, 3); });
  need(id, "ansi bright black (dim text, 3:1)", term.ansi[8], term.background, 3);
  if (id === "light") need(id, "ansi black", term.ansi[0], term.background, 4.5);
}
if (process.env.SHOW_RATIOS) console.log(rows.join("\n"));
assert.deepEqual(fails, []);
console.log("app themes self-check ok:", THEME_IDS.length, "themes,", rows.length, "contrast checks");
