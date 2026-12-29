import * as turf from "@turf/turf";

import type { Shape } from "@/lib/creator/geometry/shapes";
import type { Place } from "@/lib/creator/state/doc";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

/** Gives the ground that several regions in use claim to the first of them. Rejects when one would vanish. */
export async function withoutOverlaps(items: readonly Place[]): Promise<Place[]> {
  const used = items.filter((p) => p.enabled);
  const cleaned = await requestGeometry({
    kind: "removeRegionOverlaps",
    regions: used.map((p) => turf.feature(p.geometry as Shape)),
  });
  const shapes = new Map(used.map((p, i) => [p.uid, cleaned[i].geometry as Shape]));
  return items.map((p) => ({ ...p, geometry: shapes.get(p.uid) ?? p.geometry }));
}
