import { afterEach, expect, it, vi } from "vitest";

import {
  buildBatchedPoiOverpassQuery,
  buildStationOverpassQuery,
  buildValidatedDrawnPlayArea,
  dedupePointItems,
  DEFAULT_OVERPASS_ENDPOINTS,
  expandBoundsKm,
  fetchPoiLayersFromOsm,
  fetchRawPoiQueryFromOsm,
  fetchStationsFromOsm,
  fetchStationsFromTransitous,
  matchesOsmPredicates,
  parseSimpleOsmFilter,
  runOverpassQuery,
  searchPlaces,
  thinStationsBySpacing,
  TRANSITOUS_STOPS_URL,
  validateCustomOsmFilter,
} from "@/lib/creator/overpass";
import {
  convertDistanceUnit,
  getOsmFiltersForStationTypes,
  getTransitousModesForStationTypes,
} from "@/lib/creator/presets";

import {
  box,
  MUSEUM,
  osmNode,
  osmWay,
  station,
  stubFetch,
  triangle,
  zurich,
  ZURICH_BOUNDS,
} from "./helpers/creatorFixtures";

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
  ['["name"~"^Central$"]', { name: "Central" }, true],
])("filter %s on %o matches: %s", (filter, tags, matches) => {
  expect(matchesOsmPredicates(tags, parseSimpleOsmFilter(filter)!)).toBe(matches);
});

it("custom OSM filters reject Overpass QL injection and malformed input", () => {
  const filters = ['["historic"="castle"]', '["tourism"="museum"];out;', "tourism=museum", ""];
  expect(filters.map((f) => validateCustomOsmFilter(f).ok)).toEqual([true, false, false, false]);
});

it("dedupePointItems merges same-name points within range, any name only when very near", () => {
  const uids = (items: ReturnType<typeof station>[], options: object) => {
    const r = dedupePointItems(items, options);
    return [r.items.map((i) => i.uid), r.mergedCount];
  };
  const zurichHb = [
    station("1", "Zürich HB", 8.5402, 47.3779),
    station("2", "Zurich HB", 8.5408, 47.3782), // ~55 m away, same normalized name
    station("3", "Zurich HB", 8.56, 47.39), // > 1.5 km away
    station("4", "Different Name Same Spot", 8.54025, 47.37792), // ~5 m away
  ];
  expect(uids(zurichHb, { sameNameMeters: 250, nearCoordMeters: 25 })).toEqual([["1", "3"], 2]);
  // Non-Latin names; and at 65°N, 0.035° longitude is ~1,645 m.
  const tokyo = [station("1", "東京", 139.7671, 35.6812), station("2", "東京", 139.7671, 35.6822)];
  expect(uids(tokyo, { sameNameMeters: 250 })).toEqual([["1"], 1]);
  const nordic = [station("1", "Town", 25, 65), station("2", "Town", 25.035, 65)];
  expect(uids(nordic, { sameNameMeters: 2000 })).toEqual([["1"], 1]);
});

it("drops stations outside the play area and prefers nodes over ways of the same station", async () => {
  stubFetch({
    elements: [
      osmNode(1, 8.4, 47.38, { name: "Outside Stop" }),
      osmWay(2, 8.5406, 47.3781, { name: "Main Station" }),
      osmNode(3, 8.5402, 47.3779, { name: "Main Station" }),
      osmNode(4, 8.55, 47.39, { name: "North Stop" }),
    ],
  });
  const result = await fetchStationsFromOsm({
    filters: ['["railway"="station"]'],
    playArea: zurich(),
    dedupeMeters: 250,
  });
  expect(result).toMatchObject({ outsideCount: 1, mergedCount: 1 });
  expect(result.stations.map((s) => [s.name, s.osmId])).toEqual([
    ["Main Station", "node/3"],
    ["North Stop", "node/4"],
  ]);
});

it("fetches several POI layers in one query and keeps only notable ones when asked", async () => {
  const calls = stubFetch({
    elements: [
      osmNode(10, 8.54, 47.37, { tourism: "museum", name: "Kunsthaus", wikidata: "Q123" }),
      osmNode(11, 8.55, 47.38, { tourism: "museum", name: "Tiny Plaque Museum" }),
      osmWay(12, 8.53, 47.36, { amenity: "hospital", name: "University Hospital" }),
    ],
  });
  const result = await fetchPoiLayersFromOsm({
    layers: [
      { ...MUSEUM, notableOnly: true },
      { id: "hospital", name: "Hospital", osmFilter: '["amenity"="hospital"]' },
    ],
    playArea: zurich(),
    bufferKm: 2,
  });
  expect(calls).toHaveLength(1);
  expect(result.byLayerId.museum.map((m) => m.name)).toEqual(["Kunsthaus"]);
  expect(result.byLayerId.hospital.map((h) => h.name)).toEqual(["University Hospital"]);
});

it("clips POIs to the play-area polygon plus margin, not its bounding box", async () => {
  stubFetch({
    elements: [
      osmNode(21, 8.52, 47.36, { tourism: "museum", name: "Inside" }),
      osmNode(22, 8.56, 47.39, { tourism: "museum", name: "Near Border" }), // ~1.5 km outside
      osmNode(23, 8.595, 47.415, { tourism: "museum", name: "Far Corner" }), // ~4 km outside
    ],
  });
  const museums = async (bufferKm: number) =>
    (
      await fetchPoiLayersFromOsm({
        layers: [MUSEUM],
        playArea: triangle(),
        bufferKm,
      })
    ).byLayerId.museum.map((m) => m.name);
  expect(await museums(0)).toEqual(["Inside"]);
  expect(await museums(2)).toEqual(["Inside", "Near Border"]);
});

it("expands bounds on every side", () => {
  const [w, s, e, n] = expandBoundsKm(ZURICH_BOUNDS, 2);
  expect([w < 8.5, s < 47.35, e > 8.6, n > 47.42]).toEqual([true, true, true, true]);
});

it("fails over across the Overpass mirrors in order on 504 and 429", async () => {
  const [first, second, third] = DEFAULT_OVERPASS_ENDPOINTS;
  const calls = stubFetch((url: string) =>
    url === first || url === second
      ? new Response("", { status: url === first ? 504 : 429 })
      : { elements: [osmNode(1, 8.54, 47.37)] },
  );
  const res = await runOverpassQuery("[out:json];node(1);out;");
  expect(calls.map((c) => c.url)).toEqual([...DEFAULT_OVERPASS_ENDPOINTS]);
  expect(res.endpoint).toBe(third);
  expect(res.elements).toHaveLength(1);
});

it("runs custom Overpass QL for stations and raw POI fetches", async () => {
  const calls = stubFetch({
    elements: [
      osmNode(50, 8.54, 47.37, { name: "Custom Spot" }),
      osmWay(51, 8.5401, 47.3701, { name: "Custom Spot" }),
      osmNode(52, 8.4, 47.37, { name: "Outside Spot" }),
    ],
  });
  const customQl = "[out:json];node[custom=yes](47.35,8.5,47.42,8.6);out;";
  const stations = await fetchStationsFromOsm({
    filters: [],
    playArea: zurich(),
    rawQueryOverride: customQl,
  });
  expect(decodeURIComponent(calls[0].body)).toContain(customQl);
  expect(stations.stations.map((s) => s.name)).toEqual(["Custom Spot"]);
  expect(stations).toMatchObject({ outsideCount: 1, mergedCount: 1 });
  const pois = await fetchRawPoiQueryFromOsm({ query: customQl });
  expect(pois.items.map((i) => i.name)).toEqual(["Custom Spot", "Outside Spot"]);

  const notable = buildBatchedPoiOverpassQuery(
    [{ id: "park", name: "Park", osmFilter: '["leisure"="park"]', notableOnly: true }],
    ZURICH_BOUNDS,
  );
  expect(notable).toContain('["wikidata"]');
  expect(notable).toContain('["wikipedia"]');
});

it("searchPlaces reads Nominatim polygons and falls back to the bounding box", async () => {
  stubFetch([
    {
      place_id: 1,
      osm_type: "relation",
      osm_id: 100,
      name: "Zurich",
      display_name: "Zurich, Switzerland",
      type: "administrative",
      geojson: { type: "Polygon", coordinates: [box(8.45, 47.32, 8.62, 47.43)] },
    },
    {
      place_id: 2,
      name: "Small Village",
      display_name: "Small Village",
      boundingbox: ["47.3", "47.32", "8.4", "8.42"],
    },
  ]);
  const [city, village, ...rest] = await searchPlaces("Zurich");
  expect(rest).toEqual([]);
  expect(city.name).toBe("Zurich");
  expect(city.playArea.features[0].geometry.type).toBe("Polygon");
  expect(village).toMatchObject({ name: "Small Village", bounds: [8.4, 47.3, 8.42, 47.32] });
});

it("a drawn play area must be a simple polygon", () => {
  const draw = (...pts: [number, number][]) => buildValidatedDrawnPlayArea(pts);
  expect(draw([47.35, 8.5], [47.35, 8.6], [47.42, 8.6], [47.42, 8.5]).ok).toBe(true);
  expect(draw([47.35, 8.5], [47.36, 8.51], [47.37, 8.52])).toMatchObject({
    ok: false,
    error: expect.stringContaining("straight line"),
  });
  expect(draw([47.35, 8.5], [47.42, 8.6], [47.35, 8.6], [47.42, 8.5])).toMatchObject({
    ok: false,
    error: expect.stringContaining("cross each other"),
  });
});

it("maps station types to Transitous modes and Overpass queries", () => {
  const rail = "HIGHSPEED_RAIL LONG_DISTANCE NIGHT_RAIL REGIONAL_FAST_RAIL REGIONAL_RAIL";
  expect(getTransitousModesForStationTypes(["rail", "suburban", "metro", "ferry"])).toEqual(
    `${rail} SUBURBAN SUBWAY FERRY`.split(" "),
  );
  // Stops are nodes...
  const stops = buildStationOverpassQuery(
    ['["highway"="bus_stop"]', '["railway"="tram_stop"]'],
    ZURICH_BOUNDS,
  );
  for (const part of ["[timeout:25]", 'node["highway"="bus_stop"]', 'node["railway"="tram_stop"]'])
    expect(stops).toContain(part);
  expect(stops).toContain("out qt;");
  expect(stops).not.toContain("nwr");
  // ...but stations can be mapped as areas (Charlotte's 7th Street): nwr + center.
  const stations = buildStationOverpassQuery(
    getOsmFiltersForStationTypes(["metro", "ferry"]),
    ZURICH_BOUNDS,
  );
  expect(stations).toContain('nwr["railway"="station"]["station"="subway"]');
  expect(stations).toContain('nwr["amenity"="ferry_terminal"]');
  expect(stations).toContain("out center tags;");
  // Light rail is listed under Tram.
  expect(getOsmFiltersForStationTypes(["tram"])).toEqual(
    expect.arrayContaining([
      '["railway"="station"]["station"="light_rail"]["disused"!="yes"]["abandoned"!="yes"]',
      '["railway"="station"]["light_rail"="yes"]["disused"!="yes"]["abandoned"!="yes"]',
    ]),
  );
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

it("fetches grouped stops, clips them and prefers mixed-case names", async () => {
  const stop = (name: string, stopId: string, lat: number, lon: number, importance: number) => ({
    name,
    stopId,
    lat,
    lon,
    importance,
    modes: ["SUBURBAN"],
  });
  const calls = stubFetch([
    stop("Outside Station", "ext-1", 47.38, 8.4, 0.05),
    // Cross-feed duplicate whose ALL-CAPS name comes first.
    { ...stop("ZUERICH HB", "it-8503000", 47.378, 8.54, 0.0734), modes: ["LONG_DISTANCE"] },
    {
      ...stop("Zürich HB", "ch-8503000", 47.37805, 8.5401, 0.0734),
      modes: ["REGIONAL_RAIL", "SUBURBAN"],
    },
    stop("Zürich Stadelhofen", "ch-8503003", 47.3667, 8.5485, 0.02),
  ]);
  const result = await fetchStationsFromTransitous({
    modes: ["REGIONAL_RAIL", "SUBURBAN"],
    playArea: zurich(),
    dedupeMeters: 250,
    preferEnglishName: true,
  });
  expect(calls).toHaveLength(1);
  const url = new URL(calls[0].url);
  expect(`${url.origin}${url.pathname}`).toBe(TRANSITOUS_STOPS_URL);
  expect(Object.fromEntries(url.searchParams)).toMatchObject({
    grouped: "true",
    modes: "REGIONAL_RAIL,SUBURBAN",
    language: "en",
    min: "47.35,8.5",
    max: "47.42,8.6",
  });
  expect(result).toMatchObject({ outsideCount: 1, mergedCount: 1 });
  expect(result.stations.map((s) => [s.name, s.osmId])).toEqual([
    ["Zürich HB", "transitous:ch-8503000"],
    ["Zürich Stadelhofen", "transitous:ch-8503003"],
  ]);
});

it("ranks a hub's stop by the requested modes, so a bus-only fetch thins it like a bus stop", async () => {
  stubFetch([
    { name: "Hub Station", stopId: "hub", lat: 47.38, lon: 8.54, modes: ["BUS", "TRAM"] },
  ]);
  const { stations } = await fetchStationsFromTransitous({ modes: ["BUS"], playArea: zurich() });
  expect(stations[0].modePriority).toBe(1);
  // An existing (custom) zone 50 m away now thins the fetched duplicate.
  const existing = station("old", "Hub", 8.54, 47.3804, { custom: true });
  const thinned = thinStationsBySpacing([existing, ...stations], {
    minSpacingMeters: 400,
    busOnly: true,
  });
  expect(thinned.stations.filter((s) => s.enabled).map((s) => s.uid)).toEqual(["old"]);
});

it("explains a Transitous 422 (too many stops)", async () => {
  stubFetch(new Response(JSON.stringify({ error: "too many stops" }), { status: 422 }));
  await expect(fetchStationsFromTransitous({ modes: ["BUS"], playArea: zurich() })).rejects.toThrow(
    /Too many stops.*OpenStreetMap/i,
  );
});

it("thins dense stops by spacing, favouring rail/tram hubs, importance and manual stops", () => {
  // Along a north-south corridor; 0.001° lat is ~111 m.
  const stop = (uid: string, lat: number, modePriority: number, importance: number) =>
    station(uid, uid, -80.84, lat, { modePriority, importance });
  const stops = [
    stop("bus-1", 35.22, 1, 0.00001),
    stop("tram-1", 35.2205, 3, 0.000001), // ~55 m from bus-1
    stop("tram-2", 35.222, 3, 0.000001), // ~167 m from tram-1
    stop("bus-2", 35.2225, 1, 0.00002), // ~55 m from tram-2
    stop("bus-3", 35.2265, 1, 0.00005), // ~500 m from tram-2
    stop("bus-4", 35.2275, 1, 0.00001), // ~111 m from bus-3
    station("manual-1", "Custom Stop", -80.84, 35.2276, { custom: true }), // manual always survives
  ];
  const kept = (r: ReturnType<typeof thinStationsBySpacing>) =>
    r.stations.filter((s) => s.enabled).map((s) => s.uid);
  // manual-1 is ~122 m from bus-3, so it disables bus-3 and bus-4.
  const all = thinStationsBySpacing(stops, { minSpacingMeters: 400, busOnly: false });
  expect(kept(all)).toEqual(["tram-1", "manual-1"]);
  expect(all).toMatchObject({ keptCount: 2, disabledCount: 5 });
  // busOnly protects every tram stop and thins only buses.
  const busOnly = thinStationsBySpacing(stops, { minSpacingMeters: 400, busOnly: true });
  expect(kept(busOnly)).toEqual(["tram-1", "tram-2", "manual-1"]);
  // Spacing 0 restores every stop.
  const restored = thinStationsBySpacing(all.stations, { minSpacingMeters: 0 });
  expect(restored).toMatchObject({ keptCount: stops.length, disabledCount: 0 });
  expect(restored.stations.every((s) => s.enabled)).toBe(true);
});
