import type { Position } from "@searchlight/shared";

import { METERS_PER_DEGREE, posEqual, round6 } from "@/lib/creator/geometry/positions";

/** The first of the points between two others that is furthest from the line between them. */
function furthestBetween(
  coords: readonly Position[],
  first: number,
  last: number,
): { index: number; meters: number } {
  const start = coords[first];
  const end = coords[last];
  const perLng = Math.cos(((start[1] + end[1]) / 2) * (Math.PI / 180)) * METERS_PER_DEGREE;
  const dx = (end[0] - start[0]) * perLng;
  const dy = (end[1] - start[1]) * METERS_PER_DEGREE;
  const lenSq = dx * dx + dy * dy;
  let index = -1;
  let furthestSq = -1;
  for (let i = first + 1; i < last; i++) {
    const px = (coords[i][0] - start[0]) * perLng;
    const py = (coords[i][1] - start[1]) * METERS_PER_DEGREE;
    const t = lenSq && Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
    const distanceSq = (px - t * dx) ** 2 + (py - t * dy) ** 2;
    if (distanceSq > furthestSq) {
      furthestSq = distanceSq;
      index = i;
    }
  }
  return { index, meters: Math.sqrt(furthestSq) };
}

function simplifyOpenPathMeters(coords: readonly Position[], toleranceMeters: number): Position[] {
  if (toleranceMeters <= 0 || coords.length <= 2) {
    return coords.map(([lng, lat]) => [round6(lng), round6(lat)]);
  }

  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;
  const stack: [number, number][] = [[0, coords.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    const { index, meters } = furthestBetween(coords, start, end);
    if (index !== -1 && meters > toleranceMeters) {
      keep[index] = 1;
      stack.push([start, index], [index, end]);
    }
  }

  const out: Position[] = [];
  for (let i = 0; i < coords.length; i++) {
    if (!keep[i]) continue;
    const p: Position = [round6(coords[i][0]), round6(coords[i][1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) {
      out.push(p);
    }
  }
  return out;
}

/**
 * Iterative Douglas-Peucker simplification in meters that ALWAYS keeps the
 * first and last vertex pinned. Because neighbouring OSM boundary relations
 * share identical way IDs, simplifying each unique way with pinned endpoints
 * before ring assembly guarantees shared borders stay topology-aligned.
 * For already-closed ways, splits at the farthest vertex before simplifying
 * and falls back to the unsimplified ring if simplification would collapse it.
 */
export function simplifyPathMeters(
  coords: readonly Position[],
  toleranceMeters: number,
): Position[] {
  const rounded: Position[] = coords.map(([lng, lat]) => [round6(lng), round6(lat)]);
  if (toleranceMeters <= 0 || rounded.length <= 2) return rounded;

  const isClosed = rounded.length >= 4 && posEqual(rounded[0], rounded[rounded.length - 1]);
  if (isClosed) {
    const { index: splitIdx } = furthestBetween(rounded, 0, rounded.length - 1);
    if (splitIdx <= 0) return rounded;
    const firstHalf = simplifyOpenPathMeters(rounded.slice(0, splitIdx + 1), toleranceMeters);
    const secondHalf = simplifyOpenPathMeters(rounded.slice(splitIdx), toleranceMeters);
    const merged = [...firstHalf, ...secondHalf.slice(1)];
    if (merged.length >= 4 && posEqual(merged[0], merged[merged.length - 1])) {
      return merged;
    }
    // Never collapse a valid closed ring into < 4 vertices.
    return rounded;
  }

  return simplifyOpenPathMeters(rounded, toleranceMeters);
}
