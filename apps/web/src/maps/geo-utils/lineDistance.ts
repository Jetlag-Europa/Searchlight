import * as turf from "@turf/turf";
import type { Position } from "geojson";

// A millimetre, for the rounding in Turf's distances.
const SLACK_KM = 1e-6;

/**
 * Turf's pointToLineDistance in kilometres. Turf measures every segment at
 * length; this leaves out those too far away to be the nearest, and returns
 * Infinity if that is all of them because none is nearer than `below`.
 */
export function lineDistanceKm(point: Position, line: Position[], below = Infinity): number {
  const ends = line.map((position) => turf.distance(point, position));
  const reach = ends.reduce((least, distance) => Math.min(least, distance), below) + SLACK_KM;
  let nearest = Infinity;
  for (let i = 1; i < line.length; i++) {
    // By the triangle inequality, the whole segment is at least this far away.
    const least = (ends[i - 1] + ends[i] - turf.distance(line[i - 1], line[i])) / 2;
    if (least > reach) continue;
    const segment = turf.lineString([line[i - 1], line[i]]);
    nearest = Math.min(nearest, turf.pointToLineDistance(point, segment));
  }
  return nearest;
}
