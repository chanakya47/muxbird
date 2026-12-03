// Key strings in the cmux config syntax ("ctrl+shift+t", "ctrl+alt+shift+]", "alt+1", "f5") ⇄ a canonical form
// built from KeyboardEvent.code ("ctrl+shift+KeyT"), so a binding means the same physical key on every layout.
// Pure: no DOM, no Tauri. Self-check: node src/keys.test.ts

export type When = "terminal" | "browser" | "always";
/** A binding is one key, or a two-key chord (tmux-style prefix, then a key). Canonical keys. */
export type Binding = string[];
export type KeyLike = { code: string; ctrl: boolean; alt: boolean; shift: boolean };

const NAMED: Record<string, string> = {
  "[": "BracketLeft", "]": "BracketRight", "=": "Equal", "-": "Minus", ",": "Comma", ".": "Period", "/": "Slash",
  ";": "Semicolon", "'": "Quote", "`": "Backquote", "\\": "Backslash",
  left: "ArrowLeft", right: "ArrowRight", up: "ArrowUp", down: "ArrowDown",
  tab: "Tab", enter: "Enter", escape: "Escape", esc: "Escape", space: "Space", backspace: "Backspace",
  delete: "Delete", insert: "Insert", home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown",
};
const NAME_OF: Record<string, string> = {};
for (const [n, c] of Object.entries(NAMED)) if (!(c in NAME_OF)) NAME_OF[c] = n;

function nameToCode(n: string): string | null {
  if (/^[a-z]$/.test(n)) return "Key" + n.toUpperCase();
  if (/^[0-9]$/.test(n)) return "Digit" + n;
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(n)) return "F" + n.slice(1);
  return NAMED[n] ?? null;
}

export const MODIFIER_CODES = ["ShiftLeft", "ShiftRight", "ControlLeft", "ControlRight", "AltLeft", "AltRight", "MetaLeft", "MetaRight", "AltGraph"];

export const canonical = (k: KeyLike) => (k.ctrl ? "ctrl+" : "") + (k.alt ? "alt+" : "") + (k.shift ? "shift+" : "") + k.code;

/** "Ctrl+Shift+T" → "ctrl+shift+KeyT"; null if it isn't a valid key string. */
export function parseKey(s: string): string | null {
  const t = s.trim().toLowerCase();
  if (!t) return null;
  // the key itself may be "+" (written "ctrl++"), so split off the last part by hand
  const parts = t.endsWith("++") ? [...t.slice(0, -2).split("+").filter(Boolean), "+"] : t.split("+");
  const name = parts.pop()!;
  const k: KeyLike = { code: "", ctrl: false, alt: false, shift: false };
  for (const m of parts) {
    if (m === "ctrl" || m === "control") k.ctrl = true;
    else if (m === "alt") k.alt = true;
    else if (m === "shift") k.shift = true;
    else return null; // cmd/super/meta don't exist here, and typos are errors
  }
  const code = name === "+" ? null : nameToCode(name);
  if (!code) return null;
  k.code = code;
  return canonical(k);
}

/** "ctrl+shift+KeyT" → "ctrl+shift+t" (for display and the config template). */
export function formatKey(canon: string): string {
  const i = canon.lastIndexOf("+", canon.length - 2);
  const mods = i < 0 ? "" : canon.slice(0, i + 1);
  const code = canon.slice(i + 1);
  const name = code.startsWith("Key") ? code.slice(3).toLowerCase()
    : code.startsWith("Digit") ? code.slice(5)
    : /^F\d+$/.test(code) ? code.toLowerCase()
    : NAME_OF[code] ?? code;
  return mods + name;
}
export const formatBinding = (b: Binding) => b.map(formatKey).join(" ");

/** A config value → bindings: "ctrl+b" | ["ctrl+b","c"] (a chord) | null/""/"none" (unbound). */
export function parseBindingValue(v: unknown): { ok: true; bindings: Binding[] } | { ok: false; error: string } {
  if (v === null || v === "" || v === "none") return { ok: true, bindings: [] };
  const list = typeof v === "string" ? [v] : Array.isArray(v) && v.length >= 1 && v.length <= 2 && v.every((x) => typeof x === "string") ? v as string[] : null;
  if (!list) return { ok: false, error: "expected a key string, a [prefix, key] chord, or null" };
  const keys = list.map(parseKey);
  const bad = list.find((_, i) => !keys[i]);
  if (bad !== undefined) return { ok: false, error: `unknown key "${bad}"` };
  return { ok: true, bindings: [keys as string[]] };
}

const overlaps = (a: When, b: When) => a === "always" || b === "always" || a === b;

/** Every pair of actions whose bindings collide in a shared context (same key, or a key that is also a chord prefix). */
export function findConflicts(list: { id: string; when: When; bindings: Binding[] }[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i], b = list[j];
      if (!overlaps(a.when, b.when)) continue;
      for (const x of a.bindings) for (const y of b.bindings) {
        const n = Math.min(x.length, y.length);
        if (x.slice(0, n).join(" ") === y.slice(0, n).join(" ")) {
          out.push(`${a.id} and ${b.id} both use ${formatBinding(x.length <= y.length ? x : y)}`);
        }
      }
    }
  }
  return out;
}
