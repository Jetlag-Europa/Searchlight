import { dispatchWithUndo } from "@/components/creator/notify";
import type { Tip } from "@/lib/creator/readiness";
import { $doc, $ui, dispatch, select } from "@/lib/creator/state/store";

export function applyFix({ label, action, done }: NonNullable<Tip["fix"]>): void {
  $ui.setKey("highlight", null);
  if (typeof action === "function") action();
  else if (done) dispatchWithUndo(action, done);
  else dispatch(action, { label });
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
