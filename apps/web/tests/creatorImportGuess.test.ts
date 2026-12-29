import type { GeoJsonGeometry, Position } from "@searchlight/shared";
import { expect, it, vi } from "vitest";

import { addToMap, mapFromFile, readRows } from "@/lib/creator/import/apply";
import { looksSwapped, straysIn } from "@/lib/creator/import/doubts";
import { contextOf, guessRows as guess, type ImportRow } from "@/lib/creator/import/guess";
import { circleOf } from "@/lib/creator/import/outlines";
import type { ImportedFolder, ImportedRawFeature } from "@/lib/creator/import/parsed";
import { reduce } from "@/lib/creator/state/doc";

import { box, pointAt } from "./helpers/creatorFixtures";

vi.mock("@/lib/creator/build/build");

const familyOf = ({ type }: GeoJsonGeometry) =>
  type === "Point" ? "points" : type.endsWith("LineString") ? "lines" : "polygons";
const feature = (
  name: string,
  geometry: GeoJsonGeometry,
  extra: Partial<ImportedRawFeature> = {},
): ImportedRawFeature => ({ name, geometry, family: familyOf(geometry), ...extra });
const pin = (name: string, lng: number, lat: number, extra?: Partial<ImportedRawFeature>) =>
  feature(name, pointAt(lng, lat), extra);
const folder = (name: string, ...features: ImportedRawFeature[]): ImportedFolder => ({
  name,
  features,
});
const guessRows = (folders: ImportedFolder[]) => guess(folders, contextOf(folders));
/** A circle as My Maps files have them: a closed line. */
const circle = (name: string, lng: number, lat: number, meters: number) => {
  const ring = Array.from({ length: 33 }, (_, i): Position => {
    const angle = ((i % 32) / 32) * 2 * Math.PI;
    return [
      lng + (Math.cos(angle) * meters) / 111_195 / Math.cos((lat * Math.PI) / 180),
      lat + (Math.sin(angle) * meters) / 111_195,
    ];
  });
  return feature(name, { type: "LineString", coordinates: ring });
};
const uses = (rows: ImportRow[]) =>
  rows.map((r) => (r.use === "question" ? `${r.label}: ${r.question}` : `${r.label}: ${r.use}`));

const myMap = [
  folder(
    "Play Area",
    feature("Zürich", { type: "LineString", coordinates: box(8.5, 47.35, 8.6, 47.42) }),
  ),
  folder("Hiding Zones", pin("HB", 8.54, 47.37), pin("Enge", 8.53, 47.36), pin("Zoo", 8.57, 47.38)),
  // Named after nothing useful, as drawn by a tool.
  folder(
    "Circles",
    circle("", 8.54, 47.37, 400),
    circle("", 8.53, 47.36, 400),
    circle("", 8.57, 47.38, 600),
  ),
  folder(
    "POIs",
    pin("Landesmuseum", 8.54, 47.379, { styleUrl: "#icon-1636-0288D1" }),
    pin("Kunsthaus", 8.548, 47.37, { styleUrl: "#icon-1636-0288D1" }),
    pin("Something", 8.56, 47.38, { styleUrl: "#icon-1899-9C27B0" }),
  ),
];

it("tells what each part of a My Maps file is, the unsure ones first", () => {
  expect(uses(guessRows(myMap))).toEqual([
    "Purple: ",
    "Museum: Museum",
    "Play Area: area",
    "Hiding Zones: stations",
    "Circles: sizes",
  ]);
});

it("makes a map of it: outline to area, circles to zone sizes, pins to questions", () => {
  const rows = guessRows(myMap).map((r) =>
    r.question || r.use !== "question" ? r : { ...r, question: "Castle" },
  );
  const doc = mapFromFile(readRows("Zürich", rows))!;
  expect(doc).toMatchObject({ name: "Zürich", radius: 400, tiers: { "600 m": 600 } });
  expect(doc.stations.map((s) => [s.name, s.tier])).toEqual([
    ["HB", undefined],
    ["Enge", undefined],
    ["Zoo", "600 m"],
  ]);
  expect(doc.playArea?.features[0].geometry.type).toBe("MultiPolygon");
  // A single place only answers how far away it is.
  expect(doc.layers.map((l) => [l.name, l.icon, l.enabledFor.length])).toEqual([
    ["Castle", "pin", 1],
    ["Museum", "museum", doc.size === "small" ? 2 : 3],
  ]);

  // Added to a map that has stations, the file's sizes become sizes of their own.
  const stationsOnly = readRows("Zürich", guessRows([myMap[1], myMap[2]]));
  const larger = { ...doc, radius: 500, stations: [doc.stations[0]] };
  const both = reduce(larger, addToMap(larger, stationsOnly));
  expect(both.radius).toBe(500);
  expect(both.stations.map((s) => s.tier)).toEqual(["400 m", "400 m", "600 m"]);
});

it("adds no station the map has, and can leave out all others", () => {
  const file = readRows(
    "Mine",
    guessRows([folder("Stations", pin("Oxford Road", 8.54, 47.37), pin("New", 8.6, 47.4))]),
  );
  const doc = mapFromFile(
    readRows(
      "Zürich",
      guessRows([
        folder(
          "Stations",
          pin("Manchester Oxford Road", 8.5405, 47.3705),
          pin("Enge", 8.53, 47.36),
        ),
      ]),
    ),
  )!;
  const zonesOf = (d: typeof doc) => d.stations.filter((s) => s.enabled).map((s) => s.name);
  expect(zonesOf(reduce(doc, addToMap(doc, file)))).toEqual([
    "Manchester Oxford Road",
    "Enge",
    "New",
  ]);
  const only = reduce(doc, addToMap(doc, file, { onlyThese: true }));
  expect(zonesOf(only)).toEqual(["Manchester Oxford Road", "New"]);
  // Left out, not gone.
  expect(only.stations).toHaveLength(3);
});

it("reads stations from circles alone, and draws the area along the regions they are in", () => {
  const ward = (name: string, west: number) =>
    feature(name, { type: "Polygon", coordinates: [box(west, 47.3, west + 0.1, 47.5)] });
  const rows = guessRows([
    folder("Zones", circle("HB", 8.54, 47.37, 500), circle("Enge", 8.65, 47.36, 500)),
    folder("Wards", ward("One", 8.5), ward("Two", 8.6)),
  ]);
  expect(uses(rows)).toEqual(["Zones: stations", "Wards: Ward"]);
  const doc = mapFromFile(readRows("Map", rows))!;
  expect(doc.stations.map((s) => s.name)).toEqual(["HB", "Enge"]);
  expect(doc.radius).toBe(500);
  const corners = doc.playArea!.features.flatMap((f) =>
    f.geometry.coordinates.flat(2),
  ) as Position[];
  expect([Math.min(...corners.map((c) => c[0])), Math.max(...corners.map((c) => c[0]))]).toEqual([
    8.5, 8.7,
  ]);
});

it("doubts pins far from all others, and swapped coordinates", () => {
  const pins = [pin("A", 8.5, 47.3), pin("B", 8.6, 47.4), pin("C", 8.7, 47.3), pin("D", 8.4, 47.4)];
  expect(straysIn([folder("Stops", ...pins)])).toEqual([]);
  const strays = straysIn([
    folder("Stops", ...pins, pin("Null Island", 0, 0), pin("Swapped", 47.3, 8.5)),
  ]);
  expect(strays.map((s) => [s.feature.name, s.isTurned])).toEqual([
    ["Null Island", false],
    ["Swapped", true],
  ]);
  // Two parts of one map, and a pair with nothing in it to go by.
  const south = [pin("E", 9, 41), pin("F", 9.1, 41), pin("G", 9, 41.1)];
  expect(straysIn([folder("Stops", ...pins, ...south)])).toEqual([]);
  expect(straysIn([folder("Stops", pins[0], pin("Null Island", 0, 0))])).toHaveLength(1);
  const isInMap = ([lng]: Position) => lng > 8 && lng < 9;
  expect(looksSwapped([[47.3, 8.5]], isInMap)).toBe(true);
  expect(looksSwapped([[8.5, 47.3]], isInMap)).toBe(false);
  // One odd pin changes nothing, and nobody means Antarctica.
  const mostSwapped: Position[] = [[47.3, 8.5], [47.4, 8.6], [8.5, 47.3]]; // prettier-ignore
  expect(looksSwapped(mostSwapped, isInMap)).toBe(true);
  expect(looksSwapped([[-71.06, 42.35]], ([, lat]) => lat < -56)).toBe(false);
});

it("doesn't take regions for circles", () => {
  const square = { type: "Polygon" as const, coordinates: [box(8, 47, 8.1, 47.1)] };
  expect(circleOf(feature("x", square))).toBeNull();
  expect(circleOf(circle("x", 8, 60, 750))?.meters).toBe(750);
});
