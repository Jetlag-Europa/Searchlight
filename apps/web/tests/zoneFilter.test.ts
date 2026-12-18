import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon, Position } from "geojson";
import { describe, expect, it } from "vitest";

import { calculateFilterZoneIndexes, pointInFeature } from "@/maps/geo-utils/zoneFilter";

type Region = Feature<Polygon | MultiPolygon>;

// A fixed sequence, so a failure can be replayed.
function random(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 2 ** 32;
    return seed / 2 ** 32;
  };
}

const polygonsOf = (geometry: Polygon | MultiPolygon): Position[][][] =>
  geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;

/**
 * The filter as it was written, testing every point with Turf and cutting
 * every ring: the faster one must decide every zone the same way.
 */
function reference(circles: Region[], regions: FeatureCollection<Polygon | MultiPolygon>[]) {
  const partInBox = (geometry: Polygon | MultiPolygon, box: BBox) => {
    const cut = (ring: Position[]) =>
      turf.bboxClip({ type: "Polygon", coordinates: [ring] }, box).geometry.coordinates[0] as
        | Position[]
        | undefined;
    const part: Position[][][] = [];
    for (const [outer, ...holes] of polygonsOf(geometry)) {
      const cutOuter = outer && cut(outer);
      if (!cutOuter) continue;
      part.push([cutOuter, ...holes.map(cut).filter((ring) => ring !== undefined)]);
    }
    return part;
  };
  const hasVertexOnEdge = (rings: Position[][], others: Position[][]) =>
    rings.some((ring) =>
      ring.some(([x, y]) =>
        others.some((other) =>
          other.slice(1).some(([x2, y2], i) => {
            const [x1, y1] = other[i];
            const [dx, dy] = [x2 - x1, y2 - y1];
            const length2 = dx * dx + dy * dy;
            const along = length2
              ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length2))
              : 0;
            return Math.hypot(x - (x1 + along * dx), y - (y1 + along * dy)) < 1e-10;
          }),
        ),
      ),
    );
  return circles.flatMap((circle, index) => {
    const box = turf.bbox(circle);
    const pad = Math.max(box[2] - box[0], box[3] - box[1]) * 0.05 || 1e-9;
    const around: BBox = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
    const onCircle = turf.coordAll(circle)[0];
    const circleRings = polygonsOf(circle.geometry).flat();
    const apart = (a: BBox, b: BBox) => a[0] > b[2] || a[2] < b[0] || a[1] > b[3] || a[3] < b[1];
    const survives = regions.every((region) =>
      region.features.some((feature) => {
        if (apart(box, turf.bbox(feature))) return false;
        if (turf.booleanPointInPolygon(onCircle, feature)) return true;
        const nearby = partInBox(feature.geometry, around);
        if (!nearby.length) return false;
        const touching =
          hasVertexOnEdge(circleRings, nearby.flat()) ||
          hasVertexOnEdge(nearby.flat(), circleRings);
        return turf.booleanIntersects(circle, touching ? feature : turf.multiPolygon(nearby));
      }),
    );
    return survives ? [index] : [];
  });
}

describe("calculateFilterZoneIndexes", () => {
  it("decides every zone as Turf's tests do, around large regions", () => {
    const next = random(3);
    const centre: Position = [4.4, 50.85];
    // A detailed region with a hole, and one of many small islands.
    const ring = turf.circle(centre, 30, { steps: 400 }).geometry.coordinates[0];
    const hole = turf.circle(centre, 8, { steps: 300 }).geometry.coordinates[0].slice().reverse();
    const holed = turf.polygon([ring, hole]);
    const islands = turf.multiPolygon(
      Array.from({ length: 40 }, () => {
        const at: Position = [centre[0] + (next() - 0.5) * 0.8, centre[1] + (next() - 0.5) * 0.5];
        return turf.circle(at, 1 + next() * 2, { steps: 80 }).geometry.coordinates;
      }),
    );
    const zone = (at: Position, km: number) => turf.circle(at, km, { steps: 32 });
    const zones: Region[] = Array.from({ length: 300 }, () =>
      zone([centre[0] + (next() - 0.5) * 1.2, centre[1] + (next() - 0.5) * 0.8], 0.5 + next() * 2),
    );
    const every = (step: number) => (_: unknown, i: number) => i % step === 0;
    // Zones whose first vertex lies on a region's vertex.
    for (const vertex of [...ring.filter(every(37)), ...hole.filter(every(41))]) {
      const shape = zone(centre, 0.4);
      const [x0, y0] = shape.geometry.coordinates[0][0];
      shape.geometry.coordinates[0] = shape.geometry.coordinates[0].map(([x, y]) => [
        x - x0 + vertex[0],
        y - y0 + vertex[1],
      ]);
      zones.push(shape);
    }
    for (const regions of [
      [turf.featureCollection([holed])],
      [turf.featureCollection([islands])],
      [turf.featureCollection([holed]), turf.featureCollection([islands])],
    ]) {
      const expected = reference(zones, regions);
      expect(expected.length).toBeGreaterThan(10);
      expect(expected.length).toBeLessThan(zones.length - 10);
      expect(calculateFilterZoneIndexes(zones, regions)).toEqual(expected);
    }
  });
});

describe("pointInFeature", () => {
  it("answers as turf.booleanPointInPolygon, on edges and vertices too", () => {
    const next = random(4);
    const centre: Position = [4.4, 50.85];
    const ring = turf.circle(centre, 30, { steps: 300 }).geometry.coordinates[0];
    const hole = turf.circle(centre, 8, { steps: 200 }).geometry.coordinates[0].slice().reverse();
    // Axis-aligned edges and vertices sharing a latitude, as a ray meets them.
    const square = turf.bboxPolygon([4.9, 50.7, 5.1, 50.9]).geometry.coordinates[0];
    const features: Region[] = [
      turf.polygon([ring, hole]),
      turf.multiPolygon([
        [ring, hole],
        [
          square.flatMap((p, i) =>
            i ? [[(p[0] + square[i - 1][0]) / 2, (p[1] + square[i - 1][1]) / 2], p] : [p],
          ),
        ],
      ]),
    ];
    const isInside = pointInFeature();
    for (const feature of features) {
      const points: Position[] = turf.coordAll(feature);
      for (let n = 0; n < 2000; n++) {
        points.push([centre[0] + (next() - 0.5) * 1.6, centre[1] + (next() - 0.5) * 0.8]);
      }
      // On the same latitude as a vertex, either side of it.
      for (const [x, y] of ring.filter((_, i) => i % 7 === 0)) {
        points.push([x - 0.01, y], [x + 0.01, y]);
      }
      for (const point of points) {
        expect(isInside(point, feature)).toBe(turf.booleanPointInPolygon(point, feature));
      }
    }
  });
});
