import * as turf from "@turf/turf";
import type { Position } from "geojson";

// A millimetre, for the rounding in Turf's distances.
const SLACK_KM = 1e-6;

/**
 * Exactly Turf's pointToLineDistance in kilometres, or Infinity if that isn't
 * less than `below`. Turf measures every segment at length; this leaves out
 * those that can't be the nearest, going by how far their ends are.
 */
export function lineDistanceKm(point: Position, line: Position[], below = Infinity): number {
  const ends = line.map((position) => turf.distance(point, position));
  let closest = 0;
  for (let i = 1; i < ends.length; i++) if (ends[i] < ends[closest]) closest = i;
  let nearest = below;
  const measure = (i: number) => {
    // A place on the segment is at least this far, by the triangle inequality.
    const least = (ends[i - 1] + ends[i] - turf.distance(line[i - 1], line[i])) / 2;
    if (least - SLACK_KM >= nearest) return;
    const distance = turf.pointToLineDistance(point, turf.lineString([line[i - 1], line[i]]));
    if (distance < nearest) nearest = distance;
  };
  // Beside the closest end first: it rules most others out.
  if (closest > 0) measure(closest);
  if (closest + 1 < line.length) measure(closest + 1);
  for (let i = 1; i < line.length; i++) if (i !== closest && i !== closest + 1) measure(i);
  return nearest < below ? nearest : Infinity;
}
