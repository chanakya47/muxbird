// Layout presets: arrange the workspace's surfaces into slots. Existing surfaces keep running (they are moved, not
// recreated), empty slots get a new terminal, nothing is closed: surfaces beyond the slots stay as tabs in the last one.
import { allPanes, allSurfaces, equalize } from "./panes";
import { layoutById, slotCount, fill, type Spec } from "./layoutspec";
import { activeWorkspace, moveSurfaceTo, render as renderWs, splitAt, splitWithSurface, type Workspace } from "./workspaces";

export async function applyLayout(id: string, ws: Workspace | undefined = activeWorkspace()) {
  const layout = layoutById(id);
  if (!ws || !layout) throw new Error(`no layout called "${id}"`);
  const slots = slotCount(layout.spec);
  // 1. everything into the first pane (moved, so shells keep running)
  const first = allPanes(ws.root)[0];
  for (const s of allSurfaces(ws.root)) if (!first.surfaces.includes(s)) moveSurfaceTo(s.id, first, first.surfaces.length);
  const surfaces = [...first.surfaces];
  const plan = fill(surfaces.length, slots);
  const panes: string[] = [];
  // 2. split slot by slot (depth first); a slot with an existing surface takes it out of the first pane
  const build = async (spec: Spec, paneId: string, at: number) => {
    if (spec === "slot") { panes[at] = paneId; return; }
    const countA = slotCount(spec.a);
    const j = at + countA; // the first slot of the second half
    const idx = plan[j];
    let newId: string;
    if (idx !== null) {
      const sid = surfaces[idx].id;
      if (!splitWithSurface(sid, paneId, spec.dir, false)) throw new Error("layout: could not place a surface");
      newId = allPanes(ws.root).find((p) => p.surfaces.some((s) => s.id === sid))!.id;
    } else {
      newId = (await splitAt(ws, paneId, spec.dir)).pane.id;
    }
    await build(spec.a, paneId, at);
    await build(spec.b, newId, j);
  };
  await build(layout.spec, first.id, 0);
  // 3. surfaces beyond the slots stay together as tabs in the last slot
  const last = allPanes(ws.root).find((p) => p.id === panes[slots - 1]);
  if (last) for (const s of surfaces.slice(slots)) moveSurfaceTo(s.id, last, last.surfaces.length);
  equalize(ws.root);
  renderWs(ws);
}
