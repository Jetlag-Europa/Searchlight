import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { FeatureCollection, Point } from "geojson";
import { expect, it, vi } from "vitest";

vi.mock("@/maps/geo-utils", async (importActual) => {
  const actual = await importActual<typeof import("@/maps/geo-utils")>();
  return {
    ...actual,
    arcBuffer: async (fc: FeatureCollection<Point>, radius: number, unit: turf.Units) =>
      turf.buffer(fc.features[0], radius, { units: unit }),
  };
});

import { compileGameDefinition } from "@/game-definition/compile";
import { trainStations } from "@/lib/context";
import { hidingZoneCircles } from "@/maps/geo-utils";
import { evaluateQuestionOperator } from "@/maps/questions/operators/base";

import { pts } from "../helpers/W3-creator";

const fc = turf.featureCollection as (features: unknown[]) => FeatureCollection;
const square = (w: number, s: number, e: number, n: number) => turf.bboxPolygon([w, s, e, n]);
const compile = (extra: Record<string, unknown> = {}, hidingZones: Record<string, unknown> = {}) =>
  compileGameDefinition({
    id: "test-game",
    name: "Test game",
    serverId: "home-games",
    map: { center: [10, 50], playArea: fc([]) },
    ...extra,
    hidingZones: { radius: 400, unit: "meters", features: fc([]), ...hidingZones },
  } as unknown as GameDefinition);
const layer = (name: string, enabledFor: string[], features: unknown[]) => ({
  name,
  enabledFor,
  data: fc(features),
});
const zone = (id: unknown, geometry: object, properties: Record<string, unknown> = {}) => ({
  type: "Feature",
  ...(id !== undefined && { id }),
  geometry,
  properties,
});
const at = (lng: number, lat: number) => ({ type: "Point", coordinates: [lng, lat] });
const inside = (lng: number, lat: number, area: Parameters<typeof turf.booleanPointInPolygon>[1]) =>
  turf.booleanPointInPolygon(turf.point([lng, lat]), area);
const answer = (compiled: ReturnType<typeof compile>, questionId: string, data: object) =>
  evaluateQuestionOperator({
    questionDef: compiled.questionMap.get(questionId)!,
    datasets: compiled.datasets,
    data,
    mapGeoData: compiled.playArea,
  });

it("compiles the Paris fixture and answers its radar against the play area", async () => {
  const paris = JSON.parse(
    readFileSync(resolve(process.cwd(), "tests/fixtures/games/paris-2026.game.json"), "utf8"),
  );
  const compiled = compileGameDefinition(paris);
  expect(compiled.gameId).toBe("paris-2026");
  expect(compiled.hidingZones.stations).toHaveLength(412);
  expect(compiled.questions).toHaveLength(39); // one radar for its two radii
  const radiusOf = (tier: string) =>
    compiled.hidingZones.stations?.find((s) => s.tier === tier)?.radius;
  expect([radiusOf("Inner"), radiusOf("Outer")]).toEqual([
    { value: 400, unit: "meters" },
    { value: 600, unit: "meters" },
  ]);
  const near = { lat: 48.8809, lng: 2.3553, radius: 500, unit: "meters", within: true };
  expect(["FeatureCollection", "Feature"]).toContain((await answer(compiled, "radius", near)).type);
});

const hamburg = fc([square(9.8, 53.4, 10.2, 53.7)]);
const area = (name: string, w: number, s: number, e: number, n: number) =>
  turf.feature(square(w, s, e, n).geometry, { name }, { id: name });

it("picks each question's operator by the layer's geometry", () => {
  const compiled = compile({
    map: { center: [9.99, 53.55], playArea: hamburg },
    features: [
      layer(
        "Administrative Divisions",
        ["matching", "measuring"],
        [area("Altona", 9.85, 53.54, 9.95, 53.6)],
      ),
      layer("Coastline", ["matching", "measuring"], [turf.lineString(pts("9.8,53.5 10.1,53.6"))]),
    ],
  });
  expect(compiled.questions.map((q) => [q.id, q.label, q.evaluator?.operator])).toEqual([
    [
      "matching-administrative-divisions",
      "Same Administrative Divisions",
      "containing-region-match",
    ],
    [
      "measuring-administrative-divisions",
      expect.any(String),
      "distance-to-containing-region-boundary",
    ],
    ["matching-coastline", expect.any(String), expect.any(String)],
    ["measuring-coastline", expect.any(String), "distance-to-lines"],
  ]);
});

it.each([
  [
    "regions",
    [area("Altona", 9.85, 53.54, 9.95, 53.6), area("Mitte", 9.95, 53.54, 10.05, 53.6)],
    true,
  ],
  ["points", [turf.point([9.9, 53.55]), turf.point([10.1, 53.55])], false],
  [
    "multipart lines",
    [
      turf.multiLineString([pts("9.9,53.4 9.9,53.55"), pts("9.9,53.55 9.9,53.7")]),
      turf.lineString(pts("10.1,53.4 10.1,53.7")),
    ],
    false,
  ],
])("partitions same/different %s (drag when same: %s)", async (_, targets, drag) => {
  const compiled = compile({
    map: { center: [10, 53.55], playArea: hamburg },
    features: [layer("Targets", ["matching"], targets)],
  });
  for (const same of [true, false]) {
    const data = { lat: 53.55, lng: 9.91, drag: drag && same, same };
    const result = await answer(compiled, "matching-targets", data);
    expect([inside(9.91, 53.55, result), inside(10.09, 53.55, result)]).toEqual([same, !same]);
  }
});

it("synthesizes radar, thermometer and Station Name Length only when declared", () => {
  const families = (def: Record<string, unknown>) =>
    compile(def, { radius: 350 }).questions.map((q) => q.family);
  expect(families({})).toEqual([]);
  expect(families({ radars: false, thermometer: false, stationNameLength: false })).toEqual([]);

  // true: one radar at the hiding radius. Each layer's questions follow, kind by kind.
  const all = compile(
    {
      radars: true,
      thermometer: true,
      stationNameLength: true,
      features: [layer("Shrines", ["matching", "measuring", "tentacle"], [])],
    },
    { radius: 350 },
  );
  const ids =
    "radius thermometer matching-shrines measuring-shrines tentacle-shrines station-name-length";
  expect(all.gameId).toBe("test-game");
  expect(all.questions.map((q) => q.id)).toEqual(ids.split(" "));
  expect([...all.questionMap.keys()]).toEqual(ids.split(" "));
  expect(all.questionMap.get("radius")).toMatchObject({
    label: "Radar: any radius (starts at 350 m)",
    defaults: { radii: [{ value: 350, unit: "meters" }] },
  });
  expect(all.questionMap.get("thermometer")?.family).toBe("thermometer");
  expect(all.questionMap.get("station-name-length")?.family).toBe("matching");

  // A list: one radar with the radii, deduplicated, as presets.
  const listed = compile({ radars: [350, 1000, 350] }, { radius: 350 }).questions;
  expect(listed.map((q) => [q.id, q.family])).toEqual([["radius", "radius"]]);
  expect(listed[0]).toMatchObject({
    label: "Radar: any radius (presets 350 m, 1 km)",
    defaults: {
      radii: [
        { value: 350, unit: "meters" },
        { value: 1000, unit: "meters" },
      ],
    },
  });
});

it("keeps a name's own Nearest/Same/Tentacles prefix only when it is a whole word", () => {
  const region = [square(4.3, 50.8, 4.4, 50.9)];
  const sites = [turf.point([4.35, 50.85])];
  const compiled = compile({
    features: [
      layer("Same Arrondissement", ["matching"], region),
      layer("Samedi Market", ["matching"], region),
      layer("Nearest Hospital", ["matching"], sites),
      layer("Nearestville Stop", ["matching"], sites),
      layer("Tentacles of Doom", ["tentacle"], sites),
      layer("Tentacled Shop", ["tentacle"], sites),
    ],
  });
  expect(compiled.questions.map((q) => q.label)).toEqual([
    "Same Arrondissement",
    "Same Samedi Market",
    "Nearest Hospital",
    "Nearest Nearestville Stop",
    "Tentacles of Doom",
    "Tentacles: Tentacled Shop",
  ]);
});

it("reads each question's own layer when layer names share a slug", () => {
  const site = (lng: number, name: string) => turf.point([lng, 50.8], { name });
  const compiled = compile({
    features: [
      layer("foo-bar", ["measuring"], [site(4.3, "B1")]),
      layer("Foo Bar", ["matching"], [site(4.4, "A1"), site(4.41, "A2")]),
    ],
  });
  const names = (questionId: string) => {
    const { datasetId } = compiled.questionMap.get(questionId)!.evaluator.source!;
    return compiled.datasets[datasetId!].features.features.map(
      (f: { properties: { name: string } }) => f.properties.name,
    );
  };
  expect([...compiled.questionMap.keys()]).toEqual(["measuring-foo-bar", "matching-foo-bar"]);
  expect(names("measuring-foo-bar")).toEqual(["B1"]);
  expect(names("matching-foo-bar")).toEqual(["A1", "A2"]);
});

// #148: radii resolve once, at compile time. Numeric tiers are tierOverrides' string keys.
it("resolves per-zone radii and tiers once and falls back on invalid metadata", () => {
  const cases: [string, Record<string, unknown>, string | undefined, number, string?][] = [
    ["valid-num", { radius: 0.25 }, undefined, 0.25],
    ["valid-obj", { radius: { value: 300, unit: "meters" } }, undefined, 300, "meters"],
    ["str-radius", { radius: "600", tier: "Outer" }, "Outer", 1.2],
    ["str-val", { radius: { value: "500", unit: "meters" }, tier: "Outer" }, "Outer", 1.2],
    ["bad-unit", { radius: { value: 500, unit: "m" } }, undefined, 0.5],
    ["neg-radius", { radius: -500, tier: 1 }, "1", 0.75],
    ["zero-radius", { radius: 0 }, undefined, 0.5],
    ["numeric-tier", { tier: 1 }, "1", 0.75],
    ["text-tier", { tier: "1" }, "1", 0.75],
    ["proto-tier", { tier: "toString" }, "toString", 0.5],
  ];
  const compiled = compile(
    {},
    {
      radius: 0.5,
      unit: "kilometers",
      tierOverrides: { "1": 0.75, Outer: 1.2 },
      features: fc(cases.map(([id, props]) => zone(id, at(10, 50), { name: id, ...props }))),
    },
  );
  expect(compiled.hidingZones.stations?.map((s) => [s.id, s.tier, s.radius])).toEqual(
    cases.map(([id, , tier, value, unit = "kilometers"]) => [id, tier, { value, unit }]),
  );
});

it("normalizes non-string zone names and ids so zone sorting never throws", () => {
  const poly = square(10, 50, 10.1, 50.1).geometry;
  const compiled = compile(
    {},
    {
      features: fc([
        zone(undefined, at(10.01, 50.01), { name: 101 }),
        zone({ bad: true }, at(10.02, 50.02), { name: { en: "Main" } }),
        zone(["bad"], at(10.03, 50.03), { name: true }),
        zone(7, poly, { name: ["North", "District"] }),
        zone(undefined, poly, { name: "Central District" }),
      ]),
    },
  );
  expect(compiled.hidingZones.stations?.map(({ id, name }) => ({ id, name }))).toEqual([
    { id: "101", name: "101" },
    { id: "zone-2", name: "Station 2" },
    { id: "true", name: "true" },
    { id: 7, name: "Area 1" },
    { id: "Central District", name: "Central District" },
  ]);
  // trainStations sorts with localeCompare.
  expect(() => trainStations.set(hidingZoneCircles(compiled))).not.toThrow();
  trainStations.set([]);
});
