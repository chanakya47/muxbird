// The app themes (app.theme): one set of UI tokens (CSS variables) and one terminal palette each.
// Dark is today's look (its UI is derived from the terminal background, see config.ts); the others are complete.

export type ThemeId = "dark" | "light" | "pink" | "orange" | "lime" | "blue";
export const THEME_IDS: ThemeId[] = ["dark", "light", "pink", "orange", "lime", "blue"];

export type Ui = {
  bg: string; sidebar: string; border: string; text: string; dim: string; hover: string; active: string; accent: string; accentFg: string;
  ok: string; warn: string; bad: string; idle: string;
};
export type Palette = { background: string; foreground: string; cursor: string; selection: string; ansi: string[] };
export type AppTheme = { id: ThemeId; name: string; ui: Ui; term: Palette };

const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
export const ANSI_NAMES = [...names, ...names.map((n) => `bright ${n}`)];

export const THEMES: Record<ThemeId, AppTheme> = {
  dark: {
    id: "dark", name: "Dark",
    ui: { bg: "#1e1e1e", sidebar: "#181818", border: "#2a2a2a", text: "#e5e5e5", dim: "#929292", hover: "#252525", active: "#2f3542", accent: "#4a9eff", accentFg: "#06101f", ok: "#4ec96b", warn: "#e0a030", bad: "#f06c6c", idle: "#6b6b6b" },
    term: { background: "#1e1e1e", foreground: "#e5e5e5", cursor: "#e5e5e5", selection: "#3a4a63",
      ansi: ["#1e1e1e", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#d0d0d0", "#6b6b6b", "#ff7b86", "#b1e08a", "#f5d48b", "#7cc0ff", "#d68cf0", "#6ed0dc", "#ffffff"] },
  },
  light: {
    id: "light", name: "Light",
    // soft off-white, never pure #fff (1.9.0: the old Light was glaring); darker greys for UI text
    ui: { bg: "#f1efe9", sidebar: "#e6e3db", border: "#c9c5ba", text: "#1a1a1a", dim: "#454545", hover: "#dcd9cf", active: "#cddcf0", accent: "#0b63c5", accentFg: "#ffffff", ok: "#1a7f37", warn: "#7a4f00", bad: "#c5221f", idle: "#6b6b6b" },
    term: { background: "#f4f2ec", foreground: "#24292e", cursor: "#0b63c5", selection: "#b6d4f5",
      ansi: ["#24292e", "#c5221f", "#1a7f37", "#8a5a00", "#0b63c5", "#8250df", "#0a7480", "#6e7781", "#57606a", "#b3261e", "#16692f", "#7a4f00", "#0a58ad", "#7544cc", "#086069", "#424a53"] },
  },
  pink: {
    id: "pink", name: "Pink",
    ui: { bg: "#2a1622", sidebar: "#220f1a", border: "#4a2a3d", text: "#f8e8f0", dim: "#c4a0b4", hover: "#35202c", active: "#5c2c49", accent: "#ff7ab8", accentFg: "#1a0a12", ok: "#7bd88f", warn: "#ffc66d", bad: "#ff7a8a", idle: "#8f6c7e" },
    term: { background: "#241019", foreground: "#f8e8f0", cursor: "#ff7ab8", selection: "#5c2c49",
      ansi: ["#3b2230", "#ff7a8a", "#7bd88f", "#ffd479", "#8ab4ff", "#ff8ad8", "#6fdde0", "#f1dbe6", "#8f6c7e", "#ff9aa7", "#9be8ad", "#ffe29a", "#a8c6ff", "#ffa8e6", "#92eaed", "#ffffff"] },
  },
  orange: {
    id: "orange", name: "Orange",
    ui: { bg: "#261a10", sidebar: "#1d130a", border: "#47311d", text: "#f8ecdf", dim: "#c0a68a", hover: "#31231a", active: "#5a3a1a", accent: "#ff9a2e", accentFg: "#1a1006", ok: "#8fd66b", warn: "#ffd24d", bad: "#ff7a6a", idle: "#8a7058" },
    term: { background: "#201409", foreground: "#f8ecdf", cursor: "#ff9a2e", selection: "#5a3a1a",
      ansi: ["#3a2a1a", "#ff7a6a", "#8fd66b", "#ffd24d", "#6fb2ff", "#e08af0", "#5fd6c8", "#f1e0cc", "#8a7058", "#ff9a8c", "#aae88a", "#ffe07a", "#92c6ff", "#ee aaf8".replace(" ", ""), "#86e6da", "#ffffff"] },
  },
  lime: {
    id: "lime", name: "Lime",
    ui: { bg: "#0d0d0d", sidebar: "#050505", border: "#2a2a2a", text: "#ececec", dim: "#9a9a9a", hover: "#181818", active: "#2b3500", accent: "#d2ff00", accentFg: "#0a0a0a", ok: "#8bf06a", warn: "#ffd24d", bad: "#ff6b6b", idle: "#707070" },
    term: { background: "#000000", foreground: "#ececec", cursor: "#d2ff00", selection: "#3a4a00",
      ansi: ["#2a2a2a", "#ff6b6b", "#8bf06a", "#ffd24d", "#6fb2ff", "#d98cff", "#4fe3d0", "#d8d8d8", "#707070", "#ff8a8a", "#a8f78c", "#ffe47a", "#92c6ff", "#e8aaff", "#7aefe0", "#ffffff"] },
  },
  blue: {
    id: "blue", name: "Blue",
    ui: { bg: "#111b2e", sidebar: "#0b1424", border: "#243653", text: "#e8effc", dim: "#93a8c8", hover: "#17243b", active: "#21457a", accent: "#5aa9ff", accentFg: "#06101f", ok: "#6fdc8c", warn: "#ffcf5a", bad: "#ff7b86", idle: "#6c7f9e" },
    term: { background: "#0e1829", foreground: "#e8effc", cursor: "#5aa9ff", selection: "#21457a",
      ansi: ["#1d2c45", "#ff7b86", "#6fdc8c", "#ffcf5a", "#6cb2ff", "#c792ff", "#5ad6e6", "#d5e0f5", "#6c7f9e", "#ff9aa3", "#8be8a4", "#ffdd88", "#8fc6ff", "#d9b0ff", "#82e4f0", "#ffffff"] },
  },
};

export const themeById = (id: string): AppTheme => THEMES[id as ThemeId] ?? THEMES.dark;

/** CSS variables of a theme's UI. */
export function cssVars(ui: Ui): Record<string, string> {
  return {
    "--bg": ui.bg, "--sidebar-bg": ui.sidebar, "--border": ui.border, "--text": ui.text, "--text-dim": ui.dim,
    "--item-hover": ui.hover, "--item-active": ui.active, "--accent": ui.accent, "--accent-fg": ui.accentFg,
    "--ok": ui.ok, "--warn": ui.warn, "--bad": ui.bad, "--idle": ui.idle,
  };
}

// --- contrast (WCAG 2) -------------------------------------------------------------------------------------

const lin = (c: number) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
export function luminance(hex: string): number {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
