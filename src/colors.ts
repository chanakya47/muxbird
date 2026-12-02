// Workspace colors: the 16 cmux names (or any #rrggbb). Pure; shared by the sidebar, the session file and the CLI.

export const WS_COLORS: Record<string, string> = {
  Red: "#e5484d", Crimson: "#c0264b", Orange: "#f2803a", Amber: "#f0b429",
  Olive: "#9aa53a", Green: "#3fb45f", Teal: "#1fa896", Aqua: "#38c6e0",
  Blue: "#4a9eff", Navy: "#3557b7", Indigo: "#6366f1", Purple: "#9b5de5",
  Magenta: "#d946c8", Rose: "#f0607f", Brown: "#a0703f", Charcoal: "#6b7280",
};

/** User input → a stored color: a canonical name, a #rrggbb, null for "none"/"" — or undefined if it's not valid. */
export function normalizeColor(input: unknown): string | null | undefined {
  if (input === null) return null;
  if (typeof input !== "string") return undefined;
  const s = input.trim();
  if (!s || s.toLowerCase() === "none") return null;
  const name = Object.keys(WS_COLORS).find((n) => n.toLowerCase() === s.toLowerCase());
  if (name) return name;
  return /^#[0-9a-f]{6}$/i.test(s) ? s.toLowerCase() : undefined;
}

/** A stored color → a CSS color (null if none). */
export const colorValue = (c: string | null | undefined): string | null => (c ? WS_COLORS[c] ?? c : null);
