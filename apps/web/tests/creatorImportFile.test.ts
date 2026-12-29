import { type Position, validateGameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { FeatureCollection } from "geojson";
import { afterEach, expect, it, vi } from "vitest";

import { assembleGameDefinition } from "@/lib/creator/assemble";
import { CATALOGUE } from "@/lib/creator/catalogue";
import { assembleGame } from "@/lib/creator/derive";
import { mapFromFile, readRows, unusableAreas } from "@/lib/creator/import/apply";
import { buildSurroundingPlayArea, playAreaFrom } from "@/lib/creator/import/area";
import { readText } from "@/lib/creator/import/file";
import { BY_STYLE, groupBy, kindFieldOf } from "@/lib/creator/import/groups";
import { contextOf, guessRows } from "@/lib/creator/import/guess";
import { placesFrom } from "@/lib/creator/import/items";
import {
  asQuestionName,
  isPlaceholder,
  suggestSingularLayerName,
  withFoundNames,
} from "@/lib/creator/import/names";
import { enclosedArea } from "@/lib/creator/import/outlines";
import {
  describeSkipped,
  type ImportedRawFeature,
  type ParsedImportFile,
} from "@/lib/creator/import/parsed";
import { stationsFrom } from "@/lib/creator/import/stations";
import { decodeImportedText } from "@/lib/creator/import/text";
import { buildGameKml } from "@/lib/creator/kml";

import { areaOf, box, draft, layer, many, poi, pts, station } from "./helpers/creatorFixtures";

/** The features of the file's first folder, failing the test if it didn't parse into folders. */
const folder = (res: ParsedImportFile, i = 0) => {
  if (!res.ok || res.kind !== "folders") throw new Error(`not folders: ${JSON.stringify(res)}`);
  return res.folders[i];
};
const problems = (res: ParsedImportFile) =>
  res.ok && res.kind === "folders" ? res.skipped.map(describeSkipped) : [];
const areaOfAll = (features: ImportedRawFeature[]) =>
  playAreaFrom(features.flatMap((f) => enclosedArea(f) ?? []));
const stationsOf = (res: ParsedImportFile) => stationsFrom(folder(res).features).stations;
const pin = (name: string, attributes: Record<string, string>, extra = {}): ImportedRawFeature => ({
  name,
  family: "points",
  geometry: { type: "Point", coordinates: [5.12, 52.08] },
  attributes,
  ...extra,
});

it("reads outlines within each other as a lake and the island in it", () => {
  const rings = [box(8, 47, 9, 48), box(8.2, 47.2, 8.8, 47.8), box(8.4, 47.4, 8.6, 47.6)];
  const outline = { type: "MultiLineString" as const, coordinates: rings };
  expect(enclosedArea({ ...pin("Area", {}), family: "lines", geometry: outline })).toEqual({
    type: "MultiPolygon",
    coordinates: [[rings[0], rings[1]], [rings[2]]],
  });
});

it("CSV import reads quoted fields, a BOM, lat/lng aliases and tiers, and tells what it skips", () => {
  const res = readText(
    [
      '\uFEFF"Name",Latitude,Longitude,Tier',
      '"Zürich, HB",47.3779,8.5402,Center',
      "Stadelhofen,47.3667,8.5485,",
      "BadRow,not-a-number,8.54,",
      "Gone,,8.54,",
      "OutOfRange,99.5,208.54,",
    ].join("\r\n"),
    "stops.csv",
  );
  expect(res).toMatchObject({
    format: "csv",
    folders: [{ name: "stops", features: [{ family: "points" }, { family: "points" }] }],
  });
  expect(problems(res)).toEqual([
    "1 row with unreadable coordinates (line 4)",
    "1 row without coordinates (line 5)",
    "1 row with coordinates outside the world (line 6)",
  ]);
  const [hb, stadelhofen] = stationsOf(res);
  expect(hb).toMatchObject({ name: "Zürich, HB", lat: 47.3779, lng: 8.5402, tier: "Center" });
  expect(stadelhofen).toMatchObject({ name: "Stadelhofen" });
});

it("CSV import reads My Maps WKT exports, semicolons and extra columns as attributes", () => {
  const wkt = readText(
    [
      "WKT,name,description",
      '"POINT (8.5402 47.3779)",Zürich HB,Main station',
      '"POINT Z (8.5485 47.3667 408)",Stadelhofen,',
    ].join("\n"),
    "mymaps-stations.csv",
  );
  expect(stationsOf(wkt)).toMatchObject([
    { name: "Zürich HB", lng: 8.5402, lat: 47.3779 },
    { name: "Stadelhofen", lng: 8.5485, lat: 47.3667 },
  ]);
  const semi = readText("stop;lat;lon;tier\nBasel SBB;47.5474;7.5896;Hub", "ch-stops.csv");
  expect(stationsOf(semi)).toMatchObject([
    { name: "Basel SBB", lat: 47.5474, lng: 7.5896, tier: "Hub" },
  ]);
  const extra = readText("name,lat,lng,category\nCentral,52.37,4.9,Station", "places.csv");
  expect(folder(extra).features[0].attributes).toEqual({ category: "Station" });
});

it("CSV import reads tables as Excel writes them in Europe, and coordinates in one column", () => {
  const german = readText(
    "Haltestelle;Breite;Länge;Typ\nBahnhof A;47,3769;8,5417° O;Bahnhof\n",
    "de.csv",
  );
  expect(stationsOf(german)).toMatchObject([{ name: "Bahnhof A", lat: 47.3769, lng: 8.5417 }]);
  const both = readText('Où,Coordonnées\nGare,"47.3769, 8.5417"\n', "fr.csv");
  expect(stationsOf(both)).toMatchObject([{ name: "Gare", lat: 47.3769, lng: 8.5417 }]);
  // Longitudes beyond 90° give away that the columns are the wrong way round.
  const swapped = readText("name,lat,lon\nTokyo,139.767,35.681\n", "jp.csv");
  expect(swapped).toMatchObject({ wasSwapped: true });
  expect(stationsOf(swapped)).toMatchObject([{ lat: 35.681, lng: 139.767 }]);
});

it("CSV import never lets one odd row change the others", () => {
  const boston = readText(
    [
      "latitude,longitude,no,stop",
      "42.35,-71.06,1,South",
      "42.36,-71.07,2,North",
      "95,-71,n/a,Impossible",
    ].join("\n"),
    "odd.csv",
  );
  expect(boston).not.toHaveProperty("wasSwapped");
  expect(stationsOf(boston)).toMatchObject([
    { name: "South", lat: 42.35, lng: -71.06 },
    { name: "North", lat: 42.36, lng: -71.07 },
  ]);
  expect(problems(boston)).toEqual(["1 row with coordinates outside the world (line 4)"]);
  // Nor does a good one keep the others from being switched.
  const japan = readText("lat,lon,no,x\n139.7,35.6,1,A\n135.5,34.7,2,B\n35.6,139.7,z,C", "jp.csv");
  expect(stationsOf(japan).map((s) => s.lat)).toEqual([35.6, 34.7]);
  // "z" doesn't make the numbers names.
  expect(readText("lat,lon,no,what\n1,2,1,A\n1,3,z,B\n1,4,3,C", "n.csv")).toMatchObject({
    folders: [{ features: [{ name: "A" }, { name: "B" }, { name: "C" }] }],
  });
});

it("explains what is wrong with a file", () => {
  const errorOf = (text: string, name = "a.csv") => {
    const res = readText(text, name);
    return res.ok ? null : res.error;
  };
  expect(errorOf("no,price\n1,2")).toContain("Found: no, price.");
  expect(errorOf('name,lat,lng\nFirst,47.37,8.54\n"Second,47.38,8.55\nThird,47.39,8.56')).toBe(
    'A quote (") that starts on line 3 never ends.',
  );
  expect(errorOf("name,x,y\nHB,2683190,1248070")).toContain("aren't latitude and longitude");
  expect(errorOf('{"type":"FeatureCollection"', "a.geojson")).toContain("damaged or incomplete");
  expect(errorOf("\x89PNG", "a.png")).toContain("a KML");
});

// #162: a My Maps file's zone radii survive the import as tier radii.
it("takes zone radii from the stations, the most common one as the base", () => {
  const zone = (name: string, radius?: string, tier?: string): ImportedRawFeature => ({
    name,
    tier,
    family: "points",
    geometry: { type: "Point", coordinates: [6.13, 49.6] },
    ...(radius && { attributes: { radius_m: radius } }),
  });
  const stations = [
    zone("Gare", "1000", "Outer"),
    zone("Ahn"),
    zone("Elsewhere", "500", "Inner"),
    zone("Kirchberg", "1000"),
    zone("Bonnevoie", "750"),
  ];
  const { stations: read, radius, tiers } = stationsFrom(stations);
  expect(read.map((s) => s.tier)).toEqual([undefined, undefined, "Inner", undefined, "750 m"]);
  expect([radius, tiers]).toEqual([1000, { Inner: 500, "750 m": 750 }]);
});

const feature = (name: string, geometry: object) => ({
  type: "Feature",
  properties: { name },
  geometry,
});

it("JSON import rejects non-numeric coordinates and explains invalid .game.json", () => {
  const parse = (value: object) => readText(JSON.stringify(value), "a.json");
  expect(parse(feature("Bogus", { type: "Point", coordinates: [null, ""] })).ok).toBe(false);
  const badGame = parse({
    name: "Broken",
    map: { center: "not-coords", playArea: areaOf() },
    hidingZones: { radius: 400, unit: "meters", features: areaOf() },
  });
  expect(badGame.ok).toBe(false);
  if (!badGame.ok) {
    expect(badGame.error).not.toContain("[object Object]");
    expect(badGame.error).toContain("/map/center");
  }
});

it("JSON import normalizes MultiPoints and unclosed polygons, and joins same-named regions", () => {
  const unclosed = box(8.5, 47.35, 8.55, 47.4).slice(0, 4);
  const res = readText(
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        feature("Twin Stops", { type: "MultiPoint", coordinates: pts("8.54,47.37 8.55,47.38") }),
        feature("District A", { type: "Polygon", coordinates: [unclosed] }),
        feature("District A", { type: "Polygon", coordinates: [box(8.56, 47.35, 8.59, 47.4)] }),
        { type: "Feature", properties: { name: "Nowhere" }, geometry: null },
      ],
    }),
    "map.geojson",
  );
  const { features } = folder(res);
  const regions = features.filter((f) => f.family === "polygons");
  expect([features.length, regions.length]).toEqual([4, 2]);
  expect(problems(res)).toEqual(["1 shape without coordinates (Nowhere)"]);
  expect(placesFrom(regions, true)).toHaveLength(2);
  expect(placesFrom(regions).map((f) => [f.name, f.geometry.type])).toEqual([
    ["District A", "MultiPolygon"],
  ]);
  const merged = areaOfAll(features);
  expect(merged?.features.map((f) => f.geometry.type)).toEqual(["MultiPolygon"]);
});

it("JSON import detects a Searchlight .game.json, whose region layers drop tentacles", () => {
  const def = assembleGameDefinition(
    draft({
      name: "Zurich With Regions",
      playArea: areaOf(box(8.5, 47.35, 8.58, 47.41)),
      stations: [station("s1", "HB", 8.5402, 47.3779)],
      layers: [
        layer(
          "District",
          [["Kreis 1", { type: "Polygon", coordinates: [box(8.53, 47.36, 8.55, 47.38)] }]],
          {
            enabledFor: ["matching", "measuring", "tentacle"],
            noOverlaps: true,
          },
        ),
      ],
    }),
  );
  expect(validateGameDefinition(def).valid).toBe(true);
  expect(def.features).toMatchObject([{ enabledFor: ["matching", "measuring"], noOverlaps: true }]);
  const parsed = readText(JSON.stringify(def), "zurich.game.json");
  expect(parsed).toMatchObject({
    ok: true,
    kind: "game-definition",
    definition: { name: "Zurich With Regions", features: [{ name: "District" }] },
  });
});

afterEach(() => vi.unstubAllGlobals());

/** Enough of DOMParser for readKml: elements with localName, children, text and attributes. */
type El = { localName: string; children: El[]; textContent: string; getAttribute: unknown };
const el = (localName: string, attrs = ""): El => {
  const a = Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  return { localName, children: [], textContent: "", getAttribute: (n: string) => a[n] ?? null };
};
class FakeDomParser {
  parseFromString(xml: string) {
    const stack = [el("#document")];
    for (const [, close, tag, attrs, text] of xml.matchAll(
      /<(\/?)(?:\w+:)?(\w+)([^>]*)>|([^<]+)/g,
    )) {
      if (text !== undefined) stack.at(-1)!.textContent += text.trim();
      else if (close) stack.pop();
      else {
        const child = el(tag, attrs);
        stack.at(-1)!.children.push(child);
        stack.push(child);
      }
    }
    return { documentElement: stack[0].children[0], getElementsByTagName: () => [] };
  }
}
const readKml = (xml: string) => {
  vi.stubGlobal("DOMParser", FakeDomParser);
  return readText(xml, "a.kml");
};

it("KML import reads recorded tracks as lines", () => {
  const coords = (...all: string[]) => all.map((at) => `<gx:coord>${at}</gx:coord>`).join("");
  const res = readKml(`<kml><Document><Folder><name>Way</name>
      <Placemark><name>One</name><gx:Track><when>2026-08-01T10:00:00Z</when>
        ${coords("8.54 47.37 408", "8.55 47.38 410")}</gx:Track></Placemark>
      <Placemark><name>Two</name><gx:MultiTrack><gx:Track>${coords("8.5 47.3", "8.6 47.4")}</gx:Track>
        <gx:Track>${coords("8.7 47.3", "8.8 47.4")}</gx:Track></gx:MultiTrack></Placemark>
    </Folder></Document></kml>`);
  expect(folder(res).features.map((f) => f.geometry)).toEqual([
    { type: "LineString", coordinates: pts("8.54,47.37 8.55,47.38") },
    { type: "MultiLineString", coordinates: [pts("8.5,47.3 8.6,47.4"), pts("8.7,47.3 8.8,47.4")] },
  ]);
});

it("KML import parses folders of points with ExtendedData and polygons with holes", () => {
  const res = readKml(`<kml><Document>
      <Folder><name>Stations</name><Placemark><name>Central</name>
        <ExtendedData><Data name="tier"><value>Inner</value></Data></ExtendedData>
        <Point><coordinates>8.5402,47.3779,0</coordinates></Point>
      </Placemark></Folder>
      <Folder><name>Districts</name><Placemark><name>Old Town</name><Polygon>
        <outerBoundaryIs><LinearRing><coordinates>8.53,47.36 8.55,47.36 8.55,47.38 8.53,47.38 8.53,47.36</coordinates></LinearRing></outerBoundaryIs>
        <innerBoundaryIs><LinearRing><coordinates>8.535,47.365 8.54,47.365 8.54,47.37 8.535,47.37</coordinates></LinearRing></innerBoundaryIs>
      </Polygon></Placemark></Folder>
    </Document></kml>`);
  expect(res).toMatchObject({
    ok: true,
    format: "kml",
    folders: [
      { name: "Stations", features: [{ name: "Central", tier: "Inner", family: "points" }] },
      {
        name: "Districts",
        features: [
          { geometry: { type: "Polygon", coordinates: [expect.any(Array), expect.any(Array)] } },
        ],
      },
    ],
  });
});

it("KML regions without a name stay apart and can be named by an attribute", () => {
  const region = (data: Record<string, string>, w: number) =>
    `<Placemark><ExtendedData>${Object.entries(data)
      .map(([k, v]) => `<Data name="${k}"><value>${v}</value></Data>`)
      .join("")}</ExtendedData><Polygon><outerBoundaryIs><LinearRing><coordinates>${box(
      w,
      53,
      w + 0.1,
      53.1,
    )
      .map((p) => p.join(","))
      .join(" ")}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>`;
  const { features } = folder(
    readKml(`<kml><Document>
      ${region({ FID: "1", LEVELNAME: "Council", LAD26CD: "E1", LAD26NM: "Bolton" }, -2.5)}
      ${region({ FID: "2", LEVELNAME: "Council", LAD26CD: "E2", LAD26NM: "Bury" }, -2.4)}
      ${region({ FID: "3", LEVELNAME: "Council", LAD26CD: "E3", LAD26NM: "Bury" }, -2.2)}
    </Document></kml>`),
  );
  const names = (items: { name: string }[]) => items.map((i) => i.name);
  expect(features.every((f) => f.unnamed)).toBe(true);
  expect(names(placesFrom(features))).toEqual(["Feature 1", "Feature 2", "Feature 3"]);
  // Not the numeric FID, nor a value they all share; name-like keys come before codes.
  const found = withFoundNames(features);
  expect([names(found.features), found.areSeparate]).toEqual([["Bolton", "Bury", "Bury"], true]);
  // Only those without a name of their own take one from another field.
  const mixed = [
    pin("Placemark 3", { station: "Place-des-Arts" }, { unnamed: true }),
    pin("McGill", { station: "x" }),
  ];
  expect(names(withFoundNames(mixed).features)).toEqual(["Place-des-Arts", "McGill"]);
  expect(["Placemark 3", "Point", "", "Unnamed"].every(isPlaceholder)).toBe(true);
  expect(["Point Loma", "Pinner", "Feature Film Museum", "42nd St"].some(isPlaceholder)).toBe(
    false,
  );
});

it("puts nested folders into the one at the top, unless that only wraps them", () => {
  const point = (name: string) =>
    `<Placemark><name>${name}</name><Point><coordinates> 8.5 , 47.3 </coordinates></Point></Placemark>`;
  const nested = (name: string, ...inside: string[]) =>
    `<Folder><name>${name}</name>${inside.join("")}</Folder>`;
  const res = readKml(`<kml><Document><name>Trip</name>
    ${nested("Métro stations", nested("Ligne verte", point("A")), nested("Ligne orange", point("B")))}
    ${nested("Export", nested("Museums", point("C")), nested("Parks", point("D")))}
    ${nested("Outer", point("E"), nested("Hidden gems", point("F")))}
    <Placemark><name>Lost</name></Placemark></Document></kml>`);
  if (!res.ok || res.kind !== "folders") throw new Error("not read");
  expect(res.title).toBe("Trip");
  expect(res.folders.map((f) => [f.name, f.features.map((x) => x.name).join()])).toEqual([
    ["Métro stations", "A,B"],
    ["Museums", "C"],
    ["Parks", "D"],
    ["Outer", "E,F"],
  ]);
  expect(problems(res)).toEqual(["1 shape without usable coordinates (Lost)"]);
});

it("brings a map back as it was from the file made for My Maps", () => {
  const region = (w: number, e: number) => ({
    type: "Polygon" as const,
    coordinates: [box(w, 47.35, e, 47.42)],
  });
  const def = assembleGameDefinition(
    draft({
      size: "large",
      unit: "miles",
      hidingRadius: 0.125,
      tierOverrides: { Tram: 0.3 },
      radars: [0.5, 3],
      thermometer: false,
      stations: [
        station("a", "HB", 8.54, 47.37, { tier: "Tram" }),
        station("b", "Enge", 8.53, 47.36, { tier: "Tram" }),
        station("c", "Zoo", 8.57, 47.38),
      ],
      layers: [
        layer("Canton", [["Zürich", region(8.5, 8.6)]], { enabledFor: ["measuring"] }),
        layer(
          "Kreis",
          [
            ["1", region(8.5, 8.55)],
            ["2", region(8.55, 8.6)],
          ],
          { noOverlaps: true },
        ),
        layer("Museums", [poi("A", 8.54, 47.37), poi("B", 8.55, 47.38)], {
          enabledFor: ["tentacle"],
          icon: "star",
          kmlFolder: "Culture",
        }),
      ],
    }),
  );
  const res = readKml(buildGameKml(def, { includeHidingZoneCircles: true }).kml);
  if (!res.ok || res.kind !== "folders") throw new Error("not read");
  const rows = guessRows(res.folders, contextOf(res.folders, false, res.settings));
  const doc = mapFromFile(readRows(res.title!, rows, res.settings))!;
  const game = assembleGame(doc);
  if (!game.ok) throw new Error(game.errors.join());
  // The play area comes back as an outline, with the map's name.
  expect({ ...game.definition, map: def.map }).toEqual(def);
});

it.each([true, false])(
  "a question in two folders comes back as one, and train stations aren't zones (settings: %s)",
  (hasSettings) => {
    const def = assembleGameDefinition(
      draft({ layers: [many("Rail Station", 2100), many("Bakery", 2100)] }),
    );
    const res = readKml(buildGameKml(def).kml);
    if (!res.ok || res.kind !== "folders") throw new Error("not read");
    expect(res.folders.map((f) => f.name)).toContain("Rail Station 2");
    // My Maps doesn't keep the settings.
    const settings = hasSettings ? res.settings : undefined;
    const rows = guessRows(res.folders, contextOf(res.folders, false, settings));
    const doc = mapFromFile(readRows("Again", rows, settings))!;
    expect(doc.stations).toHaveLength(1);
    expect(doc.layers.map((l) => [l.name, l.items.length])).toEqual([
      ["Rail Station", 2100],
      ["Bakery", 2100],
    ]);
  },
);

it("brings back zones with a shape of their own, and any number of questions in a folder", () => {
  const kinds = CATALOGUE.filter((c) => c.family === "points" && c.id !== "rail_station");
  const layers = kinds.slice(0, 14).map((c) => ({ ...many(c.name, 2), kmlFolder: "Places" }));
  const def = assembleGameDefinition(draft({ layers }));
  const [first, ...others] = def.hidingZones.features.features;
  const ring = box(8.53, 47.36, 8.54, 47.37) as [number, number][];
  const square = { type: "Polygon" as const, coordinates: [ring] };
  const shaped = { ...first, properties: { name: "Old town" }, geometry: square };
  def.hidingZones.features.features = [shaped, ...others];
  for (const isOnly of [false, true]) {
    if (isOnly) def.hidingZones.features.features = [shaped];
    const res = readKml(buildGameKml(def, { includeHidingZoneCircles: true }).kml);
    if (!res.ok || res.kind !== "folders") throw new Error("not read");
    const rows = guessRows(res.folders, contextOf(res.folders, false, res.settings));
    const doc = mapFromFile(readRows("Again", rows, res.settings))!;
    expect(doc.extraZones.map((z) => z.properties?.name)).toEqual(["Old town"]);
    expect(doc.stations).toHaveLength(isOnly ? 0 : others.length);
    expect(doc.layers.map((l) => l.name)).toEqual(layers.map((l) => l.name));
  }
});

it("splits folders by what their pins are: a type, OpenStreetMap tags or how they look", () => {
  const grouped = [
    pin("Diakonessenhuis", { type: "hospitals" }, { styleUrl: "#icon-1807-FF5252" }),
    pin("Utrecht University", { type: "university" }, { styleUrl: "#icon-1726-FFD600" }),
    pin("Schiphol", { type: "golf_courses" }, { styleUrl: "#icon-1504-673AB7" }),
  ];
  expect(kindFieldOf(grouped, true)).toBe("type");
  expect(groupBy(grouped, "type").map((g) => asQuestionName(g.key))).toEqual([
    "Hospital",
    "University",
    "Golf Course",
  ]);
  const unlabelled = grouped.map((f) => ({ ...f, attributes: undefined }));
  expect(kindFieldOf(unlabelled, true)).toBe(BY_STYLE);
  expect(kindFieldOf(unlabelled, false)).toBeNull();
  const tagged = [pin("A", { amenity: "library" }), pin("B", { tourism: "museum" })];
  const byTag = groupBy(tagged, kindFieldOf(tagged, true)!);
  expect(byTag.map((g) => g.key)).toEqual(["library", "museum"]);
});

it("unions touching polygons into one play area, or buffers one around points", () => {
  const polygons = [box(5, 52, 5.2, 52.2), box(5.2, 52, 5.4, 52.2)];
  const merged = playAreaFrom(
    polygons.map((r) => ({ type: "Polygon" as const, coordinates: [r] })),
    "Provinces",
  );
  expect(merged?.features.map((f) => [f.geometry.type, f.properties?.name])).toEqual([
    ["Polygon", "Provinces"],
  ]);
  const around = buildSurroundingPlayArea(pts("4.9,52.37 4.48,51.92 5.12,52.09"), 2);
  expect(around?.features.map((f) => f.geometry.type)).toEqual(["Polygon"]);
});

const areaKm2Of = (...polygons: Position[][][]) => {
  const area = playAreaFrom([{ type: "MultiPolygon", coordinates: polygons }]);
  return area && turf.area(area as FeatureCollection) / 1e6;
};
const square = box(8, 47, 8.1, 47.1);
const whole = areaKm2Of([square])!;

it.each<[string, Position[][][], number]>([
  ["crosses itself in the middle", [[pts("8,47 8.1,47.1 8.1,47 8,47.1 8,47")]], 1 / 2],
  ["has a small loop", [[pts("8,47 8.1,47 8.1,47.1 8.0001,47.1 7.9999,47.0999 8,47")]], 1],
  ["touches itself", [[pts("8,47 8.05,47.1 8.1,47 8.1,47.1 8.05,47.1 8,47.1 8,47")]], 1 / 2],
  ["goes around twice", [[[...square, ...square]]], 1],
  ["has a tiny part", [[square], [box(9, 47, 9.000003, 47.000003)]], 1],
  ["has a part without an inside", [[square], [pts("9,47 9.1,47 9,47")]], 1],
  ["has parts on top of each other", [[square], [box(8.05, 47, 8.1, 47.1)]], 1],
  [
    "has holes that overlap",
    [[square, box(8.02, 47, 8.06, 47.1), box(8.04, 47, 8.07, 47.1)]],
    1 / 2,
  ],
  ["has a hole that sticks out", [[square, box(8.05, 46.9, 8.2, 47.2)]], 1 / 2],
])("takes a play area as drawn that %s", (_, polygons, share) => {
  expect(areaKm2Of(...polygons)! / whole).toBeCloseTo(share, 2);
});

it("checks the borders of long outlines, too", () => {
  const circle = turf.circle([8, 47], 10, { steps: 5000 }).geometry.coordinates[0] as Position[];
  const twisted = [...circle.slice(0, 2500), ...circle.slice(2500, -1).reverse(), circle[0]];
  const drawn = areaKm2Of([twisted])!;
  expect(drawn / areaKm2Of([circle])!).toBeCloseTo(1, 1);
});

it("tells which play areas can't be used", () => {
  const areas = [pts("8,47 8.1,47.1 8,47"), square].map((coordinates) =>
    feature("Border", { type: "LineString", coordinates }),
  );
  const res = readText(
    JSON.stringify({ type: "FeatureCollection", name: "Play area", features: areas }),
    "Play area.geojson",
  );
  const { features } = folder(res);
  const rows = [{ id: "a", folder: "a", label: "a", question: "", use: "area" as const, features }];
  expect(unusableAreas(rows)).toEqual([features[0]]);
});

it.each([
  ["Wageningen University &amp; Research", "Wageningen University & Research"],
  ["<![CDATA[DG&amp;J-ZHZ]]>", "DG&J-ZHZ"],
  ["Golf- &amp;amp; Country Club &#39;Liemeer&#x27;", "Golf- & Country Club 'Liemeer'"],
])("decodes %s", (raw, decoded) => expect(decodeImportedText(raw)).toBe(decoded));

it.each([
  ["Provinces", "Province"],
  ["Municipalities", "Municipality"],
  ["Dutch Provinces", "Dutch Province"],
  ["Theme Parks", "Theme Park"],
  ["Campus", "Campus"],
  ["Paris", "Paris"],
])("singularizes %s as %s", (plural, singular) =>
  expect(suggestSingularLayerName(plural)).toBe(singular),
);
