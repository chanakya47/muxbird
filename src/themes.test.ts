// Self-check for theme import. Run: node src/themes.test.ts
import assert from "node:assert/strict";
import { applyTheme, parseGhostty, parseWtScheme, safeThemeName, shade, wtSchemeNames } from "./themes.ts";
import { DEFAULTS } from "./configmodel.ts";

// --- Ghostty: a config with comments, a palette, fonts, colors without '#', and a light/dark theme line
const ghostty = `
# my ghostty config
font-family = "JetBrains Mono"
font-family = Symbols Nerd Font
font-size = 13
theme = light:Builtin Light,dark:Catppuccin Mocha
background = 101418
foreground = #E0E0E0
cursor-color = #ff00aa
selection-background = #334455
palette = 0=#000001
palette = 15=#fffffe
palette = 16=#123456
palette = 3 = #aabbcc
`;
const g = parseGhostty(ghostty);
assert.equal(g.background, "#101418");
assert.equal(g.foreground, "#e0e0e0");
assert.equal(g.cursor, "#ff00aa");
assert.equal(g.selection, "#334455");
assert.equal(g.ansi[0], "#000001");
assert.equal(g.ansi[3], "#aabbcc");
assert.equal(g.ansi[15], "#fffffe");
assert.equal(g.ansi.length, 16); // palette 16+ ignored
assert.equal(g.fontFamily, "JetBrains Mono"); // the first font-family
assert.equal(g.fontSize, 13);
assert.equal(g.theme, "Catppuccin Mocha"); // the dark half
// a theme file first, then the config on top (later wins)
const fromTheme = parseGhostty("background = #222222\npalette = 1=#ff0000\nforeground = #dddddd");
const merged = parseGhostty("background = #333333", fromTheme);
assert.equal(merged.background, "#333333");
assert.equal(merged.foreground, "#dddddd");
assert.equal(merged.ansi[1], "#ff0000");
assert.equal(parseGhostty("theme = Dracula").theme, "Dracula");
assert.ok(safeThemeName("Catppuccin Mocha") && !safeThemeName("..\\..\\secret") && !safeThemeName("a/b") && !safeThemeName(""));

// --- Windows Terminal: JSONC settings with two schemes
const wt = `{
  // Windows Terminal settings
  "profiles": { "defaults": {} },
  "schemes": [
    { "name": "Campbell", "background": "#0C0C0C", "foreground": "#CCCCCC", "cursorColor": "#FFFFFF", "selectionBackground": "#FFFFFF",
      "black": "#0C0C0C", "red": "#C50F1F", "green": "#13A10E", "yellow": "#C19C00", "blue": "#0037DA", "purple": "#881798",
      "cyan": "#3A96DD", "white": "#CCCCCC", "brightBlack": "#767676", "brightRed": "#E74856", "brightGreen": "#16C60C",
      "brightYellow": "#F9F1A5", "brightBlue": "#3B78FF", "brightPurple": "#B4009E", "brightCyan": "#61D6D6", "brightWhite": "#F2F2F2", },
    { "name": "Mine", "background": "#202020" },
  ],
}`;
assert.deepEqual(wtSchemeNames(wt), ["Campbell", "Mine"]);
const c = parseWtScheme(wt, "campbell")!;
assert.equal(c.background, "#0c0c0c");
assert.equal(c.cursor, "#ffffff");
assert.equal(c.ansi[5], "#881798"); // purple → magenta slot
assert.equal(c.ansi[13], "#b4009e"); // brightPurple → brightMagenta
assert.equal(parseWtScheme(wt, "Nope"), null);
assert.equal(parseWtScheme(wt, "Mine")!.ansi[1], undefined); // missing colors stay undefined
assert.deepEqual(wtSchemeNames(`{ "profiles": {} }`), []);

// --- applying: theme over the built-in, the user's explicit keys over the theme
const applied = applyTheme(DEFAULTS, c, new Set(["terminal.colors.foreground", "terminal.fontSize"]));
assert.equal(applied.terminal.colors.background, "#0c0c0c"); // from the theme
assert.equal(applied.terminal.colors.foreground, DEFAULTS.terminal.colors.foreground); // the user set it
assert.equal(applied.terminal.colors.ansi[1], "#c50f1f");
const partial = applyTheme(DEFAULTS, parseWtScheme(wt, "Mine")!, new Set());
assert.equal(partial.terminal.colors.background, "#202020");
assert.deepEqual(partial.terminal.colors.ansi, DEFAULTS.terminal.colors.ansi); // nothing in the scheme → built-in
const withFont = applyTheme(DEFAULTS, g, new Set());
assert.equal(withFont.terminal.fontFamily, "JetBrains Mono");
assert.equal(applyTheme(DEFAULTS, g, new Set(["terminal.fontFamily"])).terminal.fontFamily, DEFAULTS.terminal.fontFamily);
assert.equal(DEFAULTS.terminal.colors.background, "#1e1e1e"); // not mutated

// --- shades for the sidebar/borders
assert.equal(shade("#1e1e1e", -0.08), "#1c1c1c");
assert.equal(shade("#1e1e1e", 0.06), "#2c2c2c");
assert.equal(shade("#000000", 0.5), "#808080");

console.log("themes self-check: all assertions passed");
