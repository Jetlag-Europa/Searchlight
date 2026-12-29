import { afterEach, expect, it, vi } from "vitest";

import { categoryOf, searchCategories } from "@/lib/creator/catalogue";
import { askOverpassShapes, matchesFilter, parseSimpleOsmFilter } from "@/lib/creator/overpass";
import { expandBoundsKm } from "@/lib/creator/playArea";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { osmFilterToSparqlPatterns, parseWktGeometry, parseWktPoint } from "@/lib/creator/qlever";
import { customRule } from "@/lib/creator/sources/customPlaces";
import { thinStationsBySpacing } from "@/lib/creator/spacing";

import { box, pts, station, stubFetch, ZURICH_BOUNDS } from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

const AIRPORT = '["aeroway"="aerodrome"]["iata"]';
const RAIL = '["railway"="station"]["station"!="subway"][!"disused"]';
it.each([
  [AIRPORT, { aeroway: "aerodrome", iata: "ZRH" }, true],
  [AIRPORT, { aeroway: "aerodrome" }, false],
  [RAIL, { railway: "station" }, true],
  [RAIL, { railway: "station", station: "subway" }, false],
  [RAIL, { railway: "station", disused: "yes" }, false],
  // Overpass regexes match substrings unless anchored.
  ['["name"~"Central"]', { name: "Central Station" }, true],
  ['["name"~"^Central$"]', { name: "Central Station" }, false],
  ['["name"!~"^Central$"]', { name: "Central Station" }, true],
])("filter %s on %o matches: %s", (filter, tags, matches) => {
  expect(matchesFilter(parseSimpleOsmFilter(filter)!, tags)).toBe(matches);
});

const KEY = "<https://www.openstreetmap.org/wiki/Key:";
it.each([
  [AIRPORT, `${KEY}iata> ?_ex1`],
  // osm2rdf keeps admin levels as numbers.
  ['["admin_level"="2"]', `${KEY}admin_level> 2 .`],
  ['["station"!="subway"]', `FILTER NOT EXISTS { ?s ${KEY}station> "subway" . }`],
  // Slashes must not pick up RegExp.prototype.source escaping.
  ['["name"~"a/b"]', 'REGEX(STR(?_rx0), "a/b")'],
])("turns the filter %s into SPARQL containing %s", (filter, pattern) => {
  expect(osmFilterToSparqlPatterns(filter)).toContain(pattern);
});

it("finds custom places by plain words or a tag filter, but takes no query code", () => {
  expect(customRule("bakeries")).toMatchObject({
    name: "Bakeries",
    rule: { tags: { shop: ["bakeries", "bakery", "bakeri", "bakerie"] } },
  });
  expect(customRule("ikea")?.rule.tags.brand).toEqual(["ikea", "IKEA", "Ikea"]);
  expect(customRule('["shop"="ice_cream"]')).toMatchObject({
    name: "Ice Cream",
    rule: { filter: '["shop"="ice_cream"]' },
  });
  for (const bad of ['["a"="b"];out;', 'x"](1,2);', "", "tourism=museum"]) {
    expect(customRule(bad)).toBeNull();
  }
  expect(categoryOf("osm:bakery")?.name).toBe("Bakery");
  expect(categoryOf("osm:;")).toBeNull();
});

it("searches the catalogue by name and other words", () => {
  const ids = (text: string) => searchCategories(text).map((c) => c.id);
  expect(ids("embas")).toEqual(["consulate"]);
  expect(ids("theme park")).toEqual(["theme_park"]);
});

it("asks for shapes wanted at the same moment with one request", async () => {
  const calls = stubFetch({ elements: [] });
  const { signal } = new AbortController();
  await Promise.all([
    askOverpassShapes(['way["natural"="coastline"]'], ZURICH_BOUNDS, signal),
    askOverpassShapes(["way[natural=water][name]"], ZURICH_BOUNDS, signal),
  ]);
  expect(calls).toHaveLength(1);
  expect(new URLSearchParams(calls[0].body).get("data")).toContain(
    '(way["natural"="coastline"](47.35,8.5,47.42,8.6);way[natural=water][name](47.35,8.5,47.42,8.6););out geom;',
  );
});

it("parses QLever WKT points, lines and polygons", () => {
  expect(parseWktPoint("POINT(8.54021234 47.37791234)")).toEqual([8.540212, 47.377912]);
  expect(parseWktPoint("POINT(200 47)")).toBeNull();
  expect(parseWktGeometry("LINESTRING(8.5 47.3, 8.6 47.4)")).toEqual({
    type: "LineString",
    coordinates: pts("8.5,47.3 8.6,47.4"),
  });
  const type = (wkt: string) => parseWktGeometry(wkt)?.type;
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

it("expands bounds on every side", () => {
  const [w, s, e, n] = expandBoundsKm(ZURICH_BOUNDS, 2);
  expect([w < 8.5, s < 47.35, e > 8.6, n > 47.42]).toEqual([true, true, true, true]);
});

it.each([
  [400, "meters", "miles", 0.25],
  [3000, "meters", "miles", 1.9],
  [0.25, "miles", "meters", 400],
  [400, "meters", "kilometers", 0.4],
  [1.5, "kilometers", "meters", 1500],
] as const)("converts %s %s to %s", (value, from, to, expected) => {
  expect(convertDistanceUnit(value, from, to)).toBe(expected);
});

it("thins dense stops by spacing, favouring rail and tram hubs, importance and manual stops", () => {
  // Along a north-south corridor; 0.001° lat is ~111 m.
  const stop = (uid: string, lat: number, modePriority: number, importance: number) =>
    station(uid, uid, -80.84, lat, { modePriority, importance });
  const stops = [
    stop("bus-1", 35.22, 1, 0.00001),
    stop("tram-1", 35.2205, 3, 0.000001), // ~55 m from bus-1
    stop("tram-2", 35.222, 3, 0.000001), // ~167 m from tram-1
    stop("bus-3", 35.2265, 1, 0.00005), // ~500 m from tram-2
    stop("bus-4", 35.2275, 1, 0.00001), // ~111 m from bus-3
    station("manual-1", "Custom Stop", -80.84, 35.229, { custom: true }), // ~278 m from bus-3
  ];
  const kept = (meters: number) =>
    thinStationsBySpacing(stops, meters)
      .filter((s) => s.enabled)
      .map((s) => s.uid);
  expect(kept(200)).toEqual(["tram-1", "bus-3", "manual-1"]);
  expect(kept(400)).toEqual(["tram-1", "manual-1"]);
});

it("rather keeps a bus stop whose name says something", () => {
  const bus = (name: string, importance: number) =>
    station(name, name, 8.54, 47.37, { modes: ["bus"], modePriority: 1, importance });
  const best = (...stops: ReturnType<typeof bus>[]) =>
    thinStationsBySpacing(stops, 400).find((s) => s.enabled)?.name;
  expect(best(bus("85", 0.9), bus("K.M.", 0.8), bus("Kenyatta Road", 0.1))).toBe("Kenyatta Road");
  expect(best(bus("渋谷", 0.9), bus("Kenyatta Road", 0.1))).toBe("渋谷");
});
