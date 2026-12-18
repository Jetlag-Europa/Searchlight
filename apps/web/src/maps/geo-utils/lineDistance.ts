import * as turf from "@turf/turf";
import type { Position } from "geojson";

const RADIANS = Math.PI / 180;

/** The great-circle angle between two positions, in radians. */
function angle([lon1, lat1]: Position, [lon2, lat2]: Position): number {
  const dLat = (lat2 - lat1) * RADIANS;
  const dLon = (lon2 - lon1) * RADIANS;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.sin(dLon / 2) ** 2 * Math.cos(lat1 * RADIANS) * Math.cos(lat2 * RADIANS);
  return 2 * Math.asin(Math.min(1, Math.sqrt(h)));
}

// The bounds below hold for exact arithmetic. Shaving them by far more than
// rounding can move them keeps them below Turf's own results.
const shave = (radians: number) => radians * (1 - 1e-9) - 1e-12;

/** What a line's bounds are worked out from, kept per line. */
interface PreparedLine {
  /** Each segment's length. */
  lengths: number[];
  /** A point with every point of the line within `radius` of it. */
  centre: Position;
  radius: number;
}

const prepared = new WeakMap<Position[], PreparedLine>();

function prepare(coordinates: Position[]): PreparedLine {
  let line = prepared.get(coordinates);
  if (line) return line;
  const lengths: number[] = [];
  let longest = 0;
  for (let i = 1; i < coordinates.length; i++) {
    lengths.push(angle(coordinates[i - 1], coordinates[i]));
    longest = Math.max(longest, lengths[i - 1]);
  }
  // Every point of a segment is within half its length of one of its ends.
  const centre = coordinates[0] ?? [0, 0];
  let radius = longest / 2;
  for (const vertex of coordinates) radius = Math.max(radius, angle(centre, vertex) + longest / 2);
  line = { lengths, centre, radius };
  prepared.set(coordinates, line);
  return line;
}

/**
 * No point of the line is nearer `point` than this many kilometres: a cheap
 * test of whether it is worth measuring.
 */
export const lineDistanceBound = (point: Position, coordinates: Position[]): number => {
  const { centre, radius } = prepare(coordinates);
  return turf.radiansToLength(shave(angle(point, centre) - radius), "kilometers");
};

/** Turf's distance in degrees, as pointToLineDistance measures a segment. */
const segmentDistance = (point: Position, a: Position, b: Position): number =>
  turf.nearestPointOnLine(turf.lineString([a, b]).geometry, point, { units: "degrees" }).properties
    .dist;

/**
 * turf.pointToLineDistance(point, line, { units: "kilometers" }), the same
 * number, when it is at most `within` kilometres. Otherwise some number over
 * `within`. Turf measures every segment; this skips those that cannot come
 * nearer than the nearest so far, by the triangle inequality: every point of
 * a segment lies within half its length of one of its ends.
 */
export function pointToLineDistance(
  point: Position,
  coordinates: Position[],
  within = Infinity,
): number {
  if (coordinates.length < 2) return Infinity;
  const { lengths } = prepare(coordinates);
  // In degrees, as Turf compares them, and in radians for the bounds.
  let nearest = Infinity;
  let limit = within === Infinity ? Infinity : turf.lengthToDegrees(within, "kilometers");
  let toStart = angle(point, coordinates[0]);
  for (let i = 1; i < coordinates.length; i++) {
    const toEnd = angle(point, coordinates[i]);
    const bound = shave(Math.min(toStart, toEnd) - lengths[i - 1] / 2) / RADIANS;
    toStart = toEnd;
    if (bound > limit) continue;
    const distance = segmentDistance(point, coordinates[i - 1], coordinates[i]);
    if (distance < nearest) {
      nearest = distance;
      limit = Math.min(limit, distance);
    }
  }
  return turf.convertLength(nearest, "degrees", "kilometers");
}
