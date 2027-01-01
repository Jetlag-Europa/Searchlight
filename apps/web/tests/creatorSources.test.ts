import type { MultiPolygonGeometry } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { afterEach, expect, it, vi } from "vitest";

import { categoryOf } from "@/lib/creator/catalogue";
import { landInBox } from "@/lib/creator/geometry/land";
import { coreName } from "@/lib/creator/names";
import { askOverpass } from "@/lib/creator/overpass";
import { areaQuery } from "@/lib/creator/sources/areaShape";
import { withoutSea } from "@/lib/creator/sources/coast";
import { distinctNames } from "@/lib/creator/sources/distinctNames";
import {
  type Fame,
  type FoundPlace,
  isClearlyMeant,
  rankPlaces,
  suggestPlaces,
} from "@/lib/creator/sources/geocode";
import { assembleLines, loadLines } from "@/lib/creator/sources/lines";
import { askRegions, TOWNS } from "@/lib/creator/sources/osmRegions";
import { overpassFilters, sparqlFilters } from "@/lib/creator/sources/osmTags";
import { joinShapes, loadOutline, withoutFarParts } from "@/lib/creator/sources/outlines";
import { placeRule } from "@/lib/creator/sources/placeRule";
import { isPlaceCategory, loadPlaces } from "@/lib/creator/sources/places";
import { fillGaps, withDistinctNames } from "@/lib/creator/sources/regionGaps";
import { regionWord, withoutSharedStart } from "@/lib/creator/sources/regionNames";
import {
  draftSets,
  findRegionSets,
  loadRegions,
  type RegionSet,
} from "@/lib/creator/sources/regions";
import { loadStations } from "@/lib/creator/sources/stations";
import { namesOnMap, withoutPlatforms } from "@/lib/creator/sources/stations/names";
import { lineNames } from "@/lib/creator/sources/stations/osm";
import type { LineRule, PlaceRule, PlaceSource } from "@/lib/creator/sources/types";
import { forgetWikipedias } from "@/lib/creator/sources/wikipedias";
import type { Place, Station } from "@/lib/creator/state/doc";

import {
  areaOf,
  box,
  fetchContext,
  osmNode,
  osmWay,
  pts,
  qlever,
  station,
  stubServices,
  triangle,
  zurich,
} from "./helpers/creatorFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  forgetWikipedias();
});

const ringArea = (ring: number[][]) =>
  Math.abs(ring.slice(1).reduce((sum, [x, y], i) => sum + ring[i][0] * y - x * ring[i][1], 0)) / 2;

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
              tag_name: "Inside",
              tag_name_en: "In",
              at: "POINT(8.52 47.36)",
              wikidata: "Q1",
            },
            {
              s: "node/2",
              key: "tourism",
              value: "museum",
              tag_name: "Corner",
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

it("lists a town whose neighbour bends around it", async () => {
  // The middle of the bent one is outside of it, so its nearest corner is on their border.
  const bent = "8.5 47.36,8.54 47.36,8.54 47.4,8.53 47.4,8.53 47.37,8.5 47.37,8.5 47.36";
  const inner = "8.5 47.37,8.53 47.37,8.53 47.4,8.5 47.4,8.5 47.37";
  const town = (id: number, name: string, ring: string) => ({
    ...{ s: `relation/${id}`, name, level: "7", wkt: `POLYGON((${ring}))` },
  });
  stubServices({ qlever: () => qlever(town(1, "Bent", bent), town(2, "Inner", inner)) });
  const area = areaQuery(zurich(), 0);
  const towns = await askRegions(`${TOWNS}7`, area, new AbortController().signal);
  expect(towns.map((t) => t.name).sort()).toEqual(["Bent", "Inner"]);
});

it("never calls two places the same, whatever is near them", () => {
  const at = (lng: number, lat: number, street?: string) => ({
    ...{ name: "Livia", lng, lat },
    tags: street ? { "addr:street": street } : ({} as Record<string, string>),
  });
  const stations = [
    { name: "Clifton", lng: 8.54, lat: 47.38 },
    { name: "Swinton", lng: 8.552, lat: 47.38 },
  ];
  expect(distinctNames([at(8.54, 47.379), at(8.5, 47.38, "High Street")], stations)).toEqual([
    "Livia (Clifton)",
    "Livia (High Street)",
  ]);
  // Both are nearest to Clifton: then the next station, the direction, and a number.
  expect(distinctNames([at(8.535, 47.379), at(8.5, 47.38)], [stations[0]])).toEqual([
    "Livia (Clifton, east)",
    "Livia (Clifton, west)",
  ]);
  const three = [at(8.54, 47.37), at(8.54, 47.36), at(8.54, 47.355)];
  expect(new Set(distinctNames(three, stations)).size).toBe(3);
  expect(distinctNames([at(8.1, 47), at(8.1, 47.2)], stations)).toEqual([
    "Livia (south)",
    "Livia (north)",
  ]);
});

it("asks for each Wikipedia count once, and doesn't take an unknown one for 0", async () => {
  const gallery = (id: number, lng: number, name: string, wikidata: string) =>
    osmNode(id, lng, 47.38, { tourism: "gallery", name, wikidata });
  const load = async (galleries: unknown[], counts?: () => unknown) => {
    const calls = stubServices({ overpass: () => ({ elements: galleries }), qlever: counts });
    const found = await loadPlaces(categories("museum"), fetchContext());
    return {
      names: shown(found.get("museum")),
      lacking: found.lacking.get("museum"),
      asked: calls.filter((c) => /qlever|wikidata/.test(c.url)).length,
    };
  };
  const count = (item: string, n: string) => () => qlever({ item, count: n });
  const known = gallery(1, 8.52, "Whitworth", "Q1");
  const added = gallery(2, 8.55, "Unheard of", "Q2");
  expect((await load([known], count("Q1", "20"))).names).toEqual(["Whitworth"]);
  expect(await load([known])).toEqual({ names: ["Whitworth"], asked: 0 });
  // Unknown is doubtful, and said to be; known to be nothing is out.
  expect(await load([known, added])).toMatchObject({
    names: ["Whitworth", "(Unheard of)"],
    lacking: ["Wikipedia"],
  });
  expect((await load([known, added], count("Q2", "0"))).names).toEqual(["Whitworth"]);
});

it("fails with the wait a service asked for when no source answers", async () => {
  stubServices({
    qlever: () => new Response("busy", { status: 429, headers: { "Retry-After": "18" } }),
  });
  const failed = await loadPlaces(categories("museum"), fetchContext());
  expect(() => failed.get("museum")).toThrow(expect.objectContaining({ retryAfter: 18 }));
});

it("leaves Overpass alone for a while after too many requests, and asks QLever at once", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  let isQleverUp = true;
  const row = { s: "node/1", key: "tourism", value: "museum", tag_name: "Small Museum" };
  const calls = stubServices({
    overpass: () => new Response("rate_limited", { status: 429 }),
    qlever: () => (isQleverUp ? qlever({ ...row, at: "POINT(8.54 47.37)" }) : undefined),
  });
  const load = async () => (await loadPlaces(categories("museum"), fetchContext())).get("museum");
  const asked = () => calls.filter((c) => c.url.includes("overpass")).length;

  expect(shown(await load())).toEqual(["Small Museum"]);
  expect(asked()).toBe(1);
  vi.setSystemTime(Date.now() + 20_000);
  expect(shown(await load())).toEqual(["Small Museum"]);
  isQleverUp = false;
  await expect(load()).rejects.toMatchObject({ retryAfter: 10 });
  expect(asked()).toBe(1);
  vi.setSystemTime(Date.now() + 10_000);
  await expect(load()).rejects.toMatchObject({ retryAfter: 30 });
  expect(asked()).toBe(2);
});

it("keeps the longer Retry-After when two Overpass requests are rate limited", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  let count = 0;
  const calls = stubServices({
    overpass: () =>
      new Response("", {
        status: 429,
        headers: { "Retry-After": ++count === 1 ? "90" : "15" },
      }),
  });
  const ask = () => askOverpass("node(1);out;", fetchContext().signal);
  await Promise.allSettled([ask(), ask()]);
  expect(count).toBe(2);
  vi.setSystemTime(Date.now() + 40_000);
  await expect(ask()).rejects.toMatchObject({ retryAfter: 50 });
  expect(calls).toHaveLength(2);
});

it.each(["fails", "returns a partial answer", "is slow"])(
  "asks QLever first for a while when Overpass %s",
  async (how) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let answerLate = () => {};
    let overpass: () => unknown = () =>
      how === "returns a partial answer"
        ? { elements: [], remark: "timeout" }
        : how === "fails"
          ? undefined
          : new Promise((resolve) => (answerLate = () => resolve({ elements: [] })));
    const row = { s: "node/1", key: "tourism", value: "museum", tag_name: "Small Museum" };
    const calls = stubServices({
      overpass: () => overpass(),
      qlever: () => qlever({ ...row, at: "POINT(8.54 47.37)" }),
    });
    const load = async () => {
      const before = calls.length;
      const found = loadPlaces(categories("museum"), fetchContext());
      // Moves the clock itself, by little.
      await vi.waitFor(() => expect(calls.length).toBeGreaterThan(before));
      await vi.advanceTimersByTimeAsync(4000);
      expect(shown((await found).get("museum"))).toEqual(["Small Museum"]);
      return calls.slice(before).map((c) => new URL(c.url).hostname);
    };

    expect(await load()).toEqual(["overpass-api.de", "qlever.dev"]);
    answerLate();
    expect(await load()).toEqual(["qlever.dev"]);
    await vi.advanceTimersByTimeAsync(30_000);
    overpass = () => ({
      elements: [osmNode(1, 8.54, 47.37, { tourism: "museum", name: "Small Museum" })],
    });
    expect(await load()).toEqual(["overpass-api.de"]);
  },
);

it("lists a place once that is mapped in two languages, or with its operator's name", async () => {
  const hospital = (id: number, lng: number, name: string, english?: string) =>
    osmArea(id, lng, 47.38, 0.0002, {
      ...{ amenity: "hospital", emergency: "yes", name },
      ...(english && { "name:en": english }),
    });
  stubServices({
    overpass: () => ({
      elements: [
        hospital(1, 8.52, "京都第一赤十字病院", "Red Cross Hospital"),
        hospital(2, 8.523, "京都第一赤十字病院"),
        hospital(3, 8.54, "京都南病院"),
        hospital(4, 8.5404, "総合病院京都南病院"),
        // Near each other, but two.
        hospital(5, 8.56, "St. Mary Hospital"),
        hospital(6, 8.5604, "St. Anna Hospital"),
      ],
    }),
  });
  const ctx = fetchContext({ englishNames: true });
  const found = await loadPlaces(categories("hospital"), ctx);
  expect(shown(found.get("hospital")).sort()).toEqual([
    "Red Cross Hospital",
    "St. Anna Hospital",
    "St. Mary Hospital",
    "京都南病院",
  ]);
});

it("takes places from several sources, and does without one that fails", async () => {
  const at = { lng: 8.55, lat: 47.38, area: 0 };
  const register: PlaceSource = {
    name: "Register",
    has: ({ id }) => id !== "castle",
    // Whatever another source calls a museum is one: it has no tags to judge by.
    find: async () => new Map([["museum", [{ ref: "city/1", name: "Old Mill", ...at }]]]),
  };
  const broken: PlaceSource = {
    name: "Broken",
    has: () => true,
    find: () => Promise.reject(new Error("down")),
  };
  const wanted = categories("museum", "castle");
  const load = (...sources: PlaceSource[]) => loadPlaces(wanted, fetchContext(), { sources });

  const found = await load(register, broken);
  expect(shown(found.get("museum"))).toEqual(["Old Mill"]);
  expect(found.lacking.get("museum")).toEqual(["Broken"]);
  expect(() => found.get("castle")).toThrow("down");
  // The first source is the one that counts.
  const other = await load(broken, register);
  expect(() => other.get("museum")).toThrow("down");
});

it.each([
  ["cinema", { name: "Chamwas Video Show" }, true],
  ["cinema", { name: "Kino International" }, false],
  ["hospital", { name: "アルマジロ動物病院" }, true],
  ["hospital", { name: "Clinique Dentaire Cartier" }, true],
  ["hospital", { name: "Hôpital Notre-Dame" }, false],
  ["hospital", { name: "Taipei Veterans General Hospital", emergency: "yes" }, false],
  ["park", { name: "Dreiecksplatz" }, true],
  ["park", { name: "Parc La Fontaine", wikidata: "Q1" }, false],
  ["library", { name: "Little Library" }, true],
  ["museum", { name: "Museum" }, true],
  ["museum", { name: "Bay State Model Railroad Museum", website: "x" }, true],
  ["museum", { name: "Phillips School" }, true],
  ["museum", { name: "Uhrenmuseum" }, false],
  ["library", { name: "Boston Latin High School Library" }, true],
  ["hospital", { name: "Bolton Hospice" }, true],
  ["hospital", { name: "臺北市立聯合醫院" }, false],
])("has %s %j as an extra: %s", async (id, tags, isExtra) => {
  const kind = { museum: "tourism", park: "leisure" }[id] ?? "amenity";
  stubServices({
    overpass: () => ({ elements: [osmNode(1, 8.54, 47.37, { [kind]: id, ...tags })] }),
  });
  const [place] = (await loadPlaces(categories(id), fetchContext())).get(id);
  expect(Boolean(place.extra)).toBe(isExtra);
});

it("counts a famous nature reserve that everyone calls a park, but no car park", async () => {
  const reserve = { leisure: "nature_reserve" };
  stubServices({
    overpass: () => ({
      elements: [
        osmArea(1, 8.55, 47.38, 0.01, { ...reserve, name: "Parc du Mont-Royal", wikidata: "Q1" }),
        osmArea(2, 8.52, 47.38, 0.01, { ...reserve, name: "Some marsh", wikidata: "Q2" }),
        osmArea(3, 8.58, 47.38, 0.01, { leisure: "park", name: "RCMRD CAR PARKING" }),
      ],
    }),
  });
  const found = await loadPlaces(categories("park"), fetchContext());
  expect(shown(found.get("park"))).toEqual(["Parc du Mont-Royal"]);
});

it.each([
  // In Manchester a few hills are known among dozens of mosses and gardens.
  ["a few known hills among many", [3, 270], [40, 200], false],
  ["known hills no higher than a mound, as in Berlin", [12, 100], [10, 50], false],
  ["Zürich's", [5, 700], [4, 520], true],
])("drafts mountains or not: %s", (_, [known, high], [others, low], isDrafted) => {
  const peak = (ele: number, wikidata?: string) => ({
    ...{ ref: `${ele}`, name: "Hill", lng: 8, lat: 47, area: 0, wikipedias: 0 },
    tags: { ele: String(ele), ...(wikidata && { wikidata }) },
  });
  const { draftWhen } = categoryOf("mountain")!.source as PlaceRule;
  const peaks = [
    ...Array.from({ length: known }, () => peak(high, "Q1")),
    ...Array.from({ length: others }, () => peak(low)),
  ];
  expect(draftWhen!(peaks)).toBe(isDrafted);
});

it("looks for the same tags with both services", () => {
  const tags = {
    railway: ["station", "halt"],
    amenity: ["ferry_terminal"],
    "garden:type": ["a.b"],
  };
  expect(overpassFilters(tags)).toEqual([
    '[railway~"^(station|halt)$"]',
    "[amenity=ferry_terminal]",
    '["garden:type"="a.b"]',
  ]);
  expect(sparqlFilters(tags).map((s) => /VALUES \?value \{ (.*?) \}/.exec(s)?.[1])).toEqual([
    '"station" "halt"',
    '"ferry_terminal"',
    '"a.b"',
  ]);
});

it("only lets rules read tags that are asked for", () => {
  placeRule({
    tags: { shop: ["bakery"] },
    reads: ["organic"],
    judge: ({ tags }) => {
      // @ts-expect-error QLever would never send it.
      const { colour } = tags;
      return !colour && tags.shop && tags.organic && tags.wikidata ? "yes" : "no";
    },
    sameWithinMeters: 100,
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
  ["西11丁目駅", "西11丁目"],
])("%s and %s are the same station", (a, b) => {
  expect(coreName(a)).toBe(coreName(b));
});

it.each([
  ["西11丁目", "西18丁目"],
  ["米歇尔-昂热-欧特伊站", "米歇尔-昂热-莫利托站"],
  ["夏尔·米歇尔站", "夏尔·戴高乐站"],
])("%s and %s are two stations", (a, b) => {
  expect(coreName(a)).not.toBe(coreName(b));
});

/** A stop's name and what else it is called → what the map shows. */
const NAMES: [town: string, names: string[], shown: string][] = [
  // Words that belong to the name.
  [
    "London",
    ["Battersea Power Station", "Battersea Power Station Underground Station"],
    "Battersea Power Station",
  ],
  ["Boston", ["Boston Landing", "Boston Landing"], "Boston Landing"],
  ["Boston", ["Boston University East", "BU East"], "Boston University East"],
  ["Boston", ["North Station", "Boston North Station"], "North Station"],
  ["Boston", ["South Station"], "South Station"],
  ["New York", ["Pennsylvania Station"], "Pennsylvania Station"],
  ["Washington", ["Union Station"], "Union Station"],
  ["London", ["London Bridge", "London Bridge Underground Station"], "London Bridge"],
  ["London", ["London Fields"], "London Fields"],
  ["London", ["London City Airport", "London City Airport DLR Station"], "London City Airport"],
  ["London", ["London Fenchurch Street"], "London Fenchurch Street"],
  ["Manchester", ["Manchester Oxford Road"], "Manchester Oxford Road"],
  ["Paris", ["Paris Montparnasse", "Gare Montparnasse"], "Paris Montparnasse"],
  ["Paris", ["Gare de Lyon", "Paris Gare de Lyon"], "Gare de Lyon"],
  ["Taipei", ["Taipei Main Station", "台北車站"], "Taipei Main Station"],
  ["Taipei", ["Taipei Arena"], "Taipei Arena"],
  ["Taipei", ["Taipei City Hall"], "Taipei City Hall"],
  ["Taipei", ["Taipei 101/World Trade Center"], "Taipei 101/World Trade Center"],
  ["Tokyo", ["Tokyo Teleport"], "Tokyo Teleport"],
  ["Kyoto", ["Kyoto Shiyakusho-mae", "京都市役所前"], "Kyoto Shiyakusho-mae"],
  ["Barcelona", ["Barcelona - Sants", "Sants"], "Barcelona - Sants"],
  ["Barcelona", ["Barcelona Sants", "Sants Estació", "Sants"], "Sants"],
  ["İstanbul", ["İstanbul Havalimanı"], "İstanbul Havalimanı"],
  ["Hamilton", ["Hamilton GO Centre"], "Hamilton GO Centre"],
  ["Zürich", ["Zürich HB", "Zürich Hauptbahnhof"], "Zürich HB"],
  ["Zürich", ["Zürich Flughafen", "Flughafen"], "Zürich Flughafen"],
  ["Belgium", ["Rue de la Station"], "Rue de la Station"],
  ["Switzerland", ["Erlach, Brücke"], "Erlach, Brücke"],
  ["Switzerland", ["Station de départ"], "Station de départ"],
  ["Hong Kong", ["Main Street, USA"], "Main Street, USA"],
  ["Manchester", ["Bury, Bolton Street"], "Bury, Bolton Street"],
  ["Tokyo", ["Kamiya Water Bus Station"], "Kamiya Water Bus Station"],
  ["Taiwan", ["Sugar Train High Speed Rail Station"], "Sugar Train High Speed Rail Station"],
  ["Nairobi", ["Nairobi Central Railway Station"], "Nairobi Central"],
  ["London", ["Bank", "Monument"], "Bank"],
  ["London", ["Paddington (H&C Line)-Underground"], "Paddington (H&C Line)-Underground"],
  ["Zürich", ["ETH"], "ETH"],
  ["Boston", ["U Street"], "U Street"],
  ["Kraków", ["Kraków Główny"], "Kraków Główny"],
  ["Kraków", ["Kraków Główny", "Główny"], "Kraków Główny"],
  ["Kraków", ["TAURON Arena Kraków"], "TAURON Arena Kraków"],
  ["Praha", ["Hlavní nádraží", "Praha hlavní nádraží"], "Praha hlavní nádraží"],
  ["Warszawa", ["Warszawa Centralna", "Centralna"], "Warszawa Centralna"],
  ["Zagreb", ["Zagreb Glavni kolodvor", "Glavni kolodvor"], "Zagreb Glavni kolodvor"],
  ["Amsterdam", ["Centraal Station", "Amsterdam Centraal"], "Amsterdam Centraal"],
  ["Berlin", ["Hauptbahnhof", "Berlin Hauptbahnhof"], "Berlin Hauptbahnhof"],
  ["Hamilton", ["GLOVER at HIGHWAY 8"], "Glover at Highway 8"],
  ["Montevideo", ["COCA COLA"], "Coca Cola"],
  ["Nairobi", ["KFS/CID"], "KFS/CID"],
  // Words a source adds.
  ["London", ["Bond Street Underground Station"], "Bond Street"],
  ["London", ["Poplar DLR Station"], "Poplar"],
  ["London", ["London King's Cross", "King's Cross"], "King's Cross"],
  ["London", ["London Liverpool Street", "Liverpool Street"], "Liverpool Street"],
  ["Boston", ["Back Bay Station", "Back Bay"], "Back Bay"],
  ["Montréal", ["STATION ACADIE", "Acadie"], "Acadie"],
  ["Montréal", ["Station Lionel-Groulx", "Lionel-Groulx"], "Lionel-Groulx"],
  ["Berlin", ["S+U Zoologischer Garten Bhf (Berlin)"], "Zoologischer Garten"],
  ["Berlin", ["U Bülowstr. (Berlin)"], "Bülowstr."],
  ["Berlin", ["Berlin Südkreuz", "S Südkreuz Bhf (Berlin)"], "Südkreuz"],
  ["Berlin", ["S Anhalter Bahnhof"], "Anhalter Bahnhof"],
  ["Zürich", ["Zürich, Kreuzplatz"], "Kreuzplatz"],
  ["Zürich", ["Zürich, ETH/Universitätsspital"], "ETH/Universitätsspital"],
  ["Amsterdam", ["Amsterdam, Haarlemmerplein"], "Haarlemmerplein"],
  ["Amsterdam", ["Station RAI", "Amsterdam RAI"], "RAI"],
  ["Milano", ["Duomo M1 M3"], "Duomo"],
  ["Zurich", ["Zürich, Kreuzplatz"], "Kreuzplatz"],
  ["Milano", ["Milano Lambrate", "Stazione Lambrate M2", "Lambrate"], "Lambrate"],
  ["Helsinki", ["Kampin metroasema", "Kampin"], "Kampin"],
  ["Nairobi", ["Donholm Railway Station"], "Donholm"],
  ["Hong Kong", ["Admiralty MTR Station"], "Admiralty"],
  ["Melbourne", ["Stop 14: Burnley Station", "Burnley"], "Burnley"],
  ["Melbourne", ["Stop D11: Waterfront City, Docklands"], "Waterfront City, Docklands"],
  ["東京", ["大展望台駅"], "大展望台"],
  ["京都市", ["五条(京都府)"], "五条"],
  ["İstanbul", ["İSTANBUL(BAKIRKÖY)"], "İstanbul(Bakırköy)"],
  ["Tokyo", ["TOKYO SKYTREE"], "Tokyo Skytree"],
];

it.each(NAMES)("on a map of %s, %j is %s", async (town, [name, ...others], shown) => {
  const stops = [{ name, others, isHeavy: true }];
  expect(await namesOnMap(stops, [town], fetchContext().signal)).toEqual([shown]);
});

it("takes the platforms of a stop for one, whichever way a source numbers them", () => {
  const clean = (...names: string[]) =>
    withoutPlatforms(names.map((name) => ({ name }))).map((s) => s.name);
  const krakow = Array.from({ length: 12 }, (_, i) => `Stop${"abcdefghijkl"[i]} 0${i % 3}`);
  expect(
    clean("Białucha 01", "Białucha 02", "Brama nr 4 01", "Wieczysta 04-91", ...krakow).slice(0, 4),
  ).toEqual([...["Białucha", "Białucha", "Brama nr 4", "Wieczysta"]]);
  // One by itself is a name.
  expect(clean("Bunker 01", "Calle 26", "Terminal 2", "Bay 50th Street")).toEqual([
    ...["Bunker 01", "Calle 26", "Terminal 2", "Bay 50th Street"],
  ]);
  expect(
    clean(
      "Kilbirnie - Stop A",
      "Eastbound Davie St @ Burrard St",
      "Dunbar Loop @ Bay 1",
      "BTS เซนต์หลุยส์;BTS Saint Louis",
      "Eastgate Terminal Platform 1",
      "St Georges Tce Stand 1 -  Cat Id 31",
      "Bracken Road (near 29)",
      "Quirinas 4398_Espelhada",
      "München Hbf Gleis 27-36, Starnberger Bahnhof",
      "Quai de la Gare",
    ),
  ).toEqual([
    "Kilbirnie",
    "Davie St @ Burrard St",
    "Dunbar Loop",
    "BTS เซนต์หลุยส์",
    "Eastgate Terminal",
    "St Georges Tce",
    "Bracken Road",
    "Quirinas 4398",
    "München Hbf, Starnberger Bahnhof",
    "Quai de la Gare",
  ]);
});

it("drops the town where most stations have it, unless another stop has that name", async () => {
  const stops = ["Enge", "Binz", "Oerlikon", "HB", "Seebach"]
    .map((name) => ({ name: `Zürich ${name}`, others: [], isHeavy: true }))
    .concat(["Seebach", "Zürich"].map((name) => ({ name, others: [], isHeavy: false })));
  expect(await namesOnMap(stops, ["Zürich"], fetchContext().signal)).toEqual([
    ...["Enge", "Binz", "Oerlikon", "Zürich HB", "Zürich Seebach", "Seebach", "Zürich"],
  ]);
});

it("reads line names from routes", () => {
  expect(lineNames({ route: "subway", ref: "DT;Z" })).toEqual(["DT", "Z"]);
  expect(lineNames({ route: "subway", name: "Linha Azul" })).toEqual(["Linha Azul"]);
  expect(lineNames({ route: "tram", ref: "109" })).toEqual(["109"]);
  expect(lineNames({ route: "train", ref: "IC 10815" })).toEqual(["IC"]);
  expect(lineNames({ route: "train", ref: "79(NT), U AVO-PSB" })).toEqual(["79", "U"]);
  expect(lineNames({ route: "train", name: "Blackpool North => Manchester Airport" })).toEqual([]);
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

it("reads the same from QLever as from Overpass, buses too", async () => {
  const at = { lng: 8.54, lat: 47.37 };
  const tagged = {
    1: { railway: "station", name: "Zoo", "name:en": "The Zoo", train: "yes" },
    2: { railway: "station", name: "Later", opening_date: "2099-01-01" },
    3: { railway: "station", name: "Shut", abandoned: "yes" },
    4: { railway: "station", name: "Hill", funicular: "yes" },
    5: { railway: "station", name: "Toy", usage: "miniature" },
    6: { highway: "bus_stop", name: "Bus" },
  };
  const places = Object.entries(tagged).map(([id, tags]) => ({ id: Number(id), tags }));
  const load = () => loadStations(fetchContext(), true);
  stubServices({
    overpass: () => ({
      elements: [
        ...places.map(({ id, tags }) => osmNode(id, at.lng + id / 100, at.lat, tags)),
        { type: "relation", id: 9, tags: { type: "route", route: "train", ref: "S9" } },
        { type: "node", id: 1, lon: at.lng + 0.01, lat: at.lat },
      ],
    }),
  });
  const mapped = await load();
  stubServices({
    qlever: (query) =>
      query.includes("osmrel:member")
        ? qlever({
            r: "relation/9",
            tag_route: "train",
            tag_ref: "S9",
            wkt: `POINT(${at.lng + 0.01} ${at.lat})`,
          })
        : qlever(
            ...places.map(({ id, tags }) => ({
              s: `node/${id}`,
              at: `POINT(${at.lng + id / 100} ${at.lat})`,
              // Only what it is asked for.
              ...Object.fromEntries(
                Object.entries(tags)
                  .map(([key, value]) => [`tag_${key.replace(":", "_")}`, value])
                  .filter(([key]) => query.includes(`?${key} `)),
              ),
            })),
          ),
  });
  expect(mapped.map((s) => [s.name, s.lines?.join(), s.unserved])).toEqual([
    // Nobody knows the lines of its buses.
    ["Bus", undefined, undefined],
    ["Hill", undefined, true],
    ["Zoo", "S9", undefined],
  ]);
  expect(await load()).toEqual(mapped);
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

it("knows a station by any of its names, and tells metros from trains", async () => {
  const tagged = (id: number, lon: number, tags: object) =>
    osmNode(id, lon, 47.38, { railway: "station", ...tags });
  stubServices({
    overpass: () => ({
      elements: [
        tagged(1, 8.52, { name: "Kamppi", station: "subway" }),
        tagged(2, 8.54, { name: "臺北", "name:en": "Taipei", train: "yes", wikidata: "Q1" }),
        tagged(3, 8.542, { name: "台北車站", station: "subway", wikidata: "Q1" }),
        tagged(4, 8.56, { name: "Shut" }),
        tagged(5, 8.57, { name: "Planned", construction: "yes" }),
        tagged(6, 8.58, { name: "Later", opening_date: "2099-01-01" }),
        tagged(9, 8.53, { name: "Closed", access: "no" }),
        tagged(10, 8.53, { name: "Embakasi (former station)" }),
        // Light rail here, a tram for the timetable.
        tagged(11, 8.595, { name: "BU East", station: "light_rail" }),
        // One interchange, but two names on the signs.
        tagged(7, 8.505, { name: "Park Street", station: "subway", wikidata: "Q2" }),
        tagged(8, 8.51, { name: "Boylston", station: "subway", wikidata: "Q2" }),
      ],
    }),
    other: () => [
      timetable("Kampin metroasema", 8.521, 47.3805, ["REGIONAL_RAIL"], 0.01),
      timetable("臺北", 8.54, 47.3801, ["LONG_DISTANCE"], 0.1),
      timetable("Boston University East", 8.5953, 47.38, ["TRAM"]),
      timetable("Park Street", 8.505, 47.38, ["SUBWAY"]),
      timetable("Boylston", 8.51, 47.38, ["SUBWAY"]),
    ],
  });
  const stations = await loadStations(fetchContext({ englishNames: true }), false);
  expect(stations.map((s) => [s.name, s.modes?.join(), s.unserved])).toEqual([
    ["Boylston", "metro", undefined],
    ["BU East", "tram", undefined],
    ["Kamppi", "metro", undefined],
    ["Park Street", "metro", undefined],
    ["Shut", "rail", true],
    ["Taipei", "rail,metro", undefined],
  ]);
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
      query.includes("admin_level 6")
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
  const sets = async (zones: Station[]) =>
    (await findRegionSets(fetchContext({ stations: async () => zones }))).map(
      ({ name, count, outside }) => [name, count, outside],
    );
  // Where there are no quarters, the Kreis is one of them.
  expect(await sets([])).toEqual([
    ["Kreis", 2, 0],
    ["Quartier", 3, 0],
  ]);
  const enge = station("a", "Enge", 8.51, 47.38);
  const altstetten = station("b", "Altstetten", 8.58, 47.38);
  // For these zones both are the same question, so the finer one will do, or the one on the map.
  expect(await sets([enge, altstetten])).toEqual([["Quartier", 3, 0]]);
  const onMap = await findRegionSets(fetchContext({ stations: async () => [enge, altstetten] }), [
    "9",
  ]);
  expect(onMap).toMatchObject([{ name: "Kreis", example: "Kreis 1", answers: [0, 1] }]);
  // Most zones would be in no quarter, which makes it the same question again.
  const others = Array.from({ length: 4 }, (_, i) => ({ ...altstetten, uid: `${i}` }));
  expect(await sets([enge, ...others])).toEqual([["Kreis", 2, 0]]);
});

it("gives zones without a region the town around them, or the rest of it", async () => {
  const region = (name: string, w: number, e: number): Place => {
    const [{ geometry }] = areaOf(box(w, 47.35, e, 47.42)).features;
    return { uid: name, ref: name, name, geometry, enabled: true };
  };
  const zones = [8.51, 8.54, 8.58].map((lng, i) => station(`${i}`, "", lng, 47.38));
  const towns = async () => [region("Zurich", 8.5, 8.56), region("Uster", 8.56, 8.6)];
  const unused = () => Promise.reject(new Error("nobody needs a canton"));
  const filled = await fillGaps([region("Enge", 8.5, 8.53)], zurich(), zones, [towns, unused]);
  expect(filled.map((r) => r.name)).toEqual(["Enge", "Rest of Zurich", "Uster"]);
  expect(turf.bbox(filled[1].geometry as never)[0]).toBeCloseTo(8.53);
});

it("tells regions of one name apart by what they are in, and joins the parts of one", async () => {
  const region = (name: string, w: number, e: number): Place => {
    const [{ geometry }] = areaOf(box(w, 47.35, e, 47.42)).features;
    return { uid: `${name}${w}`, ref: `${w}`, name, geometry, enabled: true };
  };
  const cities = async () => [region("Taipei", 8.5, 8.55), region("Keelung", 8.55, 8.6)];
  const districts = [
    ...[8.5, 8.52, 8.56].map((w) => region("Zhongshan", w, w + 0.01)),
    region("Da'an", 8.54, 8.55),
  ];
  expect((await withDistinctNames(districts, [cities])).map((r) => r.name)).toEqual([
    "Zhongshan (Taipei)",
    "Zhongshan (Keelung)",
    "Da'an",
  ]);
});

it.each([
  ["7", ["JP"], ["Uji", "Kumiyama"], "Municipality"],
  ["6", ["HK"], ["Sha Tin District", "Islands District"], "District"],
  ["5", ["AR"], ["Comuna 1", "Comuna 2"], "Comuna"],
  ["6", ["KE"], ["Langata", "Makadara subcounty"], "Subcounty"],
  ["10", ["CA-QC", "CA"], ["LaSalle", "Anjou"], "Borough"],
  ["10", ["CA-ON", "CA"], ["Ainslie Wood", "Albion"], "Neighborhood"],
  ["8", ["XX"], ["Fushimi Ward", "Kita Ward"], "Ward"],
])("calls level %s in %j a %4$s", (level, places, names, word) => {
  expect(regionWord(level, places, { names })).toBe(word);
});

it("drafts with sets of about a dozen regions that leave no zone out", () => {
  const set = (id: string, count: number, outside = 0, largest = 0.5): RegionSet => ({
    example: "",
    answers: [],
    id,
    name: id,
    count,
    outside,
    largest,
  });
  const sets = [set("4", 2), set("6", 12), set("8", 135), set("10", 2131)];
  const draft = (...from: RegionSet[]) => draftSets(from, 2).map((s) => s.id);
  expect(draft(...sets)).toEqual(["6", "8"]);
  expect(draft(set("7", 2))).toEqual(["7"]);
  expect(draft(set("8", 11), set("9", 47, 24))).toEqual(["8"]);
  expect(draft(set("8", 3, 0, 0.9), set("10", 28))).toEqual(["10"]);
});

it("keeps region names that say nothing without their start", () => {
  const kreise = ["Kreis 2", "Kreis 3", "Kreis 4"];
  expect(withoutSharedStart(kreise)).toEqual(kreise);
  const paris = ["Quartier d'Auteuil", "Quartier Gaillon", "Quartier de Bercy"];
  expect(withoutSharedStart(paris)).toEqual(paris);
});

// ── Coast ──────────────────────────────────────────────────────────────────

it("makes land of a coastline, which has it on the left", () => {
  const areas = (land: ReturnType<typeof landInBox>) =>
    land && [land.land, land.sea].map((rings) => rings.map((r) => Math.round(ringArea(r) * 100)));
  const box: [number, number, number, number] = [0, 0, 1, 1];
  // Northward along the middle: land in the west, made of two pieces a little apart.
  const coast = [pts("0.5,-0.5 0.5,0.4"), pts("0.5,0.40001 0.5,1.5")];
  expect(areas(landInBox(coast, box))).toEqual([[50], []]);
  const island = pts("0.7,0.4 0.8,0.4 0.8,0.5 0.7,0.5 0.7,0.4");
  expect(areas(landInBox([...coast, island], box))).toEqual([[50, 1], []]);
  // The other way round it is a bay of the sea.
  expect(areas(landInBox([island.toReversed()], box))).toEqual([[100], [1]]);
  expect(landInBox([], box)).toBeNull();
  expect(landInBox([pts("0.5,-0.5 0.5,0.4")], box)).toBeNull();
});

// ── Lines ──────────────────────────────────────────────────────────────────

it("cuts the sea off towns that reach far into it, and leaves the others alone", async () => {
  const coast = [
    { lat: 47.45, lon: 8.55 },
    { lat: 47.3, lon: 8.55 },
  ];
  stubServices({
    overpass: () => ({
      elements: [{ type: "way", id: 1, tags: { natural: "coastline" }, geometry: coast }],
    }),
  });
  const shapeOf = (w: number, e: number) => areaOf(box(w, 47.35, e, 47.42)).features[0].geometry;
  const towns = [{ shape: shapeOf(8.545, 8.65) }, { shape: shapeOf(8.5, 8.65) }];
  const dry = await withoutSea(towns, fetchContext().signal);
  expect(dry[0]).toBe(towns[0]);
  const [west, , east] = turf.bbox(dry[1].shape);
  // The coast runs south, so the land is east of it, with a strip of water before it.
  expect(west).toBeGreaterThan(8.54);
  expect(east).toBe(8.65);
});

it("asks about a border only if enough of it is here", async () => {
  const border = (metersNorth: number) => ({
    type: "way",
    id: 1,
    tags: { railway: "rail", highspeed: "yes" },
    geometry: [
      { lat: 47.36, lon: 8.55 },
      { lat: 47.36 + metersNorth / 111_000, lon: 8.55 },
    ],
  });
  const source = categoryOf("high-speed-line")!.source as LineRule;
  const load = (meters: number) => {
    stubServices({ overpass: () => ({ elements: [border(meters)] }) });
    return loadLines(source, fetchContext());
  };
  expect(await load(300)).toEqual([]);
  expect(await load(3000)).toHaveLength(1);
});

it("joins the pieces of a line, cut to the play area with some room for its simplified border", async () => {
  const piece = (line: string, path: string) => ({ ref: path, line, path: pts(path) });
  const lines = await assembleLines(
    [
      piece("Rail", "8.4,47.38 8.55,47.38"),
      piece("Rail", "8.55,47.38 8.7,47.38"),
      // Wiggles ±25 m along the eastern border.
      piece("Border River", "8.5997,47.36 8.6003,47.37 8.5997,47.38 8.6003,47.39 8.5997,47.4"),
      piece("Outside", "8.65,47.38 8.75,47.38"),
    ],
    fetchContext(),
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
  at: [8, 47] as [number, number],
  extent: [8, 47 + size, 8 + size, 47] as [number, number, number, number],
});

/** `at`: its point, or the west, north, east and south of its outline. */
type Answer = [id: string, value: string, type: string, name: string, at: number[]];
/** Answers of the search from December 2026, and the order they belong in. */
it.each<[why: string, query: string, answers: Answer[], order: string[]]>([
  [
    "the city, not its region",
    "cairo",
    [
      ["R4103336", "administrative", "state", "Cairo", [31.22, 30.32, 31.91, 29.75]],
      ["R5466227", "city", "city", "Cairo", [31.22, 30.32, 31.91, 29.75]],
    ],
    ["R5466227"],
  ],
  [
    "a city that is only a point, before a larger region",
    "alexandria",
    [
      ["N27565020", "city", "city", "Alexandria", [29.9, 31.2]],
      ["R132221", "city", "city", "Alexandria", [-92.57, 31.36, -92.4, 31.23]],
      ["R3061846", "administrative", "state", "Alexandria", [29.47, 31.59, 30.09, 30.36]],
    ],
    ["N27565020", "R132221", "R3061846"],
  ],
  [
    "a city that is a point and an area once, before one abroad",
    "birmingham",
    [
      ["N17861291", "city", "district", "Birmingham", [-1.9, 52.48]],
      ["R162378", "city", "city", "Birmingham", [-2.03, 52.61, -1.73, 52.38]],
      ["R111031", "city", "city", "Birmingham", [-87.12, 33.68, -86.58, 33.38]],
    ],
    ["R162378", "R111031"],
  ],
  [
    "a municipality with a city's point in it as a city",
    "guadalajara",
    [
      ["R342800", "city", "city", "Guadalajara", [-3.31, 40.77, -2.98, 40.46]],
      ["R349025", "province", "county", "Guadalajara", [-3.54, 41.33, -1.54, 40.15]],
      ["R5605820", "administrative", "county", "Guadalajara", [-103.41, 20.75, -103.26, 20.6]],
      ["N1663173902", "city", "city", "Guadalajara", [-103.34, 20.67]],
    ],
    ["R342800", "R5605820", "R349025"],
  ],
  [
    "the more important one, though the other is larger",
    "ithaca",
    [
      ["R174979", "city", "city", "Ithaca", [-76.53, 42.47, -76.47, 42.42]],
      ["R9155213", "city", "city", "Ithaca", [-76.57, 42.48, -76.45, 42.39]],
    ],
    ["R174979", "R9155213"],
  ],
  [
    "a city whose English name is another, before a region called almost as typed",
    "luzern",
    [
      ["R1682891", "city", "city", "Lucerne", [8.21, 47.08, 8.43, 47]],
      ["R417772", "county", "county", "Luzerne", [-76.32, 41.43, -75.6, 40.9]],
    ],
    ["R1682891", "R417772"],
  ],
  [
    "nothing that is only spelled alike",
    "gothenburg",
    [
      ["N25930131", "city", "city", "Gothenburg", [11.97, 57.71]],
      ["N35317485", "hamlet", "district", "Gotzenberg", [11.53, 49.45]],
    ],
    ["N25930131"],
  ],
])("puts first %s: %s", (_, query, answers, order) => {
  const places = answers.map(
    ([id, osm_value, type, name, [lng, lat, ...rest]]): FoundPlace => ({
      osm_type: id[0],
      osm_id: Number(id.slice(1)),
      osm_key: "place",
      osm_value,
      type,
      name,
      at: [lng, lat],
      ...(rest.length > 0 && { extent: [lng, lat, rest[0], rest[1]] }),
    }),
  );
  expect(rankPlaces(query, places).map((r) => r.suggestion.id)).toEqual(order);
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
  expect(ranked.map(({ suggestion: p }) => [p.id, p.kind])).toEqual([
    ["R4", "City"],
    ["R3", "Region"],
    ["R1", "Village"],
    ["R2", "Village"],
  ]);
  expect(
    rankPlaces("switzerland", [found(7, "Schweiz", "country", "country", 4, "CH")])[0].suggestion,
  ).toEqual(expect.objectContaining({ name: "Switzerland", where: "" }));
});

it("lists a city and its municipality once, but not two towns of the same name", () => {
  const ranked = rankPlaces("medellin", [
    found(1, "Medellín", "city", "district", 0.12, "CO"),
    found(2, "Medellín", "city", "city", 0.25, "CO"),
    {
      ...found(3, "Medellín", "city", "city", 0.1, "CO"),
      at: [40, 40],
      extent: [39.9, 40.1, 40.1, 39.9],
    },
  ]);
  expect(ranked.map(({ suggestion: p }) => p.id).sort()).toEqual(["R1", "R3"]);
});

const photon = (...places: ReturnType<typeof found>[]) => ({
  features: places.map(({ at, ...properties }) => ({ properties, geometry: { coordinates: at } })),
});

const suggest = (query: string, thorough?: boolean) =>
  suggestPlaces(query, { signal: new AbortController().signal, thorough });
const NOMINATIM_ANSWER = [
  {
    osm_type: "relation",
    osm_id: 9,
    name: "Hidden",
    display_name: "Hidden, Austria",
    lat: "47",
    lon: "8",
    boundingbox: ["47", "47.1", "8", "8.1"],
  },
];

/** Counted in December 2026 for Springfield, Perth, Porto, Santiago and Guadalajara, else a guess. */
it.each<[name: string, isClear: boolean, first: Fame, second: Fame]>([
  ["Springfield", false, { country: "US", languages: 138 }, { country: "US", languages: 91 }],
  ["Portland", false, { country: "US", languages: 150 }, { country: "US", languages: 95 }],
  ["Perth", true, { country: "AU", languages: 178 }, { country: "GB", languages: 70 }],
  ["Porto", true, { country: "PT", languages: 144 }, { country: "ES", languages: 34 }],
  ["Santiago", true, { country: "CL", languages: 277 }, { country: "BR", languages: 36 }],
  ["Birmingham", true, { country: "GB", languages: 190 }, { country: "US", languages: 130 }],
  ["Córdoba", false, { country: "ES", languages: 135 }, { country: "AR", languages: 125 }],
  // What is mapped in Mexico is the municipality, which hardly anybody writes about.
  [
    "Guadalajara",
    false,
    { country: "ES", languages: 87, people: 87_000 },
    { country: "MX", languages: 12, people: 1_385_000 },
  ],
])("knows whether everybody means the first %s: %s", (_, isClear, first, second) => {
  expect(isClearlyMeant(first, [second])).toBe(isClear);
});

it("says when a place is clearly meant, and puts the best known of two cities first", async () => {
  const spain = found(1, "Valencia", "city", "city", 0.2, "ES");
  const venezuela = {
    ...found(2, "Valencia", "city", "city", 0.2, "VE"),
    at: [20, 47] as [number, number],
    extent: [20, 47.2, 20.2, 47] as [number, number, number, number],
  };
  const search = (answers: unknown, counts: Record<string, string> = {}) => {
    forgetWikipedias();
    const calls = stubServices({
      other: () => answers,
      qlever: (query) =>
        query.includes("osmtag:wikidata")
          ? qlever({ s: "relation/1", item: "Q1" }, { s: "relation/2", item: "Q2" })
          : qlever(...Object.entries(counts).map(([item, count]) => ({ item, count }))),
    });
    return suggest("valencia").then((places) => ({ places, calls }));
  };
  const alone = await search(photon(spain));
  expect(alone.places.map((p) => [p.id, p.isClear])).toEqual([
    ["R1", true],
    ["R1+", undefined],
  ]);
  expect(alone.calls.every((c) => c.url.includes("photon"))).toBe(true);
  const both = photon(spain, venezuela);
  const first = async (counts: Record<string, string>) => (await search(both, counts)).places[0];
  expect(await first({ Q1: "100", Q2: "110" })).toMatchObject({ id: "R2", isClear: false });
  expect(await first({ Q1: "10", Q2: "110" })).toMatchObject({ id: "R2", isClear: true });
  // Not known to be better known.
  expect((await first({ Q2: "110" })).id).toBe("R1");
  expect((await first({})).isClear).toBeFalsy();
});

it("never asks Nominatim while typing, only when asked to by hand", async () => {
  let photonIsUp = true;
  const calls = stubServices({
    other: (url) =>
      url.includes("nominatim")
        ? NOMINATIM_ANSWER
        : photonIsUp
          ? { features: [] }
          : new Response("", { status: 503 }),
  });
  const wasAsked = () => calls.some((c) => c.url.includes("nominatim"));
  expect(await suggest("hidden")).toEqual([]);
  photonIsUp = false;
  await expect(suggest("hidden")).rejects.toThrow("503");
  expect(wasAsked()).toBe(false);
  expect(await suggest("hidden", true)).toMatchObject([
    { id: "R9", where: "Austria", at: [8, 47] },
  ]);
});

it("gets an outline without its needless points from QLever, or from Overpass when it is down", async () => {
  const place = (id: string) => ({ id, name: "Town", where: "", kind: "City", country: "CH", at });
  const at: [number, number] = [8.55, 47.38];
  const load = (id: string) => loadOutline(place(id), new AbortController().signal);
  // A point a meter off the southern border says nothing.
  const border = pts("8.5,47.35 8.55,47.35001 8.6,47.35 8.6,47.42 8.5,47.42 8.5,47.35");
  const calls = stubServices({
    qlever: (query) =>
      query.includes("osmrel:71")
        ? qlever({ wkt: `POLYGON((${border.map((p) => p.join(" ")).join(",")}))` })
        : query.includes("osmrel:72")
          ? undefined
          : qlever({ s: "node/0" }),
    overpass: (query) =>
      query.includes("rel(72)")
        ? {
            elements: [
              {
                type: "relation",
                id: 72,
                members: [{ role: "outer", geometry: border.map(([lon, lat]) => ({ lon, lat })) }],
              },
            ],
          }
        : { elements: [] },
  });
  for (const id of ["R71", "R72"]) {
    const { features } = await load(id);
    expect(features[0].properties).toEqual({ name: "Town" });
    expect((features[0].geometry.coordinates as number[][][])[0]).toHaveLength(5);
  }
  expect(calls.some((c) => c.url.includes("nominatim"))).toBe(false);
});

it("goes on with an outline as long as someone waits for it", async () => {
  const place = { id: "R73", name: "Town", where: "", kind: "City", country: "CH" };
  const load = (signal: AbortSignal) => loadOutline({ ...place, at: [8.55, 47.38] }, signal);
  const border = box(8.5, 47.35, 8.6, 47.42).map((p) => p.join(" "));
  const isBorder = (query: string) => query.includes("osmrel:73 ");
  const calls = stubServices({
    qlever: (query) =>
      qlever(isBorder(query) ? { wkt: `POLYGON((${border.join(",")}))` } : { s: "node/0" }),
  });
  const [first, second, third] = [1, 2, 3].map(() => new AbortController());
  // The only one gives up, and another starts right away.
  const left = load(first.signal);
  first.abort();
  const pointedAt = load(second.signal);
  await expect(left).rejects.toThrow("aborted");
  const chosen = load(third.signal);
  second.abort();
  await expect(pointedAt).rejects.toThrow("aborted");
  expect((await chosen).features).toHaveLength(1);
  expect(await load(third.signal)).toBe(await chosen);
  expect(calls.filter((c) => isBorder(c.query))).toHaveLength(1);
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
