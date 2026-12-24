import * as turf from "@turf/turf";
import type { Position } from "geojson";
import { expect, it } from "vitest";

import { lineDistanceKm } from "@/maps/geo-utils/lineDistance";

it("is Turf's distance to the bit, or Infinity when that isn't below the limit", () => {
  let seed = 3;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let run = 0; run < 300; run++) {
    const step = 10 ** (next() * 4 - 4);
    let [lng, lat] = [next() * 10, 40 + next() * 20];
    const line: Position[] = Array.from({ length: 2 + Math.floor(next() * 30) }, () => [
      (lng += (next() - 0.5) * step),
      (lat += (next() - 0.5) * step),
    ]);
    // A point on the line happens too.
    const point = run % 7 === 0 ? line[1] : [lng + (next() - 0.5) * step * 3, lat + next() * step];
    const expected = turf.pointToLineDistance(point, turf.lineString(line));
    expect(lineDistanceKm(point, line)).toBe(expected);
    expect(lineDistanceKm(point, line, expected)).toBe(Infinity);
    expect(lineDistanceKm(point, line, expected + 1e-9)).toBe(expected);
  }
});
