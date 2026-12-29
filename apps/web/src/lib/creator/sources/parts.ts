import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { buildPlayAreaMask } from "@/lib/creator/geometry/mask";
import { sideOf } from "@/lib/creator/sources/areaShape";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";

type Shape = PlayAreaFeatureCollection["features"][number]["geometry"];

/** Outlines drawn again differ by a little less than this all along the border. */
const REDRAWN_KM = 0.1;
/** Asking for many small parts takes longer than asking for all at once. */
const MOST_PARTS = 5;

const parts = new WeakMap<PlayAreaFeatureCollection, readonly PlayAreaFeatureCollection[]>();

/** Areas that together cover this one, each with answers of its own. */
const partsOf = (area: PlayAreaFeatureCollection) => parts.get(area) ?? [area];

const m2Of = (areas: readonly PlayAreaFeatureCollection[]) =>
  areas.reduce((sum, area) => sum + sideOf(area) ** 2, 0);

/**
 * Notes that an area came from changing another one: the answers for that one are kept, so
 * that only what was added is asked for. Not when most of it is new, or most of the old gone.
 */
export function noteChange(before: PlayAreaFeatureCollection, area: PlayAreaFeatureCollection) {
  const known = partsOf(before);
  const size = m2Of([area]);
  if (m2Of(known) > 2 * size) return;
  const shapes = buildPlayAreaMask(area).features.map((f) => f.geometry);
  const old = known.flatMap((part) =>
    buildPlayAreaMask(part, REDRAWN_KM).features.map((f) => f.geometry),
  );
  const added = polygonDifference([
    { type: "MultiPolygon", coordinates: shapes.flatMap(polygonsOf) },
    ...old,
  ]);
  if (!added) {
    parts.set(area, known);
  } else if (known.length < MOST_PARTS && turf.area(added) < size / 2) {
    const geometry = added.geometry as Shape;
    const part = {
      type: "FeatureCollection",
      features: [{ type: "Feature", properties: null, geometry }],
    };
    parts.set(area, [
      ...known,
      buildPlayAreaMask(part as PlayAreaFeatureCollection, 1.5 * REDRAWN_KM),
    ]);
  }
}

const polygonsOf = (shape: Shape) =>
  shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;

/** What `load` finds in all parts of the area, without what several have. */
export async function fromParts<T>(
  area: PlayAreaFeatureCollection,
  load: (part: PlayAreaFeatureCollection) => Promise<readonly T[]>,
  keyOf: (item: T) => string,
): Promise<T[]> {
  const found = await Promise.all(partsOf(area).map(load));
  return [...new Map(found.flat().map((item) => [keyOf(item), item])).values()];
}
