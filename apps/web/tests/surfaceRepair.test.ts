import * as turf from "@turf/turf";
import type { BBox, Feature, LineString, MultiPolygon, Polygon } from "geojson";
import { beforeEach, describe, expect, it } from "vitest";

import { isLoading, resetScopedLoading, setScopedLoading } from "@/lib/context";
import { bboxReach, bufferDeviation, featuresReaching } from "@/maps/geo-utils/bufferReach";
import { calculateClip } from "@/maps/geo-utils/clipGeometry";
import { filterZoneIndexes } from "@/maps/geo-utils/geometryClient";
import { holedMask, modifyMapData } from "@/maps/geo-utils/operators";
import { polygonDifference, polygonIntersect, polygonUnion } from "@/maps/geo-utils/polygonOps";

import { xy } from "./helpers/geoFixtures";

type Areas = Feature<Polygon | MultiPolygon>[];
const areas = (...features: Areas) => turf.featureCollection(features);
const box = (bbox: BBox) => turf.bboxPolygon(bbox);
const circle = (lng: number, lat: number, km: number) => turf.circle([lng, lat], km);

describe("scoped loading", () => {
  beforeEach(() => resetScopedLoading());

  it("stays on until every scope, and every operation in one, completes", () => {
    for (const [scope, on, loading] of [
      ["map", true, true],
      ["zone", true, true],
      ["map", false, true],
      ["zone", false, false],
      ["latLngPicker:clipboard", true, true],
      ["latLngPicker:clipboard", true, true],
      ["latLngPicker:clipboard", false, true],
      ["latLngPicker:clipboard", false, false],
    ] as const) {
      setScopedLoading(scope, on);
      expect(isLoading.get()).toBe(loading);
    }
  });

  it("does not let an unmounted card's late completion unlock its replacement", () => {
    const [oldCard, replacement] = [Symbol("matching-prefill"), Symbol("matching-prefill")];
    setScopedLoading(oldCard, true);
    resetScopedLoading(oldCard);
    setScopedLoading(replacement, true);
    setScopedLoading(oldCard, false);
    expect(isLoading.get()).toBe(true);
    setScopedLoading(replacement, false);
    expect(isLoading.get()).toBe(false);
  });
});

describe("filterZoneIndexes", () => {
  const circles = [circle(5, 50, 1), circle(6, 50, 1), circle(7, 50, 1)];
  const first2 = areas(box([4.9, 49.9, 6.1, 50.1]));
  const boundary = box([7.4, 46.9, 7.56, 47.04]);
  const outside = (lng: number) => areas(turf.difference(areas(boundary, circle(lng, 46.97, 2)))!);
  const zones = [circle(7.48, 46.97, 0.6), circle(7.46, 46.97, 0.3)];

  it.each([
    ["subset meeting region", circles, [first2], [0, 1]],
    ["no zones", [], [first2], []],
    ["no regions", circles, [], [0, 1, 2]],
    ["empty second region", circles, [first2, areas()], []],
    ["disjoint region", circles, [areas(box([10, 10, 11, 11]))], []],
    [
      "multi-feature region",
      circles,
      [areas(box([4.9, 49.9, 5.1, 50.1]), box([5.9, 49.9, 6.1, 50.1]))],
      [0, 1],
    ],
    ["dodge each radar from different edge", zones, [outside(7.46), outside(7.5)], [0]],
  ])("keeps the zones meeting every region (%s)", async (_, z, regions, expected) => {
    expect(await filterZoneIndexes(z, regions)).toEqual(expected);
  });

  it("rejects malformed geometry without a silent fallback", async () => {
    const malformed = {
      type: "FeatureCollection",
      features: [{ type: "Feature", geometry: null, properties: {} }],
    };
    await expect(filterZoneIndexes(circles, [malformed as never])).rejects.toThrow();
  });
});

describe("empty areas", () => {
  it("fully shade a map with no remaining area", async () => {
    const mask = await holedMask(areas());
    expect(turf.booleanPointInPolygon([4.5, 51.9], mask!)).toBe(true);
    expect(await holedMask(mask!)).toBeNull();
  });

  it("stay empty, and tell including an empty constraint from excluding it", async () => {
    const boundary = box([4, 51, 5, 52]);
    expect(await modifyMapData(areas(), boundary, false)).toBeNull();
    expect(await modifyMapData(areas(boundary), areas(), true)).toBeNull();
    expect(await modifyMapData(areas(boundary), areas(), false)).toEqual(boundary);
  });
});

describe("polygon operations", () => {
  const square = (x: number, y: number, size: number, clockwise = false) => {
    const ring = xy(
      x - size,
      y - size,
      x + size,
      y - size,
      x + size,
      y + size,
      x - size,
      y + size,
      x - size,
      y - size,
    );
    return clockwise ? ring.reverse() : ring;
  };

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

  it("keeps both lobes of a drawn bow tie even when their signed areas cancel", () => {
    const bow = turf.polygon([xy(-1, -1, 1, 1, -1, 1, 1, -1, -1, -1)]);
    const board = turf.polygon([square(0, 0, 2)]);
    const inside = polygonIntersect([board, bow])!;
    const outside = polygonDifference([board, bow])!;
    for (const point of xy(0, 0.75, 0, -0.75)) {
      expect(turf.booleanPointInPolygon(point, inside)).toBe(true);
      expect(turf.booleanPointInPolygon(point, outside)).toBe(false);
    }
    expect(turf.booleanPointInPolygon([0.75, 0], inside)).toBe(false);
    const combined = polygonUnion([bow, turf.polygon([square(0, 0, 0.8)])])!;
    for (const y of [-0.5, 0.5]) expect(turf.booleanPointInPolygon([0, y], combined)).toBe(true);
  });

  it("intersect any number of regions, null when they share nothing", () => {
    const regions = [square(0, 0, 2), square(1, 1, 2), square(-1, 1, 2)].map((ring) =>
      turf.polygon([ring]),
    );
    expect(turf.bbox(polygonIntersect(regions)!)).toEqual([-1, -1, 1, 2]);
    expect(polygonIntersect([...regions, turf.polygon([square(9, 9, 1)])])).toBeNull();
  });
});

describe("clipping where a vertex lies on the other polygon's edge", () => {
  const remaining = turf.polygon([
    [
      [5.766071733052178, 49.88806803254891],
      [5.76497271875, 49.888243],
      [5.763374, 49.888243],
      [5.761815051892258, 49.888745713131584],
      [5.766071733052178, 49.88806803254891],
    ],
  ]);
  const region = turf.polygon([
    [
      [5.772405, 49.884737],
      [5.770607, 49.887346],
      [5.757341, 49.889458],
      [5.772405, 49.884737],
    ],
  ]);
  const clip = (mapData: Feature<Polygon>, modifications: Feature<Polygon>, within: boolean) =>
    calculateClip({ kind: "clip", mapData: areas(mapData), modifications, within });

  it("intersects and subtracts instead of throwing, leaving the inputs as they were", () => {
    const before = JSON.stringify([remaining, region]);
    expect(turf.area(clip(remaining, region, true)!)).toBeCloseTo(turf.area(remaining), 0);
    expect(JSON.stringify([remaining, region])).toBe(before);
    const rest = turf.area(clip(region, remaining, false)!);
    expect(Math.abs(rest - (turf.area(region) - turf.area(remaining)))).toBeLessThan(2);
  });

  it("still fails on a region with a coordinate that isn't a number", () => {
    const short = turf.polygon([xy(5.7, 49.8, Infinity, 49.9, 5.8, 49.9, 5.7, 49.8)]);
    const long = structuredClone(remaining);
    long.geometry.coordinates[0][0][1] = Infinity;
    for (const broken of [short, long])
      expect(() => clip(box([5, 49, 6, 50]), broken, true)).toThrow("not a finite number");
  });
});

describe("measuring buffer pre-filter", () => {
  const inside = ([west, south, east, north]: BBox, [lng, lat]: number[]) =>
    lng >= west && lng <= east && lat >= south && lat <= north;

  it.each([
    ["London", [-0.51, 51.29, 0.33, 51.69], 12],
    ["Stockholm", [17.7, 59.2, 18.3, 59.45], 40],
    ["Tromsø", [18.7, 69.5, 19.2, 69.8], 150],
    ["Quito", [-78.6, -0.35, -78.4, -0.05], 25],
    ["Ushuaia", [-68.4, -54.85, -68.2, -54.75], 60],
  ] as [string, BBox, number][])(
    "contains every point within the distance of the %s box",
    (_, bbox, km) => {
      const reach = bboxReach(bbox, km);
      const [west, south, east, north] = bbox;
      for (let step = 0; step < 400; step++) {
        const origin = [
          west + ((east - west) * ((step * 7) % 11)) / 10,
          south + ((north - south) * ((step * 3) % 5)) / 4,
        ];
        const far = turf.destination(origin, km, (step * 37) % 360);
        expect(inside(reach, far.geometry.coordinates)).toBe(true);
      }
      expect(reach[1]).toBeGreaterThan(south - (km / 111) * 1.02 - 0.01);
      expect(reach[3]).toBeLessThan(north + (km / 111) * 1.02 + 0.01);
    },
  );

  it("takes every longitude near a pole or across the antimeridian", () => {
    expect(bboxReach([10, 88.5, 20, 88.8], 100)).toEqual([
      -180,
      expect.closeTo(87.58, 2),
      180,
      expect.closeTo(89.72, 2),
    ]);
    const [west, , east] = bboxReach([179.5, -17, 179.9, -16.5], 50);
    expect([west, east]).toEqual([-180, 180]);
  });

  it("keeps only parts of a layer that can reach the box, by their own bbox", () => {
    const parts = [
      [0.05, 0.05, 0.06, 0.06],
      [0.2, 0.05, 0.3, 0.05],
      [-0.5, -0.5, 0.6, -0.4],
      [1, 1, 1.1, 1.1],
    ].map((flat) => turf.lineString(xy(...flat)) as Feature<LineString>);
    for (const [km, reaching] of [
      [5, [0]],
      [12, [0, 1]],
      [50, [0, 1, 2]],
      [200, [0, 1, 2, 3]],
    ] as const)
      expect(featuresReaching(parts, [0, 0, 0.1, 0.1], km)).toEqual(reaching);
  });

  it("loosens the buffer tolerance with the distance, never below 3 ft", () => {
    expect(bufferDeviation(0.1, "miles")).toBeCloseTo(3 / 5280, 8);
    expect(bufferDeviation(10, "miles")).toBeCloseTo(0.005, 8);
    expect(bufferDeviation(16, "kilometers")).toBeCloseTo(0.008, 8);
  });
});
