import type { Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { expect, it } from "vitest";

import { cropLineToPlayAreaMask, cropRegionToPlayAreaMask } from "@/lib/creator/geometry/crop";
import { shapeFromWays, stitchWaysToRings } from "@/lib/creator/geometry/rings";
import { simplifyLineLayerTopology } from "@/lib/creator/geometry/simplifyLines";
import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import { simplifyPolygonLayerTopology } from "@/lib/creator/geometry/simplifyRegions";
import type { CreatorGeoFeatureItem } from "@/lib/creator/sources/types";

import { areaOf, box, pts } from "./helpers/creatorFixtures";

type Geometry = CreatorGeoFeatureItem["geometry"];
const item = (uid: string, type: "Polygon" | "LineString", coordinates: unknown) =>
  ({ uid, name: uid, enabled: true, geometry: { type, coordinates } }) as CreatorGeoFeatureItem;
const ring = (g: Geometry | null | undefined, i = 0) =>
  g?.type === "Polygon" ? g.coordinates[i] : g?.type === "MultiPolygon" ? g.coordinates[0][i] : [];
const lineCoords = (g: Geometry | null) =>
  !g ? [] : g.type === "LineString" ? g.coordinates : (g.coordinates as Position[][]).flat();
const lngs = (coords: Position[]) => coords.map((p) => p[0]);
const closed = (r: Position[]) => {
  expect(r.length).toBeGreaterThanOrEqual(4);
  expect(r[0]).toEqual(r.at(-1));
};
const nodes = (text: string) => pts(text).map(([lon, lat]) => ({ lat, lon }));

it("simplifyPathMeters pins endpoints, drops near-collinear vertices and leaves tolerance 0 alone", () => {
  // ~1 m wiggles either side of a ~550 m bend.
  const line = pts("8.5,47.37 8.505,47.37251 8.51,47.375 8.515,47.37251 8.52,47.37");
  expect(simplifyPathMeters(line, 25)).toEqual([line[0], line[2], line[4]]);
  expect(simplifyPathMeters(line, 0)).toEqual(line);
});

it("simplifyPathMeters never collapses a small valid closed ring", () => {
  closed(simplifyPathMeters(pts("0,0 0.00005,0 0,0.00005 0,0"), 15));
});

it("stitchWaysToRings splits a figure-8 into two simple closed rings", () => {
  const rings = stitchWaysToRings(
    ["0,0 1,0 1,1", "1,1 2,1 2,2", "2,2 1,2 1,1", "1,1 0,1 0,0"].map(pts),
  );
  expect(rings).toHaveLength(2);
  rings.forEach(closed);
});

it("stitchWaysToRings stitches ways in either direction, keeps closed rings and drops dangling ways", () => {
  // The second way runs against the others.
  const rings = stitchWaysToRings(["0,0 1,0", "1,1 1,0", "1,1 0,1", "0,1 0,0"].map(pts));
  expect(rings).toHaveLength(1);
  expect(rings[0]).toHaveLength(5);
  closed(rings[0]);
  const triangle = pts("0,0 1,0 1,1 0,0");
  expect(stitchWaysToRings([triangle, pts("5,5 6,6")])).toEqual([triangle]);
});

it("shapeFromWays joins a region's border ways and puts holes in the shell around them", () => {
  const way = (coords: string, role = "outer") => ({ role, geometry: nodes(coords) });
  const shape = shapeFromWays([
    way("0,0 4,0 4,4"),
    way("0,0 0,4 4,4"),
    way("5,0 6,0 6,1 5,0"),
    way("1,1 2,1 2,2 1,1", "inner"),
    way("9,9 10,10"),
  ]);
  expect(shape?.type).toBe("MultiPolygon");
  // The smallest first; only the large one has the hole.
  expect((shape!.coordinates as Position[][][]).map((rings) => rings.length)).toEqual([1, 2]);
  expect(shapeFromWays([way("0,0 1,1")])).toBeNull();
});

it("topology simplification treats a border shared by two polygons identically, leaving no gap", () => {
  // ~2 m wiggles either side of a ~680 m bend at [4.91, 52.35].
  const border = "4.9,52.3 4.90403,52.32 4.91,52.35 4.90403,52.38 4.9,52.4";
  const reversed = border.split(" ").reverse().join(" ");
  const { items, vertexCount } = simplifyPolygonLayerTopology(
    [
      item("west", "Polygon", [pts(`4.8,52.3 ${border} 4.8,52.4 4.8,52.3`)]),
      item("east", "Polygon", [pts(`4.9,52.3 5.0,52.3 5.0,52.4 ${reversed}`)]),
    ],
    25,
  );
  expect(vertexCount).toBe(12);
  const [junction1, wiggle, bend, , junction2] = pts(border);
  for (const r of items.map((i) => ring(i.geometry))) {
    expect(r).toEqual(expect.arrayContaining([junction1, bend, junction2]));
    expect(r).not.toContainEqual(wiggle);
  }
});

it("topology simplification pins a junction where a branch meets a line", () => {
  // ~2 m off the straight line either side of the junction at 4.9.
  const { items } = simplifyLineLayerTopology(
    [
      item("main", "LineString", pts("4.8,52.3 4.85,52.30002 4.9,52.3 4.95,52.30002 5.0,52.3")),
      item("branch", "LineString", pts("4.9,52.3 4.9,52.35")),
    ],
    25,
  );
  expect(items[0].geometry).toEqual({
    type: "LineString",
    coordinates: pts("4.8,52.3 4.9,52.3 5.0,52.3"),
  });
});

it("topology simplification restores outer arcs instead of moving a hole outside its shell", () => {
  // A ~110 m northern protrusion holding a small hole.
  const outer = pts(
    "4.9,52.3 4.92,52.3 4.92,52.31 4.912,52.31 4.912,52.311 4.908,52.311 4.908,52.31 4.9,52.31 4.9,52.3",
  );
  const hole = box(4.909, 52.3102, 4.911, 52.3108);
  const g = simplifyPolygonLayerTopology([item("holed", "Polygon", [outer, hole])], 150).items[0]
    .geometry;
  expect(g.type).toBe("Polygon");
  expect(turf.booleanWithin(turf.polygon([ring(g, 1)]), turf.polygon([ring(g)]))).toBe(true);
});

const crop = (line: string, mask = areaOf(box(0, 0, 1, 1))) =>
  lineCoords(cropLineToPlayAreaMask({ type: "LineString", coordinates: pts(line) }, mask));

it("line cropping drops a tail that follows the border out, and handles repeated crossings", () => {
  const tail = crop("0.5,0.5 1,0.2 1,0.5 1,0.8 1.5,0.5");
  expect(tail).not.toEqual([]);
  expect(Math.max(...lngs(tail))).toBeLessThanOrEqual(1);
  // Crossing at the same border point again and again.
  const repeated = crop("-0.5,0.5 0.5,0.5 -0.5,0.5 0.5,0.5");
  expect(repeated).not.toEqual([]);
  expect(Math.min(...lngs(repeated))).toBeGreaterThanOrEqual(0);
});

it("line cropping keeps 1-ULP crossings of slanted edges that turf.lineSplit dropped", () => {
  const tri = areaOf(pts("0,0 1,0 0.3,1 0,0"));
  const g = cropLineToPlayAreaMask(
    { type: "LineString", coordinates: pts("-0.1,0.3 1.1,0.3") },
    tri,
  );
  expect(g?.type).toBe("LineString");
  const coords = lineCoords(g);
  expect(coords[0][0]).toBeCloseTo(0.09, 5);
  expect(coords.at(-1)![0]).toBeCloseTo(0.79, 5);
});

it("region cropping keeps tiny regions inside, crops slight overhangs, with overlapping mask features", () => {
  const mask = areaOf(box(8.5, 47.35, 8.56, 47.42), box(8.54, 47.35, 8.6, 47.42));
  const region = (r: Position[]) =>
    cropRegionToPlayAreaMask({ type: "Polygon", coordinates: [r] }, mask);
  // ~30 m², fully inside.
  expect(region(box(8.55, 47.38, 8.55008, 47.38005))).not.toBeNull();
  // A ~1.5% overhang past 8.6 is cropped, not returned unclipped.
  const overhang = region(box(8.5, 47.36, 8.6015, 47.41));
  expect(overhang?.type).toBe("Polygon");
  expect(Math.max(...lngs(ring(overhang)))).toBeLessThanOrEqual(8.600001);
});
