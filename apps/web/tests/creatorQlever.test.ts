import { afterEach, expect, it, vi } from "vitest";

import {
  buildQleverAdminRegionsQuery,
  buildQleverPoiQuery,
  fetchAdminRegionsFromQlever,
  fetchLineLayerFromQlever,
  fetchPoiLayerFromQlever,
  osmFilterToSparqlPatterns,
  parseWktGeometry,
  parseWktPoint,
  QLEVER_OSM_ENDPOINT,
} from "@/lib/creator/qlever";

import {
  box,
  MUSEUM,
  pts,
  qlever,
  stubFetch,
  triangle,
  zurich,
  ZURICH_BOUNDS,
} from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

const KEY = "<https://www.openstreetmap.org/wiki/Key:";

it("parses QLever WKT points, lines and polygons", () => {
  expect(parseWktPoint("POINT(8.54021234 47.37791234)")).toEqual([8.540212, 47.377912]);
  expect(parseWktPoint("POINT(200 47)")).toBeNull();
  expect(parseWktGeometry("LINESTRING(8.5 47.3, 8.6 47.4)")).toEqual({
    type: "LineString",
    coordinates: pts("8.5,47.3 8.6,47.4"),
  });
  const type = (wkt: string) => parseWktGeometry(wkt)?.type;
  expect(type("MULTILINESTRING((8.5 47.3, 8.6 47.4), (8.7 47.5, 8.8 47.6))")).toBe(
    "MultiLineString",
  );
  expect(
    type(
      "MULTIPOLYGON(((8.5 47.3, 8.6 47.3, 8.6 47.4, 8.5 47.3)), ((8.7 47.3, 8.8 47.3, 8.8 47.4, 8.7 47.3)))",
    ),
  ).toBe("MultiPolygon");
  // The unclosed outer ring is closed; the hole is kept.
  expect(
    parseWktGeometry(
      "POLYGON((8.5 47.3, 8.6 47.3, 8.6 47.4, 8.5 47.4), (8.52 47.32, 8.54 47.32, 8.54 47.34, 8.52 47.34, 8.52 47.32))",
    ),
  ).toEqual({
    type: "Polygon",
    coordinates: [box(8.5, 47.3, 8.6, 47.4), box(8.52, 47.32, 8.54, 47.34)],
  });
});

it.each([
  ['["aeroway"="aerodrome"]["iata"]', `${KEY}aeroway> "aerodrome"`],
  ['["aeroway"="aerodrome"]["iata"]', `${KEY}iata> ?_ex1`],
  ['["boundary"="administrative"]["admin_level"="2"]', `${KEY}admin_level> 2 .`],
  [
    '["boundary"="administrative"]["admin_level"!="8"]',
    `FILTER NOT EXISTS { ?s ${KEY}admin_level> 8 . }`,
  ],
  [
    '["railway"="station"]["station"!="subway"]',
    `FILTER NOT EXISTS { ?s ${KEY}station> "subway" . }`,
  ],
  [
    '["railway"="station"]["station"!~"subway|tram"]',
    `FILTER NOT EXISTS { ?s ${KEY}station> ?_rx1 . FILTER(REGEX(STR(?_rx1), "subway|tram")) }`,
  ],
  // Slashes must not pick up RegExp.prototype.source escaping.
  ['["name"~"a/b"]', 'REGEX(STR(?_rx0), "a/b")'],
])("turns the OSM filter %s into SPARQL containing %s", (filter, pattern) => {
  expect(osmFilterToSparqlPatterns(filter)).toContain(pattern);
});

const lines = (layerName: string, extra = {}) =>
  fetchLineLayerFromQlever({
    layerName,
    osmFilter: '["railway"="rail"]',
    playArea: zurich(),
    bufferKm: 0,
    toleranceMeters: 0,
    ...extra,
  });
const coords = (g: { type: string; coordinates: unknown }) =>
  (g.type === "LineString" ? g.coordinates : (g.coordinates as unknown[]).flat()) as number[][];

// #171: QLever's index lost the ogc: triples; queries filter by the bbox instead.
it("sends one bbox-filtered line query and names unnamed ways by ref", async () => {
  const calls = stubFetch(
    qlever({ s: "way/500", ref: "751", wkt: "LINESTRING(8.52 47.37, 8.56 47.39)" }),
  );
  const res = await lines("Rail Line");
  expect(calls).toHaveLength(1);
  expect(calls[0].query).toContain('FILTER(geof:sfIntersects(?wkt, "POLYGON((');
  expect(calls[0].query).not.toContain("ogc:");
  expect(res.items.map((i) => i.name)).toEqual(["751"]);
});

it("sends one bbox-filtered POI query and clips POIs to the polygon, not the bbox", async () => {
  const calls = stubFetch(
    qlever(
      { s: "node/1", name: "Inside Museum", c: "POINT(8.52 47.36)" },
      { s: "node/2", name: "Corner Outside Museum", c: "POINT(8.59 47.41)" },
    ),
  );
  const res = await fetchPoiLayerFromQlever({
    ...MUSEUM,
    playArea: triangle(),
    bufferKm: 0,
  });
  expect(calls).toHaveLength(1);
  expect(calls[0].query).toContain(
    'FILTER(geof:sfIntersects(?wkt, "POLYGON((8.5 47.35, 8.6 47.35, 8.6 47.42, 8.5 47.42, 8.5 47.35))"^^geo:wktLiteral))',
  );
  expect(calls[0].query).not.toContain("ogc:");
  expect(res.items.map((i) => i.name)).toEqual(["Inside Museum"]);
});

it("keeps interior admin regions, crops overhanging ones and drops border neighbours", async () => {
  const poly = (w: number, e: number) =>
    `POLYGON((${w} 47.36, ${e} 47.36, ${e} 47.40, ${w} 47.40, ${w} 47.36))`;
  stubFetch(
    qlever(
      { s: "relation/200", name: "Inner District", wkt: poly(8.52, 8.56) },
      { s: "relation/201", name: "Border Neighbor", wkt: poly(8.6, 8.7) }, // only touches x=8.6
      { s: "relation/202", name: "Overhanging District", wkt: poly(8.57, 8.7) },
      { s: "relation/101", name: "Far Away", wkt: poly(9.5, 9.6) },
    ),
  );
  const res = await fetchAdminRegionsFromQlever({
    adminLevel: 8,
    playArea: zurich(),
    bufferKm: 0,
    toleranceMeters: 0,
  });
  expect(res.items.map((i) => i.name)).toEqual(["Inner District", "Overhanging District"]);
  expect(res.skippedOutside).toBe(2);
  expect(Math.max(...coords(res.items[1].geometry).map((p) => p[0]))).toBeLessThanOrEqual(8.600001);
  expect(res.vertexCount).toBeGreaterThanOrEqual(8);
  expect(buildQleverAdminRegionsQuery({ adminLevel: 8, bounds: ZURICH_BOUNDS })).toContain(
    "osmkey:admin_level 8",
  );
});

it("crops crossing lines to the play area and drops lines outside it", async () => {
  stubFetch(
    qlever(
      { s: "way/10", name: "Cross Rail", wkt: "LINESTRING(8.4 47.38, 8.7 47.38)" },
      // Wiggles ±25 m along the eastern border: must stay one unbroken piece at bufferKm 0.
      {
        s: "way/12",
        name: "Border River",
        wkt: "LINESTRING(8.5997 47.36, 8.6003 47.37, 8.5997 47.38, 8.6003 47.39, 8.5997 47.40)",
      },
      { s: "way/11", name: "Outside Rail", wkt: "LINESTRING(8.65 47.38, 8.75 47.38)" },
    ),
  );
  const res = await lines("Rail");
  expect(res.items.map((i) => [i.name, i.geometry.type])).toEqual([
    ["Border River", "LineString"],
    ["Cross Rail", "LineString"],
  ]);
  expect(coords(res.items[0].geometry)).toHaveLength(5);
  // Cropped within the 100 m border tolerance (~0.0014° lng at 47.38°N).
  const lngs = coords(res.items[1].geometry).map((p) => p[0]);
  expect(Math.min(...lngs)).toBeGreaterThan(8.497);
  expect(Math.max(...lngs)).toBeLessThan(8.603);
});

it("fetches notable POIs with English names and merges duplicates", async () => {
  const calls = stubFetch(
    qlever(
      {
        s: "node/10",
        name: "Kunsthaus Zürich",
        name_en: "Kunsthaus Zurich",
        c: "POINT(8.5483 47.3702)",
      },
      { s: "way/11", name: "Kunsthaus Zürich", c: "POINT(8.54835 47.37022)" }, // within 20 m
      { s: "node/12", name: "Landesmuseum", c: "POINT(8.5405 47.3791)" },
    ),
  );
  const result = await fetchPoiLayerFromQlever({
    ...MUSEUM,
    notableOnly: true,
    playArea: zurich(),
    bufferKm: 2,
    preferEnglishName: true,
  });
  expect(result.endpoint).toBe(QLEVER_OSM_ENDPOINT);
  expect(result.items.map((i) => i.name)).toEqual(["Kunsthaus Zurich", "Landesmuseum"]);
  expect(calls[0].query).toContain("osm2rdf.cs.uni-freiburg.de/rdf/key#wikidata");
  expect(calls[0].query).toContain("FILTER(BOUND(?_wd) || BOUND(?_wp))");
  expect(calls[0].query).toContain("Key:name:en");
});

it("groups line segments by name", async () => {
  stubFetch(
    qlever(
      { s: "way/1", name: "Limmat", wkt: "LINESTRING(8.54 47.37, 8.53 47.38)" },
      { s: "way/2", name: "Limmat", wkt: "LINESTRING(8.53 47.38, 8.51 47.39)" },
    ),
  );
  const res = await lines("River", { bufferKm: 1, toleranceMeters: 10, groupByName: true });
  expect(res.items.map((i) => [i.name, i.geometry.type])).toEqual([["Limmat", "MultiLineString"]]);
  expect(
    buildQleverPoiQuery({ osmFilter: '["tourism"="museum"]', bounds: ZURICH_BOUNDS }),
  ).toContain("osmkey:name ?name");
});
