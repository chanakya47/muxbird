// Token usage → an estimated cost, from the user-editable price table (usage.prices in muxbird.json). Pure (no DOM,
// no Tauri), so it runs under node: src/usage.test.ts.

export type Tokens = { input: number; output: number; cacheWrite: number; cacheWrite1h: number; cacheRead: number };
export type Usage = { file: string; byModel: Record<string, Tokens> };
/** $ per million tokens. */
export type Price = { input: number; output: number; cacheWrite: number; cacheWrite1h: number; cacheRead: number };

export const total = (t: Tokens) => t.input + t.output + t.cacheWrite + t.cacheWrite1h + t.cacheRead;

/** The price for a model id: an exact key, else the longest key the id starts with (then "-" or the end), so
 *  "claude-sonnet-5-5-20261101" uses "claude-sonnet-5-5" and never "claude-sonnet-5". */
export function priceFor(model: string, prices: Record<string, Price>): Price | null {
  if (prices[model]) return prices[model];
  let best: string | null = null;
  for (const k of Object.keys(prices)) {
    if (model.startsWith(k) && model[k.length] === "-" && (!best || k.length > best.length)) best = k;
  }
  return best ? prices[best] : null;
}

export type UsageSum = { tokens: number; cost: number; unpriced: string[] };

/** Totals over one or more usages; models without a price add tokens but no cost (listed in `unpriced`). */
export function sumUsage(usages: (Usage | null | undefined)[], prices: Record<string, Price>): UsageSum {
  const out: UsageSum = { tokens: 0, cost: 0, unpriced: [] };
  for (const u of usages) {
    if (!u) continue;
    for (const [model, t] of Object.entries(u.byModel)) {
      out.tokens += total(t);
      const p = priceFor(model, prices);
      if (!p) {
        if (!out.unpriced.includes(model)) out.unpriced.push(model);
        continue;
      }
      out.cost += (t.input * p.input + t.output * p.output + t.cacheWrite * p.cacheWrite + t.cacheWrite1h * p.cacheWrite1h + t.cacheRead * p.cacheRead) / 1e6;
    }
  }
  return out;
}

const k = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** "182k tok · ~$1.40" (cost is an estimate at API list prices; left out when no model had a price). */
export function usageLabel(s: UsageSum): string {
  if (!s.tokens) return "";
  const priced = s.unpriced.length === 0 || s.cost > 0;
  return `${k(s.tokens)} tok${priced ? ` · ~$${s.cost < 10 ? s.cost.toFixed(2) : s.cost.toFixed(0)}` : ""}`;
}

/** The tooltip / navigator text that says what the number is. */
export function usageNote(s: UsageSum): string {
  const parts = ["estimate at API list prices (usage.prices in muxbird.json); subscriptions are billed differently"];
  if (s.unpriced.length) parts.push(`no price for ${s.unpriced.join(", ")}: add it in usage.prices`);
  return parts.join(" · ");
}
