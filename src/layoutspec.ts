// The layout presets as data (pure: tested without the app).
import type { Split } from "./panes";

export type Spec = "slot" | { dir: Split["dir"]; a: Spec; b: Spec };
const row = (a: Spec, b: Spec): Spec => ({ dir: "row", a, b });
const col = (a: Spec, b: Spec): Spec => ({ dir: "col", a, b });

export const LAYOUTS: { id: string; title: string; spec: Spec }[] = [
  { id: "side-by-side", title: "2 side by side", spec: row("slot", "slot") },
  { id: "stacked", title: "2 stacked", spec: col("slot", "slot") },
  { id: "one-two", title: "1 + 2", spec: row("slot", col("slot", "slot")) },
  { id: "two-one", title: "2 + 1", spec: row(col("slot", "slot"), "slot") },
  { id: "grid", title: "2 × 2 grid", spec: col(row("slot", "slot"), row("slot", "slot")) },
  { id: "columns", title: "3 columns", spec: row("slot", row("slot", "slot")) },
];

export const layoutById = (id: string) => LAYOUTS.find((l) => l.id === id);
export const slotCount = (s: Spec): number => (s === "slot" ? 1 : slotCount(s.a) + slotCount(s.b));

/** Which existing surface (by index) fills slot i, or null = a new terminal. Extras (index ≥ slots) go to the last slot. */
export const fill = (existing: number, slots: number): (number | null)[] => Array.from({ length: slots }, (_, i) => (i < existing ? i : null));

