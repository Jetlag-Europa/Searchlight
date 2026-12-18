import * as turf from "@turf/turf";
import type { Feature, LineString, Position } from "geojson";
import { describe, expect, it } from "vitest";

import { lineDistanceBound, pointToLineDistance } from "@/maps/geo-utils/lineDistance";
import { geometrySource, nearestLine } from "@/maps/questions/operators/geometry";

// A fixed sequence, so a failure can be replayed.
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

/** A wandering line of short segments, like a railway's, near Dublin. */
function wander(next: () => number, vertices: number): Position[] {
  let [lng, lat] = [-6.6 + next() * 0.6, 53.2 + next() * 0.4];
  const line: Position[] = [];
  for (let i = 0; i < vertices; i++) {
    line.push([lng, lat]);
    lng += (next() - 0.5) * 0.02;
    lat += (next() - 0.5) * 0.02;
  }
  return line;
}

const turfDistance = (point: Position, line: Position[]) =>
  turf.pointToLineDistance(turf.point(point), turf.lineString(line), { units: "kilometers" });

describe("pointToLineDistance", () => {
  it("gives Turf's distance, and never more than it within the bound", () => {
    const next = random(1);
    for (let n = 0; n < 200; n++) {
      const line = wander(next, 2 + Math.floor(next() * 60));
      // Points near the line, on its vertices and further off.
      const points: Position[] = [
        [-6.6 + next() * 0.8, 53.1 + next() * 0.6],
        line[Math.floor(next() * line.length)],
        [line[0][0] + 1e-9, line[0][1]],
      ];
      for (const point of points) {
        const exact = turfDistance(point, line);
        expect(pointToLineDistance(point, line)).toBe(exact);
        expect(pointToLineDistance(point, line, exact)).toBe(exact);
        // Over a smaller bound, it only has to be over the bound.
        if (exact > 0) {
          expect(pointToLineDistance(point, line, exact / 2)).toBeGreaterThan(exact / 2);
        }
        expect(lineDistanceBound(point, line)).toBeLessThanOrEqual(exact);
      }
    }
  });
});

describe("nearestLine", () => {
  /** The lines' first nearest, measured one by one as Turf would. */
  function slowNearest(lines: { source: Feature; line: Feature<LineString> }[], point: Position) {
    let nearest: Feature | undefined;
    let distance = Infinity;
    for (const { source, line } of lines) {
      const candidate = turf.pointToLineDistance(turf.point(point), line, { units: "kilometers" });
      if (candidate < distance) [nearest, distance] = [source, candidate];
    }
    return nearest;
  }

  it("finds the line Turf does, the first one on a tie", () => {
    const next = random(2);
    const features = Array.from({ length: 80 }, () => turf.lineString(wander(next, 40)));
    // Lines meeting at a junction: every point is equally near both
    // there, so the first must win.
    const junction = features[10].geometry.coordinates[5];
    features.push(turf.lineString([junction, [junction[0] + 0.01, junction[1] + 0.01]]));
    features.unshift(turf.lineString([[junction[0] - 0.01, junction[1] - 0.02], junction]));
    const source = geometrySource(
      { operator: "nearest-feature-match", source: { kind: "dataset", datasetId: "lines" } },
      { lines: { kind: "inline", features: turf.featureCollection(features) } },
      {},
    )!;
    const points: Position[] = [junction, [junction[0] + 0.003, junction[1] - 0.004]];
    for (let n = 0; n < 100; n++) points.push([-6.7 + next() * 1, 53.1 + next() * 0.7]);
    for (const point of points) {
      expect(nearestLine(source.lines, turf.point(point))).toBe(slowNearest(source.lines, point));
    }
  });
});
