import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Point, Polygon } from "geojson";
import { describe, expect, it } from "vitest";

import { findRegionOverlaps, removeRegionOverlaps } from "@/maps/geo-utils/regionOverlaps";

import { fixture, xy } from "./helpers/W4-turfGeo";

type Region = Feature<Polygon | MultiPolygon>;

// Boxes around Brussels's latitude, in degrees.
const box = (west: number, east: number, name: string, south = 50, north = 51) =>
  turf.bboxPolygon([west, south, east, north], { properties: { name }, id: name }) as Region;
// Shapes near Brussels in units of 0.001° (about 71 m across, 111 m up).
const local = (...rings: number[][]) =>
  turf.polygon(
    rings.map((flat) => xy(...flat, flat[0], flat[1]).map(([x, y]) => [4 + x / 1e3, 50 + y / 1e3])),
  ) as Region;
// Counterclockwise, or clockwise as holes run.
const square = (x0: number, y0: number, x1: number, y1: number, hole = false) =>
  hole ? [x0, y0, x0, y1, x1, y1, x1, y0] : [x0, y0, x1, y0, x1, y1, x0, y1];
// A metre of longitude and of latitude at 50.5°.
const mLon = 1 / (111_195 * Math.cos((50.5 * Math.PI) / 180));
const mLat = 1 / 111_195;
const find = (...regions: Region[]) => findRegionOverlaps({ regions });
const HIDDEN = [{ region: 1, by: [0] }];

describe("findRegionOverlaps", () => {
  it("reports neighbours that share a border exactly as clean", () => {
    expect(find(box(0, 1, "a"), box(1, 2, "b"))).toMatchObject({ pieces: [], hidden: [] });
  });

  it("measures a sliver between neighbours", () => {
    // 0.001° of longitude at 50.5° is about 71 m.
    const { pieces } = find(box(0, 1.001, "a"), box(1, 2, "b"));
    expect(pieces).toHaveLength(1);
    expect(pieces[0]).toMatchObject({ first: 0, second: 1 });
    expect(pieces[0].width).toBeGreaterThan(65);
    expect(pieces[0].width).toBeLessThan(75);
    expect(pieces[0].area / 1e6).toBeCloseTo(111 * 0.071, 0);
  });

  it.each([
    ["7 cm", 0.000001],
    // Near the threshold.
    ["0.4 m", 0.4 * mLon],
  ])("ignores a %s hairline", (_, overlap) => {
    expect(find(box(0, 1 + overlap, "a"), box(1, 2, "b"))).toMatchObject({
      pieces: [],
      hairlines: 1,
    });
  });

  it("measures a spike by how far it reaches, however small", () => {
    // A corner of b 1 m into a, on a 1.6 m base: 0.8 m², and on average
    // under 0.4 m wide.
    const spike = [1, 50.5 + 0.8 * mLat, 1 - mLon, 50.5, 1, 50.5 - 0.8 * mLat];
    const b = turf.polygon([xy(1, 50, 2, 50, 2, 51, 1, 51, ...spike, 1, 50)], {
      name: "b",
    }) as Region;
    const { pieces } = find(box(0, 1, "a"), b);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].area).toBeLessThan(1);
    expect(pieces[0].width).toBeCloseTo(1, 1);
  });

  // Each finds what Turf's intersection of the whole regions does: clipping
  // to where their boxes meet must not change it.
  it.each([
    // An arch whose legs reach below the triangle's tip: clipped, the arch
    // is joined across through the tip.
    [
      "an arch over a triangle's tip",
      local([-2, -1, -1, -1, -1, 1, 1, 1, 1, -1, 2, -1, 2, 2, -2, 2]),
      local([0, 0, 3, 3, -3, 3]),
      0,
    ],
    [
      "a hole crossing the edge of where the boxes meet",
      local(square(0, 0, 4, 4), square(2.5, 1, 3.5, 3, true)),
      local(square(3, 0, 6, 4)),
      undefined,
    ],
    // Not a bbox the region carries.
    [
      "a region's coordinates",
      { ...box(4, 4.01, "a", 50, 50.01), bbox: [4.005, 50.002, 4.009, 50.008] },
      box(4.005, 4.02, "b", 50.002, 50.008),
      238_405,
    ],
  ] as const)("measures overlaps from %s as unclipped", (_, a, b, area) => {
    const overlaps = find(a as Region, b);
    const whole = turf.intersect(turf.featureCollection([a as Region, b]));
    const pieces = whole ? turf.flatten(whole).features : [];
    expect(overlaps.pieces.length + overlaps.hairlines).toBe(pieces.length);
    const found = overlaps.pieces.reduce((sum, p) => sum + p.area, 0);
    expect(found).toBeCloseTo(
      pieces.reduce((sum, piece) => sum + turf.area(piece), 0),
      0,
    );
    if (area === 0) expect(overlaps.pieces.length).toBeGreaterThan(0);
    if (area) expect(overlaps.pieces[0].area).toBeCloseTo(area, -2);
  });

  it.each([
    ["a smaller region", box(0, 2, "outer"), box(0.5, 1, "inner", 50.2, 50.4), false],
    // 10 x 25 m, less than a square metre of which sticks out.
    [
      "an all but contained region",
      box(0.4, 0.5001395, "outer", 50.4, 50.6),
      box(0.5, 0.50014, "inner", 50.5, 50.50009),
      false,
    ],
    ["identical rectangles", box(0, 1, "a"), box(0, 1, "b"), true],
    [
      "identical concave polygons",
      local([0, 0, 3, 0, 3, 3, 2, 3, 2, 1, 1, 1, 1, 3, 0, 3]),
      null,
      true,
    ],
    [
      "identical polygons with holes",
      local(square(0, 0, 4, 4), square(1, 1, 3, 3, true)),
      null,
      true,
    ],
  ] as const)(
    "hides %s inside an earlier one, which removal refuses to empty",
    (_, a, b, identical) => {
      const regions = [a, b ?? structuredClone(a)] as Region[];
      const overlaps = find(...regions);
      expect(overlaps.hidden).toEqual(HIDDEN);
      if (identical) {
        expect(overlaps.hairlines).toBe(0);
        expect(overlaps.pieces).toMatchObject([{ first: 0, second: 1 }]);
      }
      expect(() => removeRegionOverlaps({ regions })).toThrow(/Region 2 lies entirely inside/);
    },
  );

  // Each region's border is filed in a grid of cells about one edge across.
  const side = (x0: number, y0: number, x1: number, y1: number, n = 2000) =>
    Array.from({ length: n }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);
  const ring = (...sides: number[][][]) => turf.polygon([[...sides.flat(), sides[0][0]]]) as Region;
  const dense = (w: number, e: number) =>
    ring(side(w, 50, e, 50), side(e, 50, e, 51), side(e, 51, w, 51), side(w, 51, w, 50));
  it.each([
    // Every side in 2000 edges: the nearest edge is cells away.
    ["many edges", dense(0, 1.001), dense(1, 2)],
    // Each sliver side is one long edge, 285 m from 2000 short ones: the
    // long edge must be found before them.
    [
      "a long edge among short ones",
      ring([[1.001, 50]], [[1.001, 51]], side(0.997, 51, 0.997, 50)),
      ring([[1, 50]], side(1.004, 50, 1.004, 51, 2001), [[1, 51]]),
    ],
  ])("measures a sliver between regions of %s", (_, a, b) => {
    const { pieces } = find(a, b);
    expect(pieces).toHaveLength(1);
    expect(pieces[0].width).toBeGreaterThan(65);
    expect(pieces[0].width).toBeLessThan(75);
  });

  it("detects near-identical squares offset by 0.2 m as overlapping", () => {
    const [w, s] = [1, 50.5];
    const overlaps = find(
      box(w, w + 1000 * mLon, "a", s, s + 1000 * mLat),
      box(w + 0.2 * mLon, w + 1000.2 * mLon, "b", s, s + 1000 * mLat),
    );
    expect(overlaps.hairlines).toBe(0);
    expect(overlaps.pieces).toMatchObject([{ first: 0, second: 1 }]);
  });
});

describe("removeRegionOverlaps", () => {
  it("gives the overlap to the first region and keeps ids and properties", () => {
    const [a, b] = removeRegionOverlaps({ regions: [box(0, 1.001, "a"), box(1, 2, "b")] });
    expect(a).toEqual(box(0, 1.001, "a"));
    expect(b).toMatchObject({ id: "b", properties: { name: "b" } });
    expect(turf.bbox(b)[0]).toBeCloseTo(1.001, 6);
    expect(find(a, b).pieces).toEqual([]);
  });

  it("leaves regions that only touch, or overlap by hairlines, as they were", () => {
    // c reaches a hairline (about 7 cm) into b.
    const regions = [box(0, 1.001, "a"), box(1, 2, "b"), box(1.999999, 3, "c")];
    const [a, b, c] = removeRegionOverlaps({ regions });
    expect(a).toBe(regions[0]);
    expect(b).not.toBe(regions[1]);
    expect(c).toBe(regions[2]);
  });

  it("rounds both parts of a region cut in two", () => {
    // The strip's slanted sides cross b's edges between the 6-decimal grid.
    const strip = turf.polygon([xy(1, -1, 2, -1, 2.00005, 0.5, 2, 2, 1, 2, 1.00005, 0.5, 1, -1)]);
    const [, sides] = removeRegionOverlaps({ regions: [strip as Region, box(0, 3, "b", 0, 1)] });
    expect(turf.flatten(sides).features).toHaveLength(2);
    const xs = turf.coordAll(sides).map(([x]) => x);
    expect(xs.some((x) => x > 1 && x < 1.0001)).toBe(true);
    for (const x of xs) expect(Math.round(x * 1e6) / 1e6).toBe(x);
  });

  it("rounds new corners to 6 decimals in a coarser layer", () => {
    // Four decimals is an 11 m grid; the new corners land between.
    const a = turf.polygon([xy(0, 0, 1.00005, 0.5, 0, 1, 0, 0)], { name: "a" }) as Region;
    const [, cleaned] = removeRegionOverlaps({ regions: [a, box(1, 2, "b", 0, 1)] });
    const xs = turf.coordAll(cleaned).map(([x]) => x);
    expect(xs.some((x) => x > 1 && x < 1.0001)).toBe(true);
    for (const x of xs) expect(Math.round(x * 1e6) / 1e6).toBe(x);
    expect(find(a, cleaned).pieces).toEqual([]);
  });

  it("cleans overlapping provinces without moving any hiding zone", () => {
    const belgium = fixture("belgium-2026");
    // Belgium's provinces, each grown by 30 m into its neighbours.
    const provinces = (
      belgium.features.find((layer: { name: string }) => layer.name === "Province").data
        .features as Region[]
    ).map(
      (p) => ({ ...turf.buffer(p, 30, { units: "meters" })!, properties: p.properties }) as Region,
    );
    const before = find(...provinces);
    expect(before.pieces.length).toBeGreaterThan(10);
    const cleaned = removeRegionOverlaps({ regions: provinces });
    expect(find(...cleaned).pieces).toEqual([]);
    // Matching answers stay: each zone is in the same first province.
    const owner = (regions: Region[], point: Feature<Point>) =>
      regions.findIndex((region) => turf.booleanPointInPolygon(point, region));
    for (const zone of belgium.hidingZones.features.features)
      expect(owner(cleaned, zone)).toBe(owner(provinces, zone));
    // Each overlap is lost once.
    const total = (regions: Region[]) => regions.reduce((sum, r) => sum + turf.area(r), 0);
    const overlapping = before.pieces.reduce((sum, piece) => sum + piece.area, 0);
    expect((total(provinces) - total(cleaned)) / overlapping).toBeCloseTo(1, 1);
  }, 60_000);
});
