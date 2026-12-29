import type { MultiPolygonGeometry, PolygonGeometry, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { posEqual, round6 } from "@/lib/creator/geometry/positions";
import { positionIds } from "@/lib/positionIds";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/**
 * Splits a self-touching (figure-8) closed ring into simple closed sub-rings
 * whenever an interior vertex is visited more than once.
 */
function splitSelfTouchingRing(ring: Position[]): Position[][] {
  const simple: Position[][] = [];
  const queue: Position[][] = [ring];
  const idOf = positionIds();
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.length < 4 || !posEqual(cur[0], cur[cur.length - 1])) continue;
    const seen = new Map<number, number>();
    let splitAt: [number, number] | null = null;
    // Check indices 0 .. cur.length - 2 (the last vertex intentionally repeats index 0)
    for (let i = 0; i < cur.length - 1; i++) {
      const key = idOf(cur[i]);
      const prev = seen.get(key);
      if (prev !== undefined) {
        splitAt = [prev, i];
        break;
      }
      seen.set(key, i);
    }
    if (!splitAt) {
      simple.push(cur);
      continue;
    }
    const [a, b] = splitAt;
    const loop1 = [...cur.slice(a, b + 1)];
    const loop2 = [...cur.slice(0, a), ...cur.slice(b)];
    if (loop1.length >= 4) queue.push(loop1);
    if (loop2.length >= 4) queue.push(loop2);
  }
  return simple;
}

/**
 * Stitches open way segments end-to-end into closed polygon rings.
 * Handles ways ordered in either direction, already-closed rings, and
 * figure-8 rings touching at a shared corner.
 */
export function stitchWaysToRings(ways: readonly Position[][]): Position[][] {
  const open: Position[][] = [];
  const rings: Position[][] = [];
  const isClosed = (path: Position[]) =>
    path.length >= 4 && posEqual(path[0], path[path.length - 1]);
  // The open ways that end at each position, in order.
  const idOf = positionIds();
  const waysAt: number[][] = [];

  for (const way of ways) {
    if (way.length < 2) continue;
    if (isClosed(way)) {
      rings.push(...splitSelfTouchingRing(way));
      continue;
    }
    for (const id of new Set([idOf(way[0]), idOf(way[way.length - 1])])) {
      (waysAt[id] ??= []).push(open.length);
    }
    open.push(way);
  }

  const used = new Set<number>();
  const firstUnusedAt = (position: Position): number =>
    waysAt[idOf(position)].find((way) => !used.has(way)) ?? Infinity;
  for (let first = 0; first < open.length; first++) {
    if (used.has(first)) continue;
    used.add(first);
    let current = open[first];
    while (!isClosed(current)) {
      const head = current[0];
      const tail = current[current.length - 1];
      const next = Math.min(firstUnusedAt(tail), firstUnusedAt(head));
      if (next === Infinity) break;
      used.add(next);
      const way = open[next];
      if (posEqual(way[0], tail)) current = [...current, ...way.slice(1)];
      else if (posEqual(way[way.length - 1], tail)) {
        current = [...current, ...way.slice(0, -1).reverse()];
      } else if (posEqual(way[way.length - 1], head)) current = [...way.slice(0, -1), ...current];
      else current = [...way.slice(1).reverse(), ...current];
    }
    if (isClosed(current)) rings.push(...splitSelfTouchingRing(current));
  }

  return rings;
}

/** The shape whose border is made of these pieces, as OpenStreetMap maps regions; null when it isn't closed. */
export function shapeFromWays(
  ways: readonly { role: string; geometry?: { lat: number; lon: number }[] }[],
): PolygonGeometry | MultiPolygonGeometry | null {
  const ringsOf = (...roles: string[]) =>
    stitchWaysToRings(
      ways.flatMap(({ role, geometry }) =>
        geometry && roles.includes(role)
          ? [geometry.map(({ lat, lon }): Position => [round6(lon), round6(lat)])]
          : [],
      ),
    );
  // The smallest first, as an island in a lake can have a lake of its own.
  const polygons = ringsOf("outer", "")
    .map((ring) => ({ rings: [ring], area: turf.area(turf.polygon([ring])) }))
    .sort((a, b) => a.area - b.area);
  if (polygons.length === 0) return null;
  for (const hole of ringsOf("inner")) {
    polygons
      .find(({ rings }) => pointInArea(hole[0], { type: "Polygon", coordinates: [rings[0]] }))
      ?.rings.push(hole);
  }
  return polygons.length === 1
    ? { type: "Polygon", coordinates: polygons[0].rings }
    : { type: "MultiPolygon", coordinates: polygons.map((p) => p.rings) };
}
