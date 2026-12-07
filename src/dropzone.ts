// Where a dragged tab would land, from the pointer position (pure: tested without the app).
export type Zone = "left" | "right" | "top" | "bottom" | "center";
export type Rect = { left: number; top: number; width: number; height: number };

/** The zone of a pane under the pointer: edge zones are 30 % of the pane; the nearest edge wins in a corner. */
export function zoneOf(r: Rect, x: number, y: number, edge = 0.3): Zone {
  const fx = (x - r.left) / r.width, fy = (y - r.top) / r.height;
  const d: [Zone, number][] = [["left", fx], ["right", 1 - fx], ["top", fy], ["bottom", 1 - fy]];
  const [zone, dist] = d.reduce((a, b) => (b[1] < a[1] ? b : a));
  return dist >= edge ? "center" : zone;
}

/** The outer edge of the whole workspace (a `band`-px strip): the side, or null. */
export function rootEdge(r: Rect, x: number, y: number, band = 24): Exclude<Zone, "center"> | null {
  const d: [Exclude<Zone, "center">, number][] = [["left", x - r.left], ["right", r.left + r.width - x], ["top", y - r.top], ["bottom", r.top + r.height - y]];
  const [side, dist] = d.reduce((a, b) => (b[1] < a[1] ? b : a));
  return dist >= 0 && dist < band ? side : null;
}

/** The preview: half of the pane (centre = all of it); at the workspace edge, a 30 % strip over its full height/width. */
export function previewRect(zone: Zone, r: Rect, root = false): Rect {
  if (zone === "center") return r;
  const f = root ? 0.3 : 0.5;
  if (zone === "left") return { ...r, width: r.width * f };
  if (zone === "right") return { ...r, left: r.left + r.width * (1 - f), width: r.width * f };
  if (zone === "top") return { ...r, height: r.height * f };
  return { ...r, top: r.top + r.height * (1 - f), height: r.height * f };
}

/** split direction and whether the dragged surface goes first (left / top). */
export const splitFor = (zone: Exclude<Zone, "center">): { dir: "row" | "col"; first: boolean } =>
  ({ dir: zone === "left" || zone === "right" ? "row" : "col", first: zone === "left" || zone === "top" });

/** The window-edge snap band, except over a tab strip: a top-row pane's tab strip lies entirely inside the top band,
 *  so without this dropping on it always snapped to the window instead of reordering/moving the tab. */
export const edgeFor = (r: Rect, x: number, y: number, overTabStrip: boolean) => (overTabStrip ? null : rootEdge(r, x, y));
