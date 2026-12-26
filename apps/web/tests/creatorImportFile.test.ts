import { validateGameDefinition } from "@searchlight/shared";
import { afterEach, expect, it, vi } from "vitest";

import { assembleGameDefinition } from "@/lib/creator/assemble";
import {
  buildSurroundingPlayArea,
  decodeImportedText,
  detectFolderSplitFields,
  detectNameFields,
  importedFeaturesToPlayArea,
  importedFeaturesToStations,
  type ImportedRawFeature,
  mergeImportedByName,
  nameFeaturesBy,
  parseCsvText,
  type ParsedImportFile,
  parseJsonImportText,
  parseKmlText,
  SPLIT_BY_STYLE_KEY,
  splitFeaturesByField,
  suggestSingularLayerName,
  unionPolygonsToPlayArea,
} from "@/lib/creator/importFile";

import { areaOf, box, draft, layer, pts, station } from "./helpers/creatorFixtures";

/** The features of the file's first folder, failing the test if it didn't parse into folders. */
const folder = (res: ParsedImportFile, i = 0) => {
  if (!res.ok || res.kind !== "folders") throw new Error(`not folders: ${JSON.stringify(res)}`);
  return res.folders[i];
};
const stationsOf = (res: ParsedImportFile) =>
  importedFeaturesToStations(folder(res).features).stations;
const pin = (name: string, attributes: Record<string, string>, extra = {}): ImportedRawFeature => ({
  name,
  family: "points",
  geometry: { type: "Point", coordinates: [5.12, 52.08] },
  attributes,
  ...extra,
});

it("CSV import reads quoted fields, a BOM, lat/lng aliases and tiers, and skips invalid rows", () => {
  const res = parseCsvText(
    [
      '\uFEFF"Name",Latitude,Longitude,Tier',
      '"Zürich, HB",47.3779,8.5402,Center',
      "Stadelhofen,47.3667,8.5485,",
      "BadRow,not-a-number,8.54,",
      "OutOfRange,99.5,8.54,",
    ].join("\r\n"),
    "stops.csv",
  );
  expect(res).toMatchObject({
    format: "csv",
    folders: [{ name: "stops", counts: { points: 2, lines: 0, polygons: 0 } }],
  });
  const [hb, stadelhofen] = stationsOf(res);
  expect(hb).toMatchObject({ name: "Zürich, HB", lat: 47.3779, lng: 8.5402, tier: "Center" });
  expect(stadelhofen).toMatchObject({ name: "Stadelhofen", tier: undefined });
});

it("CSV import reads My Maps WKT exports, semicolons and extra columns as attributes", () => {
  const wkt = parseCsvText(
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
  const semi = parseCsvText("stop;lat;lon;tier\nBasel SBB;47.5474;7.5896;Hub", "ch-stops.csv");
  expect(stationsOf(semi)).toMatchObject([
    { name: "Basel SBB", lat: 47.5474, lng: 7.5896, tier: "Hub" },
  ]);
  const extra = parseCsvText("name,lat,lng,category\nCentral,52.37,4.9,Station", "places.csv");
  expect(folder(extra).features[0].attributes).toEqual({ category: "Station" });
});

it("CSV import rejects missing coordinate columns and unclosed quotes", () => {
  expect(parseCsvText("name,city\nA,B").ok).toBe(false);
  const unclosed = parseCsvText(
    'name,lat,lng\nFirst,47.37,8.54\n"Second,47.38,8.55\nThird,47.39,8.56',
  );
  expect(unclosed).toMatchObject({ ok: false, error: expect.stringContaining("unclosed quote") });
});

// #162: a My Maps file's zone radii survive the import as tier radii.
it("takes zone radii from the station or a same-named zone circle as tier radii", () => {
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
    zone("Elsewhere"),
    zone("Kirchberg", "1000"),
    zone("Bonnevoie", "750"),
  ];
  const circle: ImportedRawFeature = {
    name: "Ahn",
    family: "lines",
    geometry: { type: "LineString", coordinates: pts("6.12,49.6 6.14,49.6") },
    attributes: { radius_m: "750.0" },
  };
  const result = importedFeaturesToStations(stations, [...stations, circle]);
  expect(result.stations.map((s) => s.tier)).toEqual([
    "Outer",
    "750 m",
    undefined,
    "1000 m",
    "750 m",
  ]);
  expect(result.tierRadiiMeters).toEqual({ Outer: 1000, "750 m": 750, "1000 m": 1000 });
  // The most used radius without a tier name of its own is the file's base radius.
  expect(result.baseTier).toBe("750 m");
});

const feature = (name: string, geometry: object) => ({
  type: "Feature",
  properties: { name },
  geometry,
});

it("JSON import rejects non-numeric coordinates, bow-tie play areas and explains invalid .game.json", () => {
  const parse = (value: object) => parseJsonImportText(JSON.stringify(value));
  expect(parse(feature("Bogus", { type: "Point", coordinates: [null, ""] })).ok).toBe(false);
  const bowtie = parse(
    feature("Bowtie", { type: "Polygon", coordinates: [pts("0,0 1,1 1,0 0,1 0,0")] }),
  );
  expect(importedFeaturesToPlayArea(folder(bowtie).features)).toBeNull();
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

it("JSON import normalizes MultiPoints and unclosed polygons, and merges same-named regions", () => {
  const unclosed = box(8.5, 47.35, 8.55, 47.4).slice(0, 4);
  const res = parseJsonImportText(
    JSON.stringify({
      type: "FeatureCollection",
      features: [
        feature("Twin Stops", { type: "MultiPoint", coordinates: pts("8.54,47.37 8.55,47.38") }),
        feature("District A", { type: "Polygon", coordinates: [unclosed] }),
        feature("District A", { type: "Polygon", coordinates: [box(8.56, 47.35, 8.59, 47.4)] }),
      ],
    }),
    "map.geojson",
  );
  const { features, counts } = folder(res);
  expect(counts).toEqual({ points: 2, lines: 0, polygons: 2 });
  expect(mergeImportedByName(features, "polygons").map((f) => [f.name, f.geometry.type])).toEqual([
    ["District A", "MultiPolygon"],
  ]);
  const merged = importedFeaturesToPlayArea(features);
  expect(merged?.features.map((f) => f.geometry.type)).toEqual(["MultiPolygon"]);
  expect(importedFeaturesToPlayArea(features, { union: false })?.features).toHaveLength(2);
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
  const parsed = parseJsonImportText(JSON.stringify(def), "zurich.game.json");
  expect(parsed).toMatchObject({
    ok: true,
    kind: "game-definition",
    definition: { name: "Zurich With Regions", features: [{ name: "District" }] },
  });
});

afterEach(() => vi.unstubAllGlobals());

/** Enough of DOMParser for parseKmlText: elements with localName, children, text and attributes. */
type El = { localName: string; children: El[]; textContent: string; getAttribute: unknown };
const el = (localName: string, attrs = ""): El => {
  const a = Object.fromEntries([...attrs.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
  return { localName, children: [], textContent: "", getAttribute: (n: string) => a[n] ?? null };
};
class FakeDomParser {
  parseFromString(xml: string) {
    const stack = [el("#document")];
    for (const [, close, tag, attrs, text] of xml.matchAll(/<(\/?)(\w+)([^>]*)>|([^<]+)/g)) {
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

it("KML import parses folders of points with ExtendedData and polygons with holes", () => {
  vi.stubGlobal("DOMParser", FakeDomParser);
  const res = parseKmlText(`<kml><Document>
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
  vi.stubGlobal("DOMParser", FakeDomParser);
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
    parseKmlText(`<kml><Document>
      ${region({ FID: "1", LEVELNAME: "Council", LAD26CD: "E1", LAD26NM: "Bolton" }, -2.5)}
      ${region({ FID: "2", LEVELNAME: "Council", LAD26CD: "E2", LAD26NM: "Bury" }, -2.4)}
      ${region({ FID: "3", LEVELNAME: "Council", LAD26CD: "E3", LAD26NM: "Bury" }, -2.2)}
    </Document></kml>`),
  );
  const names = (items: { name: string }[]) => items.map((i) => i.name);
  expect(features.every((f) => f.unnamed)).toBe(true);
  expect(names(mergeImportedByName(features, "polygons"))).toEqual([
    "Feature 1",
    "Feature 2",
    "Feature 3",
  ]);
  // Not the numeric FID, nor a value they all share; name-like keys come before codes.
  expect(detectNameFields(features)).toEqual(["LAD26NM", "LAD26CD"]);
  expect(names(mergeImportedByName(nameFeaturesBy(features, "LAD26NM"), "polygons"))).toEqual([
    "Bolton",
    "Bury",
  ]);
  // A feature without the attribute keeps its name.
  expect(names(nameFeaturesBy([...features.slice(0, 1), pin("Pin", {})], "LAD26NM"))).toEqual([
    "Bolton",
    "Pin",
  ]);
});

it("splits grouped My Maps folders by ExtendedData type or styleUrl", () => {
  const grouped = [
    pin("Diakonessenhuis", { type: "hospitals" }, { styleUrl: "#icon-1807-FF5252" }),
    pin("Utrecht University", { type: "university" }, { styleUrl: "#icon-1726-FFD600" }),
    pin("Schiphol", { type: "airport" }, { styleUrl: "#icon-1504-673AB7" }),
  ];
  expect(detectFolderSplitFields(grouped).map((o) => o.key)).toEqual(["type", SPLIT_BY_STYLE_KEY]);
  expect(splitFeaturesByField(grouped, "type").map((g) => g.suggestedName)).toEqual([
    "Hospital",
    "University",
    "Airport",
  ]);
  expect(splitFeaturesByField(grouped, SPLIT_BY_STYLE_KEY)).toHaveLength(3);
  // Points and polygons of one type stay apart.
  const park = { type: "Park" };
  const mixed = splitFeaturesByField(
    [
      pin("Park Pin", park),
      {
        name: "Park Area",
        family: "polygons",
        geometry: { type: "Polygon", coordinates: [box(4.9, 52.37, 4.91, 52.38)] },
        attributes: park,
      },
    ],
    "type",
  );
  expect(mixed.map((g) => g.family).sort()).toEqual(["points", "polygons"]);
});

it("unions touching polygons into one play area, or buffers one around points", () => {
  const polygons = [box(5, 52, 5.2, 52.2), box(5.2, 52, 5.4, 52.2)];
  const merged = unionPolygonsToPlayArea(
    polygons.map((r) => ({ type: "Polygon" as const, coordinates: [r] })),
    "Provinces",
  );
  expect(merged?.features.map((f) => [f.geometry.type, f.properties?.name])).toEqual([
    ["Polygon", "Provinces"],
  ]);
  const around = buildSurroundingPlayArea(pts("4.9,52.37 4.48,51.92 5.12,52.09"), 2);
  expect(around?.features.map((f) => f.geometry.type)).toEqual(["Polygon"]);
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
