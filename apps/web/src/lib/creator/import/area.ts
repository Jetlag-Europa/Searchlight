import type { PlayAreaFeatureCollection, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import type { Shape } from "@/lib/creator/geometry/shapes";
import { polygonUnion } from "@/maps/geo-utils/polygonOps";

const rounded = (shape: Shape) =>
  turf.truncate(turf.feature(shape), { precision: 6 }).geometry as Shape;

const areaFrom = (shapes: readonly Shape[], name: string): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: shapes.map((geometry) => ({ type: "Feature", geometry, properties: { name } })),
});

/** Looking for borders that cross themselves takes too long on longer ones. */
const MOST_CHECKED_CORNERS = 2000;

/** Whether it encloses anything, without crossing itself. */
function isSound(shape: Shape): boolean {
  const polygons = shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
  return polygons.every((rings) => {
    const polygon = turf.polygon(rings);
    const corners = rings.reduce((sum, ring) => sum + ring.length, 0);
    const crosses = corners <= MOST_CHECKED_CORNERS && turf.kinks(polygon).features.length > 0;
    return !crosses && turf.area(polygon) >= 1;
  });
}

/** The play area that several shapes make up; null when none of them can be one. */
export function playAreaFrom(
  shapes: readonly Shape[],
  name = "Play Area",
): PlayAreaFeatureCollection | null {
  const sound = shapes.filter(isSound);
  if (sound.length < 2) return sound.length ? areaFrom(sound, name) : null;
  try {
    const union = polygonUnion(sound);
    if (union) return areaFrom([rounded(union.geometry as Shape)], name);
  } catch {
    // Some borders can't be joined; side by side they are the same area.
  }
  return areaFrom(sound, name);
}

/** A play area around all places, with some room to the outermost ones. */
export function buildSurroundingPlayArea(
  spots: readonly Position[],
  marginKm: number,
  name = "Play Area",
): PlayAreaFeatureCollection | null {
  if (!spots.length) return null;
  // One or two places, or all of them in a line, have no hull.
  const middle =
    turf.convex(turf.featureCollection(spots.map((p) => turf.point(p)))) ??
    (spots.length === 1 ? turf.point(spots[0]) : turf.lineString([...spots]));
  const around = turf.buffer(middle, marginKm, { units: "kilometers", steps: 16 });
  return around ? areaFrom([rounded(around.geometry as Shape)], name) : null;
}
