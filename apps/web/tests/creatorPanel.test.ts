import { describe, expect, it } from "vitest";

import { kindsFor, questionText } from "@/components/creator/panel/questionTexts";
import { newDoc } from "@/lib/creator/build/settings";
import { zoneCoverage } from "@/lib/creator/coverage";
import { assembleGame, radiusOf } from "@/lib/creator/derive";
import { checkDistance, readDistance, showArea, showDistance } from "@/lib/creator/distance";
import { usualForSize } from "@/lib/creator/gameSize";
import { addableModes, MODE_GROUPS, stationsByGroup } from "@/lib/creator/modes";
import { rulesText } from "@/lib/creator/rulesText";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorDoc, type Layer, reduce, type Station } from "@/lib/creator/state/doc";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { stationChoice } from "@/lib/creator/stationChoice";
import {
  kindSizeAction,
  removeSizeAction,
  renameSizeAction,
  resizeAction,
  sizeAction,
} from "@/lib/creator/zoneSizes";

import { layer as makeLayer, poi } from "./helpers/creatorFixtures";
import { rectanglePlayArea } from "./helpers/creatorFixtures";

const area = rectanglePlayArea([0, 0, 0.1, 0.1]);
const station = (uid: string, lng: number, over: Partial<Station> = {}): Station => ({
  uid,
  name: uid,
  lng,
  lat: 0.05,
  enabled: true,
  ...over,
});
const docWith = (stations: Station[], over: Partial<CreatorDoc> = {}): CreatorDoc => ({
  ...emptyDoc(),
  playArea: area,
  stations,
  ...over,
});

describe("distances", () => {
  it.each([
    [400, "meters", "400 m"],
    [1500, "meters", "1.5 km"],
    [0.4, "kilometers", "400 m"],
    [0.25, "miles", "0.25 mi"],
  ] as const)("shows %d %s as %s", (value, unit, text) => {
    expect(showDistance(value, unit)).toBe(text);
    expect(readDistance(text, unit)).toBe(value);
  });

  it.each([
    ["1,5km", "meters", 1500],
    ["1,5", "meters", 1500],
    ["1,500 m", "meters", 1500],
    ["600", "meters", 600],
    ["0.5", "miles", 0.5],
    ["500", "kilometers", 0.5],
    ["1,5", "kilometers", 1.5],
  ] as const)("reads %j on a map in %s", (text, unit, value) => {
    expect(checkDistance(text, unit)).toEqual({ value });
  });

  it("turns down what can't be a zone and says what can", () => {
    for (const text of ["0", "-3", "49", "10 m", "100,000 km"]) {
      expect(checkDistance(text, "meters")).toEqual({ problem: "Use 50 m to 50 km" });
    }
    expect(checkDistance("50", "miles")).toEqual({ problem: "Use 0.03 mi to 30 mi" });
    for (const text of ["", "far", "400 ft"]) {
      expect(checkDistance(text, "meters")).toEqual({ problem: "Write it like 400 m or 1.5 km" });
    }
  });

  it("shows areas in the map's unit", () => {
    expect(showArea(1729)).toBe("1,729 km²");
    expect(showArea(246, "miles")).toBe("95 mi²");
  });
});

describe("question texts", () => {
  const layer = (name: string, family: Layer["family"]) =>
    ({ name, family, enabledFor: [] }) as unknown as Layer;

  it("asks as players would", () => {
    expect(questionText("matching", layer("Theme Park", "points"))).toBe(
      "Same nearest theme park?",
    );
    expect(questionText("measuring", layer("Airport", "points"))).toBe("Closer to an airport?");
    expect(questionText("tentacle", layer("IKEA", "points"))).toBe(
      "Which IKEA near me is closest?",
    );
    const typed = (text: string, name: string) => ({
      ...layer(name, "points"),
      source: { key: `osm:${text}` },
    });
    const same = (text: string, name = text) => questionText("matching", typed(text, name));
    expect(same("Burger King")).toBe("Same nearest Burger King?");
    expect(same("McDonald's")).toBe("Same nearest McDonald's?");
    expect(same("bakery", "Bakery")).toBe("Same nearest bakery?");
    expect(questionText("measuring", layer("Kreis", "polygons"))).toBe("Closer to a Kreis border?");
    const water = layer("Body of Water", "lines");
    expect(questionText("measuring", water)).toBe("Closer to a body of water?");
    expect(kindsFor(water, 5)).toEqual(["measuring"]);
  });

  it("offers only the distance to a single place, unless a loaded game asks more", () => {
    const zoo = layer("Zoo", "points");
    expect(kindsFor(zoo, 1)).toEqual(["measuring"]);
    expect(kindsFor({ ...zoo, enabledFor: ["matching"] }, 1)).toEqual(["matching", "measuring"]);
    expect(kindsFor(zoo, 2)).toHaveLength(3);
  });
});

describe("kinds of transport", () => {
  const [train, , tram, bus] = MODE_GROUPS;
  const rules = { modes: ["rail" as const], spacing: 400, keepRail: true };
  const doc = docWith(
    [
      station("central", 0.02, { modes: ["rail", "tram"], modePriority: 6 }),
      station("near", 0.021, { modes: ["tram"], enabled: false, off: "mode" }),
      station("far", 0.05, { modes: ["tram"], enabled: false, off: "mode" }),
      station("outside", 0.2, { modes: ["tram"], enabled: false, off: "area" }),
    ],
    { stationRules: rules },
  );

  it("counts each station once", () => {
    expect([...stationsByGroup(doc)].map(([g, s]) => [g, s.length])).toEqual([[train, 1]]);
  });

  it("offers those the area has, with what they add after spacing", () => {
    // No metro or boats there; whether there are buses takes a download.
    expect(addableModes(doc)).toEqual([
      { group: tram, adds: ["far"] },
      { group: bus, adds: null },
    ]);
    const trams = { ...rules, spacing: 5000 };
    expect(addableModes({ ...doc, stationRules: trams }).map((a) => a.group)).toEqual([bus]);
  });
});

it("measures how much of the area the zones cover, without counting overlaps twice", () => {
  // About 11.1 km wide and high, so a radius of 2 km covers about a tenth.
  const one = docWith([station("a", 0.05)], { radius: 2000 });
  expect(zoneCoverage(one)).toBeCloseTo((Math.PI * 4) / 11.13 ** 2, 1);
  const twice = docWith([station("a", 0.05), station("b", 0.05)], { radius: 2000 });
  expect(zoneCoverage(twice)).toBe(zoneCoverage(one));
});

it("names zone sizes after themselves, reuses them, and renames or removes them", () => {
  let doc = docWith([station("a", 0.01), station("b", 0.02)], { radius: 400 });
  doc = reduce(doc, sizeAction(doc, ["a"], 600));
  doc = reduce(doc, sizeAction(doc, ["b"], 600));
  expect(doc.tiers).toEqual({ "600 m": 600 });
  expect(doc.stations.map((s) => s.tier)).toEqual(["600 m", "600 m"]);

  doc = reduce(doc, sizeAction(doc, ["b"], 400));
  doc = reduce(doc, renameSizeAction(doc, "600 m", "Outer"));
  expect(doc.stations.map((s) => s.tier)).toEqual(["Outer", undefined]);

  doc = reduce(doc, removeSizeAction(doc, "Outer"));
  expect(doc.tiers).toEqual({});
  expect(doc.stations[0].tier).toBeUndefined();
});

it("never changes other stations' zone size along with the chosen ones", () => {
  let doc = docWith([station("a", 0.01), station("b", 0.02)], { radius: 400 });
  doc = reduce(doc, sizeAction(doc, ["a"], 600));
  doc = reduce(doc, resizeAction(doc, "600 m", 750));
  expect(doc.tiers).toEqual({ "750 m": 750 });
  doc = reduce(doc, sizeAction(doc, ["b"], 600));
  expect(doc.stations.map((s) => radiusOf(doc, s))).toEqual([750, 600]);

  // As in a game file.
  doc = { ...doc, tiers: { "600 m": 500, "750 m": 750 } };
  doc = reduce(doc, sizeAction(doc, ["a"], 600));
  expect(doc.stations.map((s) => radiusOf(doc, s))).toEqual([600, 500]);
});

it("sizes a kind of transport as a rule, also for stations that come later", () => {
  const tram = (uid: string, lng: number) =>
    station(uid, lng, { modes: ["tram"], modePriority: 3, osmId: uid });
  const kind = MODE_GROUPS.find((g) => g.name === "Tram")!;
  let doc = docWith([station("hb", 0.01, { modes: ["rail"] }), tram("a", 0.02)], { radius: 400 });
  doc = reduce(doc, kindSizeAction(doc, kind, 300));
  doc = reduce(doc, { type: "stations/add", stations: [tram("b", 0.03), tram("c", 0.04)] });
  const sizes = () => Object.fromEntries(doc.stations.map((s) => [s.uid, radiusOf(doc, s)]));
  expect(sizes()).toEqual({ hb: 400, a: 300, b: 300, c: 300 });

  // A station's own size wins, also when it is the usual one.
  doc = reduce(doc, sizeAction(doc, ["b"], 400));
  doc = reduce(doc, sizeAction(doc, ["c", "hb"], 600));
  doc = reduce(doc, kindSizeAction(doc, kind, 200));
  expect(sizes()).toEqual({ hb: 600, a: 200, b: 400, c: 600 });
  expect(rulesText(doc).split("\n").slice(5, 9)).toEqual([
    "• Hiding radius: 600 m around each station, except",
    "  – 200 m at tram stops",
    "  – 400 m at: b",
    "  – 600 m at: c",
  ]);

  // The file names it, so the rule is there again when the game is opened.
  const built = assembleGame(doc);
  if (!built.ok) throw new Error(built.errors.join());
  expect(built.definition.hidingZones.tierOverrides).toEqual({
    Tram: 200,
    "400 m": 400,
    "600 m": 600,
  });
  let opened = docFromGame(built.definition);
  opened = reduce(opened, { type: "stations/add", stations: [tram("d", 0.05)] });
  expect(opened.stations.map((s) => radiusOf(opened, s))).toEqual([600, 200, 400, 600, 200]);

  doc = reduce(doc, kindSizeAction(doc, kind, 400));
  expect(sizes()).toEqual({ hb: 600, a: 400, b: 400, c: 600 });
});

describe("how the stations were chosen", () => {
  const doc = docWith([
    station("a", 0.01, { modes: ["rail"], modePriority: 6 }),
    station("b", 0.02, { modes: ["tram"], modePriority: 3 }),
    station("c", 0.021, { modes: ["tram"], enabled: false, off: "spacing" }),
    station("d", 0.03, { modes: ["bus"], enabled: false, off: "mode" }),
  ]);
  const choice = (rules: Partial<CreatorDoc["stationRules"]>) =>
    stationChoice({
      ...doc,
      stationRules: { modes: ["rail", "tram"], spacing: 600, keepRail: true, ...rules },
    });

  it("says which kinds the spacing leaves alone", () => {
    expect(choice({})).toEqual({
      how: "all train stations, tram stops at least 600 m apart, the busiest can be closer",
      hasSpacing: true,
      used: 2,
      found: 3,
    });
    expect(choice({ modes: ["rail"] }).hasSpacing).toBe(true);
    expect(choice({ spacing: 0 }).how).toBe("all train and tram stations");
    const [first, ...others] = doc.stations;
    const byHand = { ...doc, stations: [{ ...first, removed: true, enabled: false }, ...others] };
    expect(stationChoice(byHand).how).toMatch(/, less those left out by hand$/);
    expect(choice({ keepRail: false }).how).toBe(
      "train and tram stations at least 600 m apart, the busiest can be closer",
    );
  });
});

it("tells what is usual for another size of game, and changes to it", () => {
  const museum = {
    ...makeLayer("Museum", [poi("A", 0.01, 0.01), poi("B", 0.02, 0.02)], {
      enabledFor: ["matching", "measuring"],
    }),
    source: { key: "museum" },
  };
  const doc: CreatorDoc = {
    ...newDoc("Big", rectanglePlayArea([0, 0, 0.1, 0.1]), "meters", "small"),
    layers: [museum],
  };
  expect(usualForSize(doc)).toBeNull();
  const medium: CreatorDoc = { ...doc, size: "medium" };
  const usual = usualForSize(medium)!;
  expect(usual.changes).toEqual(["Turn on Tentacles for Museum"]);
  const changed = reduce(medium, usual.action);
  expect(changed.layers[0].enabledFor).toEqual(["matching", "measuring", "tentacle"]);
  expect(usualForSize(changed)).toBeNull();
  expect(usualForSize({ ...changed, size: "small" })!.changes).toEqual([
    "Turn off Tentacles for Museum",
  ]);
});

it("changes sizes to usual ones in the other unit", () => {
  const doc = docWith([], {
    radius: 400,
    tiers: { Tram: 300, Odd: 230 },
    radars: [500, 1000, 2000, 5000, 10000, 15000],
  });
  const miles = reduce(doc, { type: "unit", unit: "miles" });
  expect([miles.radius, miles.tiers.Tram]).toEqual([0.25, 0.2]);
  expect(miles.radars).toEqual([0.25, 0.5, 1, 3, 5, 10]);
  expect(reduce(miles, { type: "unit", unit: "meters" }).radars).toEqual(doc.radars);
});

it("changes the unit there and back without losing a size", () => {
  const doc = docWith([], { radius: 475, tiers: { Outer: 610 }, radars: [400, 500, 600] });
  const miles = reduce(doc, { type: "unit", unit: "miles" });
  expect(miles.radars).toHaveLength(3);
  expect(reduce(miles, { type: "unit", unit: "meters" })).toEqual(doc);
  const changed = reduce(miles, { type: "set", patch: { radius: 0.5 } });
  expect(reduce(changed, { type: "unit", unit: "meters" }).radius).toBe(800);
});
