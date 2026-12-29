import { $naming } from "@/components/creator/map/mapState";
import { dispatchWithUndo } from "@/components/creator/notify";
import type { Fix, Tip } from "@/lib/creator/checks/tip";
import { markFixed } from "@/lib/creator/readiness";
import { $doc, $ui, dispatch, select } from "@/lib/creator/state/store";

export async function applyFix(id: string, { label, action, done }: Fix): Promise<void> {
  $ui.setKey("highlight", null);
  const change = typeof action === "function" ? await action() : action;
  if (!change) return;
  if (done) dispatchWithUndo(change, done);
  else dispatch(change, { label });
  markFixed(id);
}

/** Opens the first of the pins with its name to type. */
export function nameOnMap({ layerId, uids }: NonNullable<Tip["shows"]>): void {
  showOnMap({ layerId, uids: uids.slice(0, 1) });
  // Once the tips have closed, which gives the focus back to their button.
  setTimeout(() => $naming.set({}), 50);
}

/** Selects what the tip is about and moves the map there. */
export function showOnMap({ layerId, uids }: NonNullable<Tip["shows"]>): void {
  const doc = $doc.get();
  const chosen = new Set(uids);
  const layer = doc.layers.find((l) => l.id === layerId);
  const points = layer
    ? layer.items.flatMap((p) =>
        chosen.has(p.uid) && p.geometry.type === "Point" ? [p.geometry.coordinates] : [],
      )
    : doc.stations.flatMap((s) => (chosen.has(s.uid) ? [[s.lng, s.lat]] : []));
  select(layerId ? { places: { [layerId]: uids } } : { stations: uids });
  if ($ui.get().sheet === "full") $ui.setKey("sheet", "half");
  if (!points.length) return;
  const lngs = points.map(([lng]) => lng);
  const lats = points.map(([, lat]) => lat);
  $ui.setKey(
    "fit",
    points.length === 1
      ? { at: [lngs[0], lats[0]] }
      : { bounds: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)] },
  );
}
