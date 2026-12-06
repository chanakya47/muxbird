// Most recently used tabs (for the Ctrl+Tab switcher): pure list handling.
/** `id` becomes the most recent; ids that no longer exist are dropped; capped. */
export function touch(list: string[], id: string, alive: (id: string) => boolean, cap = 50): string[] {
  return [id, ...list.filter((x) => x !== id && alive(x))].slice(0, cap);
}

/** The switcher's order: the recently used first, then every other id in its natural order. */
export function order(recent: string[], all: string[]): string[] {
  const set = new Set(all);
  const first = recent.filter((id) => set.has(id));
  return [...first, ...all.filter((id) => !first.includes(id))];
}

/** Where the highlight starts: the previous tab (a quick tap jumps back), or the oldest for Shift. */
export const startIndex = (n: number, dir: 1 | -1) => (n < 2 ? 0 : dir > 0 ? 1 : n - 1);
export const step = (i: number, n: number, dir: 1 | -1) => (n ? (i + dir + n) % n : 0);
