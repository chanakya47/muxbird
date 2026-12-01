// terminal.theme: import colors from Ghostty or Windows Terminal. Pure (no DOM, no Tauri; Rust only reads the
// files): self-check in src/themes.test.ts.
import { ANSI_NAMES, stripJsonc, type Config } from "./configmodel.ts";

/** Colors (and maybe a font) a theme provides; anything missing keeps the built-in value. */
export type Theme = {
  background?: string; foreground?: string; cursor?: string; selection?: string;
  ansi: (string | undefined)[]; // 16 slots
  fontFamily?: string; fontSize?: number;
};

const hex = (v: string | undefined): string | undefined => {
  const s = (v ?? "").trim().replace(/^["']|["']$/g, "");
  if (/^#[0-9a-f]{6}$/i.test(s)) return s.toLowerCase();
  if (/^[0-9a-f]{6}$/i.test(s)) return "#" + s.toLowerCase(); // Ghostty allows colors without '#'
  return undefined;
};

// --- Ghostty -------------------------------------------------------------------------------------------------

/** `key = value` lines (# comments). Later lines win, as in Ghostty; `palette = N=#hex` sets ANSI color N. */
export function parseGhostty(text: string, base?: Theme): Theme & { theme?: string } {
  const t: Theme & { theme?: string } = { ...base, ansi: [...(base?.ansi ?? Array(16).fill(undefined))] };
  let fontSet = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === "background") t.background = hex(value) ?? t.background;
    else if (key === "foreground") t.foreground = hex(value) ?? t.foreground;
    else if (key === "cursor-color") t.cursor = hex(value) ?? t.cursor;
    else if (key === "selection-background") t.selection = hex(value) ?? t.selection;
    else if (key === "palette") {
      const m = /^(\d+)\s*=\s*(.+)$/.exec(value);
      const n = m ? Number(m[1]) : -1;
      if (n >= 0 && n < 16) t.ansi[n] = hex(m![2]) ?? t.ansi[n];
    } else if (key === "font-family" && !fontSet && value.replace(/"/g, "")) {
      t.fontFamily = value.replace(/^"|"$/g, ""); // the first font-family is the main one
      fontSet = true;
    } else if (key === "font-size" && Number(value) > 0) t.fontSize = Number(value);
    else if (key === "theme") {
      // `theme = light:A,dark:B` → the dark one (Muxbird is dark only)
      const dark = /(?:^|,)\s*dark:([^,]+)/.exec(value);
      t.theme = (dark ? dark[1] : value).trim().replace(/^"|"$/g, "");
    }
  }
  return t;
}

/** A Ghostty theme name is a file name in `<config dir>/themes`: no paths. */
export const safeThemeName = (n: string) => !!n && !/[\\/]|\.\./.test(n);

// --- Windows Terminal ----------------------------------------------------------------------------------------

const WT_ANSI = ["black", "red", "green", "yellow", "blue", "purple", "cyan", "white",
  "brightBlack", "brightRed", "brightGreen", "brightYellow", "brightBlue", "brightPurple", "brightCyan", "brightWhite"];

type WtScheme = Record<string, unknown> & { name?: unknown };
function wtSchemes(settingsText: string): WtScheme[] {
  const s = JSON.parse(stripJsonc(settingsText));
  return Array.isArray(s?.schemes) ? s.schemes.filter((x: unknown) => typeof x === "object" && x) : [];
}

export const wtSchemeNames = (settingsText: string): string[] =>
  wtSchemes(settingsText).map((s) => s.name).filter((n): n is string => typeof n === "string");

/** A scheme from Windows Terminal's settings.json (JSONC), by name (case-insensitive), or null. */
export function parseWtScheme(settingsText: string, name: string): Theme | null {
  const s = wtSchemes(settingsText).find((x) => typeof x.name === "string" && x.name.toLowerCase() === name.toLowerCase());
  if (!s) return null;
  const str = (k: string) => (typeof s[k] === "string" ? hex(s[k] as string) : undefined);
  return {
    background: str("background"), foreground: str("foreground"), cursor: str("cursorColor"), selection: str("selectionBackground"),
    ansi: WT_ANSI.map(str),
  };
}

// --- applying it ------------------------------------------------------------------------------------------------

/** Built-in config → the theme's colors/font on top → the user's own `terminal.colors`/font keys on top of that.
 *  `explicit` = the dotted paths the user's file sets (e.g. "terminal.colors.background"). */
export function applyTheme(config: Config, theme: Theme, explicit: Set<string>): Config {
  const t = config.terminal;
  const pick = (path: string, own: string, imported: string | undefined) => (explicit.has(path) ? own : imported ?? own);
  const ansiExplicit = explicit.has("terminal.colors.ansi");
  return {
    ...config,
    terminal: {
      ...t,
      fontFamily: explicit.has("terminal.fontFamily") ? t.fontFamily : theme.fontFamily ?? t.fontFamily,
      fontSize: explicit.has("terminal.fontSize") ? t.fontSize : theme.fontSize ?? t.fontSize,
      colors: {
        background: pick("terminal.colors.background", t.colors.background, theme.background),
        foreground: pick("terminal.colors.foreground", t.colors.foreground, theme.foreground),
        cursor: pick("terminal.colors.cursor", t.colors.cursor, theme.cursor),
        selection: pick("terminal.colors.selection", t.colors.selection, theme.selection),
        ansi: ANSI_NAMES.map((_, i) => (ansiExplicit ? t.colors.ansi[i] : theme.ansi[i] ?? t.colors.ansi[i])),
      },
    },
  };
}

/** `c` mixed toward black (amount < 0) or white (amount > 0), e.g. -0.08 = 8% darker. */
export function shade(c: string, amount: number): string {
  const n = parseInt(c.slice(1, 7), 16);
  const to = amount < 0 ? 0 : 255;
  const a = Math.abs(amount);
  return "#" + [16, 8, 0].map((s) => Math.round(((n >> s) & 255) * (1 - a) + to * a).toString(16).padStart(2, "0")).join("");
}
