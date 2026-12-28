import type { BBox, MultiPolygon, Polygon, Position } from "geojson";
import { orient2d } from "robust-predicates";

const RUN = 32;

/** A ring with the box of every RUN of its edges, to pass over those far from a place. */
export interface RingRuns {
  ring: Position[];
  bbox: BBox;
  runs: BBox[];
}

export function ringBbox(ring: Position[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

export function ringRuns(ring: Position[]): RingRuns {
  const runs: BBox[] = [];
  for (let start = 0; start < ring.length - 1; start += RUN) {
    runs.push(ringBbox(ring.slice(start, start + RUN + 1)));
  }
  return { ring, bbox: ringBbox(ring), runs };
}

/**
 * turf.booleanPointInPolygon for asking about many points, with a polygon's
 * rings: a point on an edge is inside. Only looks at edges that may be level
 * with the point and not east of it, as the others never count.
 */
export function pointInRings(point: Position, rings: RingRuns[]): boolean {
  const x = point[0];
  const y = point[1];
  let inside = false;
  for (const { ring, runs } of rings) {
    for (let run = 0; run < runs.length; run++) {
      const box = runs[run];
      if (y < box[1] || y > box[3] || x < box[0]) continue;
      const end = Math.min((run + 1) * RUN, ring.length - 1);
      for (let i = run * RUN; i < end; i++) {
        const u1 = ring[i][0] - x;
        const v1 = ring[i][1] - y;
        const u2 = ring[i + 1][0] - x;
        const v2 = ring[i + 1][1] - y;
        if ((v1 < 0 && v2 < 0) || (v1 > 0 && v2 > 0)) continue;
        if (v1 === 0 && v2 === 0) {
          if ((u1 <= 0 && u2 >= 0) || (u2 <= 0 && u1 >= 0)) return true;
          continue;
        }
        const side = orient2d(u1, u2, v1, v2, 0, 0);
        if (side === 0) return true;
        if (side > 0 ? v2 > 0 && v1 <= 0 : v2 <= 0 && v1 > 0) inside = !inside;
      }
    }
  }
  return inside;
}

const areas = new WeakMap<object, RingRuns[][]>();

/** The same for a whole area. Areas are never changed in place. */
export function pointInArea(point: Position, area: Polygon | MultiPolygon): boolean {
  let polygons = areas.get(area);
  if (!polygons) {
    const all = area.type === "Polygon" ? [area.coordinates] : area.coordinates;
    polygons = all.map((rings) => rings.map(ringRuns));
    areas.set(area, polygons);
  }
  return polygons.some((rings) => pointInRings(point, rings));
}
