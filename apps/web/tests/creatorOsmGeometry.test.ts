import type { Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { expect, it } from "vitest";

import {
  assembleAdminRelations,
  assembleLineWays,
  buildAdminRegionsQuery,
  type CreatorGeoFeatureItem,
  cropLineToPlayAreaMask,
  cropRegionToPlayAreaMask,
  type OverpassGeomElement,
  simplifyLineLayerTopology,
  simplifyPathMeters,
  simplifyPolygonLayerTopology,
  stitchWaysToRings,
} from "@/lib/creator/osmGeometry";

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

it("assembleAdminRelations simplifies shared borders identically, assigns holes and skips far regions", () => {
  // Way 100 runs north-south at lng 8.54 with two ~1 m wiggles and a ~370 m bend.
  const shared = "8.54,47.36 8.54251,47.37 8.545,47.38 8.54251,47.39 8.54,47.4";
  const way = (ref: number, coords: string, role = "outer") => ({
    type: "way",
    ref,
    role,
    geometry: nodes(coords),
  });
  const relation = (id: number, name: string, ...members: ReturnType<typeof way>[]) => ({
    type: "relation",
    id,
    tags: { name },
    members,
  });
  const boxed = (w: number, s: number, e: number, n: number) => box(w, s, e, n).join(" ");
  const elements = [
    relation(
      1,
      "West District",
      way(100, shared),
      way(101, "8.54,47.4 8.5,47.4 8.5,47.36 8.54,47.36"),
      way(102, boxed(8.51, 47.375, 8.52, 47.385), "inner"),
    ),
    relation(
      2,
      "East District",
      way(100, shared.split(" ").reverse().join(" ")),
      way(201, "8.54,47.36 8.58,47.36 8.58,47.4 8.54,47.4"),
    ),
    relation(3, "Far Away", way(301, boxed(7, 46, 7.1, 46.1))),
  ] as OverpassGeomElement[];

  const result = assembleAdminRelations(elements, {
    playArea: areaOf(box(8.48, 47.35, 8.6, 47.42)),
    toleranceMeters: 25,
  });
  expect(result.skippedOutside).toBe(1);
  expect(result.items.map((i) => [i.name, i.geometry.type])).toEqual([
    ["East District", "Polygon"],
    ["West District", "Polygon"],
  ]);
  const [east, west] = result.items.map((i) => i.geometry);
  expect(west.coordinates).toHaveLength(2); // outer ring + hole
  for (const outer of [ring(east), ring(west)]) {
    expect(outer).toContainEqual([8.545, 47.38]);
    expect(outer).not.toContainEqual([8.54251, 47.37]);
  }
});

it("assembleLineWays groups named ways and gathers unnamed ones under the layer name", () => {
  const way = (id: number, tags: Record<string, string>, coords: string) => ({
    type: "way" as const,
    id,
    tags,
    geometry: nodes(coords),
  });
  const elements = [
    way(1, { name: "Limmat" }, "8.54,47.37 8.53,47.38"),
    way(2, { name: "Limmat" }, "8.53,47.38 8.52,47.39"),
    way(3, {}, "8.55,47.36 8.55,47.37"),
  ];
  const assemble = (groupByName: boolean) =>
    assembleLineWays(elements, { layerName: "River", toleranceMeters: 0, groupByName });
  const grouped = assemble(true);
  expect(grouped.items.map((i) => [i.name, i.geometry.type])).toEqual([
    ["Limmat", "MultiLineString"],
    ["River", "LineString"],
  ]);
  expect(grouped.vertexCount).toBe(6);
  expect(assemble(false).items).toHaveLength(3);
});

it("buildAdminRegionsQuery selects by bbox and by the enclosing area", () => {
  const q = buildAdminRegionsQuery(6, [8.5, 47.35, 8.6, 47.41]);
  const admin6 = '["boundary"="administrative"]["admin_level"="6"]["name"]';
  expect(q).toContain("is_in(47.38,8.55)->.containing;");
  expect(q).toContain(`relation(pivot.containing)${admin6};`);
  expect(q).toContain(`relation${admin6}(47.35,8.5,47.41,8.6);`);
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

it("a line turning back on itself keeps its own shape and leaves its neighbour's alone", () => {
  const item = (uid: string, coordinates: Position[]) => ({
    uid,
    name: uid,
    geometry: { type: "LineString" as const, coordinates },
    enabled: true,
  });
  const back = pts("8.5,47.30001 8.50002,47.3 8.5,47.30001");
  const onward = pts("8.5,47.30001 8.50002,47.3 8.50001,47.3 8.50001,47.30001");
  const { items } = simplifyLineLayerTopology([item("back", back), item("onward", onward)], 100);
  expect(items.map((i) => i.geometry.coordinates)).toEqual([
    back,
    pts("8.5,47.30001 8.50001,47.30001"),
  ]);
});
