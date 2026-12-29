import { expect, it, vi } from "vitest";

import { checkGameQuality, type QualityIssue } from "@/game-definition/inspect";
import type { Fix, Tip } from "@/lib/creator/checks/tip";
import { assembleGame } from "@/lib/creator/derive";
import { findTips } from "@/lib/creator/readiness";
import { emptyDoc, NEW_STATION } from "@/lib/creator/state/defaults";
import { type CreatorDoc, type Layer, reduce } from "@/lib/creator/state/doc";

import { box, layer, poi, rectanglePlayArea, station, zurich } from "./helpers/creatorFixtures";

vi.mock("@/lib/creator/build/build");
// Without the worker.
vi.mock("@/maps/geo-utils/geometryClient", async () => {
  const { removeRegionOverlaps } = await import("@/maps/geo-utils/regionOverlaps");
  return { requestGeometry: removeRegionOverlaps };
});

/** 40 stations about 1 km apart, all in the play area. */
const grid = Array.from({ length: 40 }, (_, i) =>
  station(`s${i}`, `Stop ${i}`, 8.51 + (i % 8) * 0.012, 47.36 + Math.floor(i / 8) * 0.012),
);
const manyStations = (n: number, size: number) =>
  Array.from({ length: n }, (_, i) =>
    station(`m${i}`, `Halt ${i}`, 8.505 + (i % 30) * size, 47.355 + Math.floor(i / 30) * size),
  );
/** Ten of them with another one 230 m away. */
const pairs = [
  ...grid,
  ...grid.slice(0, 10).map((s) => station(`n${s.uid}`, `Near ${s.uid}`, s.lng + 0.003, s.lat)),
];
const museums = (extra: Partial<Layer> = {}) =>
  layer("Museum", [poi("A", 8.52, 47.36), poi("B", 8.55, 47.38), poi("C", 8.58, 47.41)], extra);
const region = (name: string, w: number, e: number) =>
  [name, { type: "Polygon" as const, coordinates: [box(w, 47.3, e, 47.5)] }] as [
    string,
    { type: "Polygon"; coordinates: [number, number][][] },
  ];
const doc = (extra: Partial<CreatorDoc> = {}): CreatorDoc => ({
  ...emptyDoc(),
  name: "Zurich",
  radars: [500, 1000],
  playArea: zurich(),
  stations: grid,
  layers: [museums()],
  ...extra,
});
const noOverlaps = true;
const enabledFor: Layer["enabledFor"] = ["measuring"];
const river: Layer = {
  ...layer("River", [
    [
      "Limmat",
      {
        type: "LineString",
        coordinates: Array.from({ length: 25_000 }, (_, i): [number, number] => [
          8.51 + (i / 25_000) * 0.08,
          47.38 + Math.sin(i / 3000) * 0.01,
        ]),
      },
    ],
  ]),
  family: "lines",
  enabledFor,
  vertexCount: 25_000,
};
const ids = (tips: Tip[]) => tips.map((t) => t.id);
const tipsFor = async (d: CreatorDoc, jobs = {}) => {
  const game = assembleGame(d);
  const issues = game.ok ? await checkGameQuality(game.definition) : [];
  return findTips(d, { game, issues, jobs });
};
const applied = async (d: CreatorDoc, { action }: Fix) => {
  const change = typeof action === "function" ? await action() : action;
  return change ? reduce(d, change) : d;
};
const zonesIn = ({ stations }: CreatorDoc) => stations.filter((s) => s.enabled).length;

it("has nothing to say about a good map", async () => {
  expect(await tipsFor(doc())).toEqual([]);
});

it.each<[string, Partial<CreatorDoc>]>([
  ["zones-outside", { stations: [...grid, station("x", "Far", 9, 47.36)] }],
  ["zones-crowded", { stations: pairs }],
  ["zones-many", { stations: manyStations(600, 0.003), radius: 50 }],
  [
    "size",
    {
      playArea: rectanglePlayArea([8.4, 47.3, 8.9, 47.7]),
      stations: manyStations(120, 0.01),
      size: "small",
    },
  ],
  [
    "many",
    {
      layers: [
        layer(
          "Museum",
          Array.from({ length: 600 }, (_, i) =>
            poi(`M${i}`, 8.505 + (i % 30) * 0.003, 47.355 + Math.floor(i / 30) * 0.003),
          ),
        ),
      ],
    },
  ],
  [
    "far",
    {
      size: "large",
      playArea: rectanglePlayArea([7, 46.5, 9, 48]),
      stations: grid.map((s, i) => ({
        ...s,
        lng: 7.1 + (i % 8) * 0.25,
        lat: 46.6 + Math.floor(i / 8) * 0.3,
      })),
      layers: [museums({ enabledFor: ["measuring", "tentacle"] })],
    },
  ],
  ["zones-doubles", { stations: [...grid, station("x", "Stop 3", 8.5461, 47.3601)] }],
  ["single:Zoo", { layers: [layer("Zoo", [poi("Zoo", 8.52, 47.36)])] }],
  ["none:Zoo", { layers: [layer("Zoo", [poi("Zoo", 8.52, 47.36, false)])] }],
  ["same:Zoo", { layers: [layer("Zoo", [poi("A", 8.55, 47.38), poi("B", 8.5, 47.42)])] }],
  [
    "doubles",
    {
      layers: [
        layer("Zoo", [
          ...["A", "a"].map((n) => poi(n, 8.52, 47.37)),
          poi("C", 8.55, 47.38),
          poi("D", 8.58, 47.4),
        ]),
      ],
    },
  ],
  [
    "parts:Ward",
    {
      layers: [
        layer("Ward", [region("A", 8.5, 8.53), region("B", 8.53, 8.56), region("A", 8.56, 8.6)]),
      ],
    },
  ],
  [
    "twin:Ward",
    {
      layers: ["Kreis", "Ward"].map((n) =>
        layer(n, [region("A", 8.5, 8.53), region("B", 8.53, 8.56), region("C", 8.56, 8.6)]),
      ),
    },
  ],
  ["plural:Museums", { layers: [museums({ id: "Museums", name: "Museums" })] }],
  ["name:b", { layers: [museums(), museums({ id: "b" })] }],
  [
    "outside",
    {
      layers: [museums({ items: [...museums().items, ...layer("x", [poi("Far", 9, 47)]).items] })],
    },
  ],
  ["radar", { radars: [500, 50_000] }],
  [
    "small-tentacles",
    { size: "small", layers: [museums({ enabledFor: ["matching", "tentacle"] })] },
  ],
  ["gaps:Ward", { layers: [layer("Ward", [region("A", 8.5, 8.55), region("B", 8.55, 8.58)])] }],
  [
    "overlaps:Ward",
    { layers: [layer("Ward", [region("A", 8.5, 8.55), region("B", 8.54, 8.6)], { noOverlaps })] },
  ],
  ["no-zones:Lake", { layers: [layer("Lake", [region("A", 8.4, 8.5)], { enabledFor })] }],
  ["swapped:Zoo", { layers: [layer("Zoo", [poi("A", 47.36, 8.52), poi("B", 47.38, 8.55)])] }],
  ["codes", { stations: [...grid, station("x", "A &amp; B", 8.51, 47.415)] }],
  ["heavy:River", { layers: [river] }],
  [
    "view",
    { preserved: { center: [0, 0], serverId: "home-games", bounds: [8.5, 47.35, 8.6, 47.42] } },
  ],
])("finds %s, and its fix works", async (id, extra) => {
  const before = doc(extra);
  const tip = (await tipsFor(before)).find((t) => t.id === id);
  if (!tip?.fix) throw new Error(`no fix for ${id}`);
  const after = await applied(before, tip.fix);
  expect(ids(await tipsFor(after))).not.toContain(id);
  // What it says it takes out is what it takes out.
  const promised = /\(−(\d+)\)/.exec(tip.fix.label)?.[1];
  if (promised) expect(zonesIn(before) - zonesIn(after)).toBe(Number(promised));
});

it.each<[text: string, fix: string | undefined, Partial<CreatorDoc>]>([
  ["No hiding zones yet", "Find stations", { stations: [] }],
  [
    "Only 10 hiding zones",
    "Add tram stops (+30)",
    {
      stations: grid.map((s, i) => ({
        ...s,
        modes: [i < 10 ? ("rail" as const) : ("tram" as const)],
        ...(i >= 10 && { enabled: false, off: "mode" as const }),
      })),
      stationRules: { modes: ["rail"], spacing: 0, keepRail: true },
    },
  ],
  ["No questions yet", "Add", { layers: [], radars: false, thermometer: false }],
  [
    "“博物館” needs at least one letter (A–Z) or digit",
    "Rename",
    { layers: [museums({ name: "博物館" })] },
  ],
  ["Map name is too short to create an ID", "Set ID", { customId: "a" }],
])("says “%s” and leads to where it is changed", async (text, fix, extra) => {
  const tip = (await tipsFor(doc(extra))).find((t) => t.text === text);
  expect(tip?.fix?.label).toBe(fix);
});

it("turns every finding of the checker about the game into a tip", () => {
  const map = doc({ layers: [museums(), river] });
  const game = assembleGame(map);
  const textsFor = (code: string, level: QualityIssue["level"], strict = false) =>
    findTips(map, {
      game,
      issues: [{ code, level, strict, path: "/x", message: "It says so" }],
    }).map((t) => [t.level, t.text, t.fix?.label]);
  expect(textsFor("large-file", "warning")).toEqual([
    ["tip", "This is a very large game, slow to load on phones", "Make River lighter"],
  ]);
  // One this app has no words for: only when it is a mistake.
  expect(textsFor("something-new", "error")).toEqual([["problem", "It says so", undefined]]);
  expect(textsFor("something-new", "warning", true)).toHaveLength(1);
  expect(textsFor("something-new", "warning")).toEqual([]);
});

it("offers one of two stations at the same spot, the more important", async () => {
  const twin = { ...grid[3], uid: "x", name: "Platz", modePriority: 6 };
  const before = doc({ stations: [...grid, twin] });
  const tip = (await tipsFor(before)).find((t) => t.id === "zones-same-spot")!;
  expect([tip.text, tip.fix!.label, tip.keep]).toEqual([
    "Platz and Stop 3 are at the same spot",
    "Keep only Platz",
    "Keep both",
  ]);
  const after = await applied(before, tip.fix!);
  expect(after.stations.filter((s) => s.off === "user").map((s) => s.name)).toEqual(["Stop 3"]);
});

it("tells stations with the same name apart by where they are", async () => {
  const [a, b] = [grid[0], grid[39]].map((s) => ({ ...s, name: "Central" }));
  const stations = [a, ...grid.slice(1, 39), b];
  const nameThem = async (d: CreatorDoc) => {
    const tip = (await tipsFor(d)).find((t) => t.id === "zones-twins")!;
    const { stations: named } = await applied(d, tip.fix!);
    const names = [named[0].name, named[39].name];
    expect(tip.note).toContain(`e.g. ${names.join(" and ")}`);
    expect(tip.fix!.done).toBe(`Now called ${names.join(" and ")}`);
    expect(tip.note!.includes("name length")).toBe(d.stationNameLength);
    return names;
  };
  const wards = layer("Ward", [region("West Ward", 8.5, 8.55), region("East", 8.55, 8.6)]);
  const stationNameLength = true;
  expect(await nameThem(doc({ stations, layers: [wards], stationNameLength }))).toEqual([
    "Central (West)",
    "Central (East)",
  ]);
  expect(await nameThem(doc({ stations }))).toEqual([
    "Central (near Stop 1)",
    "Central (near Stop 38)",
  ]);
});

it("stops a map in the wrong place from being finished", async () => {
  const first = async (d: CreatorDoc) => (await tipsFor(d))[0];
  const far = station("x", "Far", 9.9, 47.36);
  expect(await first(doc({ stations: [...grid, far] }))).toMatchObject({
    level: "blocker",
    text: "1 zone is far outside the play area",
    fix: { label: "Remove" },
  });
  const flippedGrid = grid.map((s) => ({ ...s, lng: s.lat, lat: s.lng }));
  const elsewhere = await first(doc({ stations: flippedGrid }));
  expect(elsewhere).toMatchObject({ id: "zones-outside", level: "blocker" });
  const { stations } = await applied(doc({ stations: flippedGrid }), elsewhere.fix!);
  expect(stations).toEqual(grid);

  // As if every latitude and longitude of Boston had been switched.
  const antarctica = doc({
    playArea: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          properties: {},
          geometry: { type: "Polygon", coordinates: [box(42.3, -71.1, 42.4, -71)] },
        },
      ],
    },
    stations: [station("a", "South", 42.35, -71.06)],
    layers: [],
  });
  const nowhere = await first(antarctica);
  expect(nowhere).toMatchObject({ id: "nowhere", level: "blocker" });
  const boston = await applied(antarctica, nowhere.fix!);
  expect(boston.stations).toMatchObject([{ lng: -71.06, lat: 42.35 }]);
  expect((await tipsFor(boston)).map((t) => t.id)).not.toContain("nowhere");
});

it("asks for names of pins, and to pick among doubtful places", async () => {
  const pin = station("x", NEW_STATION, 8.51, 47.415);
  const zoo = layer("Zoo", [poi("Petting zoo", 8.52, 47.36, false)]);
  zoo.items = zoo.items.map((p) => ({ ...p, off: "extra", extra: true }));
  const tips = await tipsFor(doc({ stations: [...grid, pin], layers: [zoo] }));
  expect(tips.map((t) => t.text)).toEqual([
    "1 pin has no name yet",
    "Zoo: choose at least one place",
  ]);
  expect(tips[0]).toMatchObject({ asksName: true, shows: { uids: ["x"] } });
});

it("never brings stations back to space them out", async () => {
  // Trains stay 250 m apart, whatever the 750 m between the others.
  const pairs = grid.slice(0, 36).flatMap((s, i) => [
    { ...s, osmId: `node/${i}`, modes: ["rail" as const], modePriority: 6 },
    {
      ...s,
      uid: `${s.uid}b`,
      name: `${s.name} b`,
      osmId: `node/b${i}`,
      lng: s.lng + 0.0033,
      modes: ["rail" as const],
      modePriority: 6,
    },
    {
      ...s,
      uid: `${s.uid}t`,
      name: `Tram ${i}`,
      osmId: `node/t${i}`,
      lat: s.lat + 0.0055,
      modes: ["tram" as const],
      modePriority: 3,
    },
  ]);
  const rules = { modes: ["rail" as const, "tram" as const], spacing: 750, keepRail: true };
  const before = reduce(doc({ stations: pairs }), { type: "stations/rules", patch: rules });
  const tip = (await tipsFor(before)).find((t) => t.id === "zones-crowded")!;
  const after = await applied(before, tip.fix!);
  expect(tip.fix!.label).toBe(`Space out (−${zonesIn(before) - zonesIn(after)})`);
  expect(zonesIn(after)).toBeLessThan(zonesIn(before));
  expect(after.stationRules.spacing).toBe(750);
});

it("tells which questions are still for the area before, and what a map does without", async () => {
  const key = "museum";
  const old = doc({
    layers: [museums({ source: { key }, isOutdated: true })],
    downloads: [{ key: "park", name: "Park", lacking: ["Wikipedia"] }],
  });
  const failed = { state: "failed" as const };
  const tips = await tipsFor(old, {
    museum: { name: "Museum", ...failed },
    zoo: { name: "Zoo", ...failed },
    park: { name: "Park", state: "done" },
  });
  expect(tips.map((t) => [t.text, t.note])).toEqual([
    ["2 questions didn't load", undefined],
    ["Museum is from the previous play area", undefined],
    ["Wikipedia didn't load", "Something may be missing or out of date"],
  ]);
  expect((await applied(old, tips[1].fix!)).layers).toEqual([]);
  // Not while it is on its way.
  const loading = { state: "loading" as const };
  const jobs = { museum: { name: "Museum", ...loading }, park: { name: "Park", ...loading } };
  expect(await tipsFor(old, jobs)).toEqual([]);
  // Also in a map opened again.
  expect((await tipsFor(old)).map((t) => t.text)).toContain("Wikipedia didn't load");
});

it("lists what stops the game first, then failed downloads", async () => {
  const failed = { museum: { name: "Museum", state: "failed" as const } };
  const tips = await tipsFor(doc({ stations: [], radars: [90_000] }), failed);
  expect(ids(tips)).toEqual(["zones-none", "failed:questions", "radar"]);
});

it("counts zones in no region or in several", async () => {
  const wards = layer("Ward", [
    region("A", 8.5, 8.53),
    region("B", 8.52, 8.55),
    region("C", 8.55, 8.58),
  ]);
  const texts = (await tipsFor(doc({ layers: [wards] }))).map((t) => t.text);
  expect(texts).toEqual(["5 zones are in more than one Ward", "10 zones are outside every Ward"]);
});

it("offers finer regions only when every zone is in one", async () => {
  const canton = layer("Canton", [region("West", 8.4, 8.59), region("East", 8.59, 8.7)], {
    source: { key: "regions:4" },
  });
  const map = doc({ layers: [canton] });
  const game = assembleGame(map);
  const level = (key: string, count: number, outside: number) => ({
    key: `regions:${key}`,
    name: key,
    count,
    outside,
    example: "",
  });
  const levels = [level("4", 2, 0), level("8", 11, 24), level("9", 30, 0)];
  const tip = findTips(map, { game, levels }).find((t) => t.id === "same:Canton");
  expect(tip?.fix?.label).toBe("Use 9");
});

it("says how much of the area zones cover when that is nearly all of it", async () => {
  const [tip] = await tipsFor(doc({ radius: 2000 }));
  expect(tip).toMatchObject({
    level: "problem",
    text: expect.stringMatching(/^40 zones cover \d+% of/),
    // Spaced out, hardly any would be left.
    fix: { label: expect.stringMatching(/^Reduce radius to /) },
  });
});
