import { describe, expect, it } from "vitest";

import { zoneCoverage } from "@/components/creator/panel/coverage";
import { kindsFor, questionText } from "@/components/creator/panel/questionTexts";
import { checkDistance, readDistance, showArea, showDistance } from "@/lib/creator/distance";
import { MODE_GROUPS, stationsByGroup, wouldAdd } from "@/lib/creator/modes";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorDoc, type Layer, reduce, type Station } from "@/lib/creator/state/doc";
import { removeSizeAction, renameSizeAction, sizeAction } from "@/lib/creator/zoneSizes";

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
  ] as const)("reads %j on a map in %s", (text, unit, value) => {
    expect(checkDistance(text, unit)).toEqual({ value });
  });

  it("turns down what can't be a zone and says what can", () => {
    for (const text of ["", "0", "-3", "far", "10 m", "100,000 km"]) {
      expect(checkDistance(text, "meters")).toEqual({ problem: "Use 50 m to 50 km" });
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
    expect(questionText("tentacle", layer("IKEA", "points"))).toBe("Which IKEA is closest?");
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

  it("knows what another one would add after spacing", () => {
    expect(wouldAdd(doc, tram)).toEqual(["far"]);
    expect(wouldAdd(doc, bus)).toBeNull();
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
