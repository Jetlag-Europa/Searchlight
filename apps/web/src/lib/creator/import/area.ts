import type { PlayAreaFeatureCollection, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { polygonsOf, type Shape } from "@/lib/creator/geometry/shapes";
import { cleanPolygon } from "@/lib/creator/playArea";
import { polygonDifference, polygonUnion } from "@/maps/geo-utils/polygonOps";

const rounded = (shape: Shape) =>
  turf.truncate(turf.feature(shape), { precision: 6 }).geometry as Shape;

const areaFrom = (geometry: Shape, name: string): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", geometry, properties: { name } }],
});

const ringShape = (ring: Position[]): Shape => ({ type: "Polygon", coordinates: [ring] });

/** What the borders enclose, however they cross or touch each other or themselves. */
function enclosedBy(shape: Shape): Shape[] {
  return polygonsOf(shape).flatMap(([outer, ...holes]) => {
    const inside = polygonDifference([outer, ...holes].map(ringShape));
    return inside ? [inside.geometry as Shape] : [];
  });
}

/** The play area that several shapes make up; null when they enclose nothing. */
export function playAreaFrom(
  shapes: readonly Shape[],
  name = "Play Area",
): PlayAreaFeatureCollection | null {
  const union = polygonUnion(shapes.flatMap(enclosedBy));
  const clean = union && cleanPolygon(union.geometry);
  if (!clean) return null;
  // Where a border crosses itself, it can leave specks.
  const parts = polygonsOf(clean).filter((rings) => turf.area(turf.polygon(rings)) >= 1);
  if (!parts.length) return null;
  const geometry: Shape =
    parts.length === 1
      ? { type: "Polygon", coordinates: parts[0] }
      : { type: "MultiPolygon", coordinates: parts };
  return areaFrom(geometry, name);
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
  return around ? areaFrom(rounded(around.geometry as Shape), name) : null;
}
