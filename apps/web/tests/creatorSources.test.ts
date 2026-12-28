import type { MultiPolygonGeometry } from "@searchlight/shared";
import { afterEach, expect, it, vi } from "vitest";

import { categoryOf } from "@/lib/creator/catalogue";
import { joinShapes, rankPlaces, withoutFarParts } from "@/lib/creator/sources/geocode";
import { assembleLines } from "@/lib/creator/sources/lines";
import { isPlaceCategory, loadPlaces } from "@/lib/creator/sources/places";
import { withoutSharedStart } from "@/lib/creator/sources/regionNames";
import { draftSets, findRegionSets, loadRegions } from "@/lib/creator/sources/regions";
import { coreName, withoutDecoration, withoutTown } from "@/lib/creator/sources/stationNames";
import { lineNames, loadStations } from "@/lib/creator/sources/stations";

import {
  areaOf,
  box,
  fetchContext,
  osmNode,
  osmWay,
  pts,
  qlever,
  stubServices,
  triangle,
  zurich,
} from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

// ── Places ─────────────────────────────────────────────────────────────────

const categories = (...ids: string[]) => ids.map((id) => categoryOf(id)!).filter(isPlaceCategory);
/** An area of about `size` degrees around a point. */
const osmArea = (id: number, lon: number, lat: number, size: number, tags: object) => ({
  type: "way",
  id,
  tags,
  bounds: {
    minlon: lon - size / 2,
    maxlon: lon + size / 2,
    minlat: lat - size / 2,
    maxlat: lat + size / 2,
  },
});
const shown = (places: { name: string; extra?: boolean }[] = []) =>
  places.map((p) => (p.extra ? `(${p.name})` : p.name));

it("sorts places into their categories, the best known first, and lists doubtful ones as extras", async () => {
  const calls = stubServices({
    overpass: () => ({
      elements: [
        osmNode(1, 8.54, 47.37, { tourism: "museum", name: "Small Museum" }),
        osmNode(2, 8.55, 47.38, { tourism: "museum", name: "Kunsthaus", wikidata: "Q1" }),
        osmNode(3, 8.55, 47.39, { tourism: "museum", name: "Shut", access: "private" }),
        osmArea(4, 8.56, 47.38, 0.01, { tourism: "zoo", name: "Zoo Zürich", wikidata: "Q2" }),
        osmNode(5, 8.561, 47.381, { tourism: "zoo", name: "Zoo Zürich" }), // Part of it.
        osmNode(6, 8.52, 47.36, { tourism: "zoo", name: "Goats", zoo: "petting_zoo" }),
        osmNode(7, 8.7, 47.36, { tourism: "museum", name: "Outside" }),
        osmNode(8, 8.51, 47.4, { tourism: "gallery", name: "A gallery" }),
      ],
    }),
    qlever: () => qlever({ item: "http://www.wikidata.org/entity/Q1", count: "20" }),
  });
  const found = await loadPlaces(categories("museum", "zoo"), fetchContext());
  expect(shown(found.get("museum"))).toEqual(["Kunsthaus", "Small Museum"]);
  expect(shown(found.get("zoo"))).toEqual(["Zoo Zürich", "(Goats)"]);
  expect(calls.filter((c) => c.url.includes("overpass"))).toHaveLength(1);
});

it("asks QLever when Overpass fails, and still works without knowing what is famous", async () => {
  const calls = stubServices({
    qlever: (query) =>
      query.includes("geof:sfIntersects")
        ? qlever(
            {
              s: "node/1",
              key: "tourism",
              value: "museum",
              name: "Inside",
              name_en: "In",
              at: "POINT(8.52 47.36)",
              wikidata: "Q1",
            },
            {
              s: "node/2",
              key: "tourism",
              value: "museum",
              name: "Corner",
              at: "POINT(8.59 47.41)",
            },
          )
        : undefined,
  });
  // Clipped to the outline, not to its box.
  const ctx = fetchContext({ playArea: triangle(), englishNames: true });
  const found = await loadPlaces(categories("museum"), ctx);
  expect(shown(found.get("museum"))).toEqual(["In"]);
  expect(calls.some((c) => c.url.includes("wikidata.org"))).toBe(true);
});

it("fails with the wait a service asked for when no source answers", async () => {
  stubServices({
    qlever: () => new Response("busy", { status: 429, headers: { "Retry-After": "18" } }),
  });
  await expect(loadPlaces(categories("museum"), fetchContext())).rejects.toMatchObject({
    retryAfter: 18,
  });
});

// ── Stations ───────────────────────────────────────────────────────────────

it.each([
  ["S+U Zoologischer Garten Bhf (Berlin)", "Zoologischer Garten"],
  ["Bond Street Underground Station", "Bond Street"],
  ["23 St", "23rd Street"],
  ["Elder Av", "Elder Avenue"],
  ["London Kings Cross", "London King's Cross"],
  ["神谷町 Kamiyacho", "神谷町"],
  ["Zürich HB", "Zürich Hauptbahnhof"],
  ["ZUERICH HB", "Zürich HB"],
  ["Zürich, Kreuzplatz", "Kreuzplatz"],
  ["Gare d'Austerlitz", "Austerlitz"],
  ["Adliswil, Bahnhof", "Adliswil"],
])("%s and %s are the same station", (a, b) => {
  expect(coreName(a)).toBe(coreName(b));
});

it("drops the town from stop names, unless that leaves nothing to go by", () => {
  expect(
    withoutTown(
      ["Zürich, Kreuzplatz", "Zürich Binz", "Zürich HB", "Zürich Seebach", "Seebach", "Zürich"],
      ["Zürich"],
    ),
  ).toEqual(["Kreuzplatz", "Binz", "Zürich HB", "Zürich Seebach", "Seebach", "Zürich"]);
  expect(withoutTown(["London Bridge", "London Fields"], ["London"])).toEqual([
    "London Bridge",
    "London Fields",
  ]);
  expect(["U Bülowstr. (Berlin)", "U Street"].map(withoutDecoration)).toEqual([
    "Bülowstr.",
    "U Street",
  ]);
});

it("reads line names from routes", () => {
  expect(lineNames({ ref: "DT;Z" })).toEqual(["DT", "Z"]);
  expect(lineNames({ from: "B", to: "A" })).toEqual(lineNames({ from: "A", to: "B" }));
  expect(lineNames({ ref: "IC 10815" })).toEqual(["IC"]);
});

const timetable = (name: string, lon: number, lat: number, modes: string[], importance = 0) => ({
  name,
  stopId: name,
  lon,
  lat,
  modes,
  importance,
});

it("makes one list of OpenStreetMap and timetables, with lines and without museum railways", async () => {
  stubServices({
    overpass: () => ({
      elements: [
        osmNode(1, 8.54, 47.378, { railway: "station", name: "Zürich HB" }),
        osmNode(2, 8.55, 47.36, { railway: "tram_stop", name: "Kreuzplatz" }),
        osmNode(3, 8.52, 47.4, { railway: "station", name: "Steam Halt" }),
        osmNode(4, 8.57, 47.38, { railway: "station", name: "Rigiblick" }),
        osmNode(9, 8.4, 47.38, { railway: "station", name: "Outside" }),
        { type: "relation", id: 1, tags: { type: "route", route: "train", ref: "S3" } },
        { type: "node", id: 11, lon: 8.5402, lat: 47.3781 },
        { type: "relation", id: 2, tags: { type: "route", route: "funicular", ref: "23" } },
        { type: "node", id: 12, lon: 8.5701, lat: 47.38 },
      ],
    }),
    other: () => [
      timetable("Zürich HB", 8.5405, 47.3782, ["REGIONAL_RAIL", "SUBURBAN", "BUS"], 0.07),
      timetable("Zürich, Kreuzplatz", 8.5501, 47.3601, ["TRAM"], 0.01),
      timetable("Zürich, Zoo", 8.57, 47.385, ["TRAM"]),
    ],
  });
  const stations = await loadStations(fetchContext(), false);
  expect(
    stations.map((s) => [s.name, s.osmId, s.modes?.join(), s.lines?.join(), s.unserved]),
  ).toEqual([
    ["Kreuzplatz", "node/2", "tram", undefined, undefined],
    // A station by its tags, but only a funicular stops there.
    ["Rigiblick", "node/4", "cable", "23", undefined],
    ["Steam Halt", "node/3", "rail", undefined, true],
    ["Zürich HB", "node/1", "rail,suburban", "S3", undefined],
    ["Zürich, Zoo", "transitous:Zürich, Zoo", "tram", undefined, undefined],
  ]);
});

it("asks for the stops of a large area in parts", async () => {
  const calls = stubServices({
    overpass: () => ({ elements: [osmWay(1, 8.54, 47.378, { name: "HB", railway: "station" })] }),
    other: (url) =>
      url.includes("min=47.35%2C8.5&max=47.42%2C8.6")
        ? new Response(JSON.stringify({ error: "too many stops" }), { status: 422 })
        : [],
  });
  await loadStations(fetchContext(), false);
  expect(calls.filter((c) => c.url.includes("transitous"))).toHaveLength(5);
});

// ── Regions ────────────────────────────────────────────────────────────────

const wkt = (w: number, s: number, e: number, n: number) =>
  `POLYGON((${box(w, s, e, n)
    .map((p) => p.join(" "))
    .join(",")}))`;

it("cuts regions to the play area, fills the hole between them and shortens their names", async () => {
  stubServices({
    overpass: () => ({
      elements: [
        osmArea(1, 8.525, 47.385, 0.05, { admin_level: "8", name: "x" }),
        osmArea(9, 8.59, 47.41, 0.02, { admin_level: "6", name: "City of London" }),
      ].map((el) => ({ ...el, type: "relation" })),
    }),
    qlever: (query) =>
      query.includes("osmrel:9")
        ? qlever({ s: "relation/9", name: "City of London", wkt: wkt(8.58, 47.4, 8.6, 47.42) })
        : qlever(
            { s: "relation/1", name: "Borough of Camden", wkt: wkt(8.5, 47.35, 8.54, 47.42) },
            { s: "relation/2", name: "Borough of Barnet", wkt: wkt(8.54, 47.35, 8.7, 47.4) },
            { s: "relation/3", name: "Borough of Brent", wkt: wkt(8.54, 47.4, 8.58, 47.42) },
            { s: "relation/4", name: "Neighbour", wkt: wkt(8.6, 47.35, 8.7, 47.42) },
          ),
  });
  const regions = await loadRegions("8", fetchContext());
  expect(regions.map((r) => r.name)).toEqual(["Barnet", "Brent", "Camden", "City of London"]);
  const lngs = (regions[0].geometry.coordinates as number[][][])[0].map(([lng]) => lng);
  expect(Math.max(...lngs)).toBeCloseTo(8.6);
});

it("offers the sets that cover the area, named as in the country", async () => {
  const listed = (id: number, level: number, extra = {}) => ({
    ...osmArea(id, 8.55, 47.385, 0.1, { admin_level: String(level), name: "x", ...extra }),
    type: "relation",
  });
  stubServices({
    overpass: () => ({
      elements: [
        listed(1, 4, { "ISO3166-2": "CH-ZH" }),
        ...[2, 3].map((id) => listed(id, 9)),
        ...[4, 5].map((id) => listed(id, 10)),
      ],
    }),
    qlever: (query) =>
      query.includes("admin_level 9")
        ? qlever(
            { s: "relation/2", name: "Kreis 1", wkt: wkt(8.5, 47.35, 8.55, 47.42) },
            { s: "relation/3", name: "Kreis 2", wkt: wkt(8.55, 47.35, 8.6, 47.42) },
          )
        : // The quarters cover only half of it.
          qlever(
            { s: "relation/4", name: "Enge", wkt: wkt(8.5, 47.35, 8.52, 47.42) },
            { s: "relation/5", name: "City", wkt: wkt(8.52, 47.35, 8.55, 47.42) },
          ),
  });
  expect(await findRegionSets(fetchContext())).toEqual([{ id: "9", name: "Kreis", count: 2 }]);
});

it("drafts with sets of about a dozen regions", () => {
  const set = (id: string, count: number) => ({ id, name: id, count });
  const sets = [set("4", 2), set("6", 12), set("8", 135), set("10", 2131)];
  expect(draftSets(sets, 2).map((s) => s.id)).toEqual(["6", "8"]);
  expect(draftSets([set("7", 2)], 2)).toHaveLength(1);
});

it("keeps region names that say nothing without their start", () => {
  const kreise = ["Kreis 2", "Kreis 3", "Kreis 4"];
  expect(withoutSharedStart(kreise)).toEqual(kreise);
  const paris = ["Quartier d'Auteuil", "Quartier Gaillon", "Quartier de Bercy"];
  expect(withoutSharedStart(paris)).toEqual(paris);
});

// ── Lines ──────────────────────────────────────────────────────────────────

it("joins the pieces of a line, cut to the play area with some room for its simplified border", () => {
  const piece = (line: string, path: string) => ({ ref: path, line, path: pts(path) });
  const lines = assembleLines(
    [
      piece("Rail", "8.4,47.38 8.55,47.38"),
      piece("Rail", "8.55,47.38 8.7,47.38"),
      // Wiggles ±25 m along the eastern border.
      piece("Border River", "8.5997,47.36 8.6003,47.37 8.5997,47.38 8.6003,47.39 8.5997,47.4"),
      piece("Outside", "8.65,47.38 8.75,47.38"),
    ],
    { playArea: zurich() },
    0,
  );
  expect(lines.map((l) => [l.name, l.geometry.type])).toEqual([
    ["Border River", "LineString"],
    ["Rail", "MultiLineString"],
  ]);
  const lngs = (lines[1].geometry.coordinates as number[][][]).flat().map(([lng]) => lng);
  expect(Math.min(...lngs)).toBeGreaterThan(8.497);
  expect(Math.max(...lngs)).toBeLessThan(8.603);
});

// ── Search ─────────────────────────────────────────────────────────────────

const found = (
  osm_id: number,
  name: string,
  osm_value: string,
  type: string,
  size: number,
  countrycode: string,
) => ({
  osm_type: "R",
  osm_id,
  osm_key: "place",
  osm_value,
  type,
  name,
  countrycode,
  extent: [8, 47 + size, 8 + size, 47] as [number, number, number, number],
});

it("puts the city people mean first, not a village or canton of the same name", () => {
  const ranked = rankPlaces("zurich", [
    found(1, "Zurich", "village", "city", 0.01, "US"),
    found(2, "Zurich", "village", "city", 0.03, "NL"),
    found(3, "Zürich", "state", "state", 0.6, "CH"),
    found(4, "Zürich", "city", "city", 0.15, "CH"),
    found(5, "Zürich", "administrative", "city", 0.151, "CH"), // The same, as a municipality.
    found(6, "Zuera", "town", "city", 0.01, "ES"),
  ]);
  expect(ranked.map((p) => [p.id, p.kind])).toEqual([
    ["R4", "City"],
    ["R3", "Region"],
    ["R2", "Village"],
    ["R1", "Village"],
  ]);
  expect(
    rankPlaces("switzerland", [found(7, "Schweiz", "country", "country", 4, "CH")])[0],
  ).toEqual(expect.objectContaining({ name: "Switzerland", where: "" }));
});

it("leaves out parts of a place across an ocean, but not its islands", () => {
  const shape = (...boxes: number[][]): MultiPolygonGeometry => ({
    type: "MultiPolygon",
    coordinates: boxes.map(([w, s, e, n]) => [box(w, s, e, n)]),
  });
  const island = [4, 53.2, 4.2, 53.3];
  const netherlands = shape([4, 51, 7, 53], island, [-68.4, 12, -68.2, 12.2]);
  expect(withoutFarParts(netherlands).coordinates).toHaveLength(2);
  // Tokyo's far islands have more sea than the city has land.
  const tokyo = shape([139, 35.5, 139.9, 35.9], [141, 26, 143, 28]);
  expect(withoutFarParts(tokyo, [139.7, 35.7])).toMatchObject({ type: "Polygon" });
});

it("joins a city and the towns around it without gaps between them", () => {
  const { coordinates, type } = joinShapes(
    areaOf(box(8, 47, 8.1, 47.1), box(8.1, 47, 8.2, 47.1)).features.map((f) => f.geometry),
  );
  expect(type).toBe("Polygon");
  expect(coordinates).toHaveLength(1);
});
