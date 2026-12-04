// Fuzzy matching for the command palette. Pure; self-check: node src/fuzzy.test.ts
// Tiers: the text starts with the query > every query word starts a word of the text (in order)
// > the query's letters appear in order anywhere. Shorter texts rank higher within a tier.

export function fuzzyScore(query: string, text: string): number | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  const t = text.toLowerCase();
  if (!q) return 0;
  if (t.startsWith(q)) return 3000 - t.length;
  const words = t.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  let w = 0;
  const wordStarts = q.split(" ").every((part) => {
    while (w < words.length && !words[w].startsWith(part)) w++;
    return w++ < words.length;
  });
  if (wordStarts) return 2000 - t.length;
  const letters = q.replace(/ /g, "");
  let i = 0;
  for (const c of t) if (c === letters[i]) i++;
  return i === letters.length ? 1000 - t.length : null;
}

/** Items that match, best first; ties keep their original order. */
export function fuzzyFilter<T>(query: string, items: T[], text: (item: T) => string): T[] {
  return items
    .map((item) => ({ item, score: fuzzyScore(query, text(item)) }))
    .filter((x) => x.score !== null)
    .sort((a, b) => b.score! - a.score!)
    .map((x) => x.item);
}
