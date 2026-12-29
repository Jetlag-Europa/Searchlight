import type { GeoJsonGeometry, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { isShape, type Shape } from "@/lib/creator/geometry/shapes";
import type { ImportedRawFeature } from "@/lib/creator/import/parsed";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

const ringsOf = (g: GeoJsonGeometry): Position[][] => {
  switch (g.type) {
    case "LineString":
      return [g.coordinates];
    case "MultiLineString":
    case "Polygon":
      return g.coordinates;
    case "MultiPolygon":
      return g.coordinates.flat();
    default:
      return [];
  }
};

const isClosed = (ring: Position[]) => ring.length > 3 && ring[0].join() === ring.at(-1)!.join();

/** The area a feature encloses, also when it is only drawn as an outline; null when it isn't closed. */
export function enclosedArea({ geometry }: ImportedRawFeature): Shape | null {
  if (isShape(geometry)) return geometry;
  const rings = ringsOf(geometry);
  if (!rings.length || !rings.every(isClosed)) return null;
  const within = (ring: Position[], other: Position[]) =>
    ring !== other && pointInArea(ring[0], { type: "Polygon", coordinates: [other] });
  // An island in a lake is an area again: how many rings are around one tells what it is.
  const nested = rings.map((ring) => ({
    ring,
    depth: rings.filter((other) => within(ring, other)).length,
  }));
  return {
    type: "MultiPolygon",
    coordinates: nested
      .filter(({ depth }) => depth % 2 === 0)
      .map((outer) => [
        outer.ring,
        ...nested
          .filter((r) => r.depth === outer.depth + 1 && within(r.ring, outer.ring))
          .map((r) => r.ring),
      ]),
  };
}

export interface Circle {
  center: Position;
  meters: number;
}

/** The circle a shape was drawn as; null when it isn't round. */
export function circleOf(feature: ImportedRawFeature): Circle | null {
  const rings = ringsOf(feature.geometry);
  if (rings.length !== 1 || rings[0].length < 9 || !isClosed(rings[0])) return null;
  const corners = rings[0].slice(1);
  const center = [0, 1].map(
    (axis) => corners.reduce((sum, p) => sum + p[axis], 0) / corners.length,
  ) as Position;
  const reach = corners.map((p) => turf.distance(center, p, { units: "meters" }));
  const [least, most] = [Math.min(...reach), Math.max(...reach)];
  if (most > least * 1.1) return null;
  const given = Number(feature.attributes?.radius_m);
  // Corners lie a little off the true circle: 399.7 m was drawn as 400 m.
  return { center, meters: given > 0 ? given : Math.round(most / 10) * 10 };
}
