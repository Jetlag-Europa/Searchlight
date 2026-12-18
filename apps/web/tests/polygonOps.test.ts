import * as turf from "@turf/turf";
import type { Polygon } from "geojson";
import { describe, expect, it } from "vitest";

import { polygonDifference, polygonIntersect, polygonUnion } from "@/maps/geo-utils/polygonOps";

/** A square around [x, y], clockwise if asked (GeoJSON runs outer rings counterclockwise). */
const square = (x: number, y: number, size: number, clockwise = false) => {
  const ring = [
    [x - size, y - size],
    [x + size, y - size],
    [x + size, y + size],
    [x - size, y + size],
    [x - size, y - size],
  ];
  return clockwise ? ring.reverse() : ring;
};

describe("polygon operations", () => {
  it("keep game data's vertices exactly and run rings as GeoJSON does", () => {
    const a = turf.polygon([square(4.1234567, 50.7654321, 0.1, true)]);
    const b = turf.polygon([square(4.2234567, 50.7654321, 0.1)]);
    const union = polygonUnion([a, b])!;
    expect(turf.area(union)).toBeCloseTo(turf.area(a) * 1.5, -2);
    const corners = (union.geometry as Polygon).coordinates[0];
    expect(corners).toContainEqual([4.0234567, 50.6654321]);
    expect(corners).toContainEqual([4.3234567, 50.8654321]);
    expect(turf.booleanClockwise(corners)).toBe(false);
  });

  it("cut holes out and keep islands inside them", () => {
    const frame = polygonDifference([
      turf.polygon([square(0, 0, 3)]),
      turf.polygon([square(0, 0, 2)]),
    ])!;
    const island = turf.polygon([square(0, 0, 1)]);
    const both = polygonUnion([frame, island])!;
    expect(both.geometry.type).toBe("MultiPolygon");
    expect(turf.booleanPointInPolygon([0, 0], both)).toBe(true);
    expect(turf.booleanPointInPolygon([1.5, 0], both)).toBe(false);
    expect(turf.booleanPointInPolygon([2.5, 0], both)).toBe(true);
    const middle = polygonIntersect([both, turf.polygon([square(0, 0, 1.5)])])!;
    expect(turf.bbox(middle)).toEqual(turf.bbox(island));
    expect(turf.area(middle)).toBeCloseTo(turf.area(island), 0);
  });

  it("intersect any number of regions, null when they share nothing", () => {
    const regions = [square(0, 0, 2), square(1, 1, 2), square(-1, 1, 2)].map((ring) =>
      turf.polygon([ring]),
    );
    expect(turf.bbox(polygonIntersect(regions)!)).toEqual([-1, -1, 1, 2]);
    expect(polygonIntersect([...regions, turf.polygon([square(9, 9, 1)])])).toBeNull();
  });
});
