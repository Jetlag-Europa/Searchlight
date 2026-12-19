import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GameDefinition } from "@searchlight/shared";
import { afterEach, describe, expect, it } from "vitest";

import { compileGameDefinition, radarRadii } from "@/game-definition/compile";
import {
  compiledGameAtom,
  isQuestionSupported,
  setActiveGameDefinition,
} from "@/game-definition/store";
import { askedHints, askedVariants, firstUnasked, radarVariant } from "@/lib/askedQuestions";
import { addQuestion, hiderMode, questions } from "@/lib/context";
import {
  defaultQuestionLabel,
  normalizeQuestionName,
  QUESTION_NAME_MAX_LENGTH,
  questionName,
  setQuestionName,
} from "@/lib/questionNames";
import { nameLength, ruledOutZones, STATION_NAME_LENGTH } from "@/lib/stationNameLength";
import { hiderifyQuestion, resolveCompiledQuestion } from "@/maps";
import { type Questions, questionSchema } from "@/maps/schema";

const empty = { type: "FeatureCollection", features: [] };
const game = (extra: object = {}, radius?: number) =>
  ({
    id: "add-question",
    name: "Add Question",
    serverId: "home-games",
    map: { center: [10, 50], playArea: empty },
    hidingZones: radius ? { radius, unit: "meters", features: empty } : { features: empty },
    ...extra,
  }) as unknown as GameDefinition;
const layer = (name: string) => ({
  name,
  enabledFor: ["matching", "measuring", "tentacle"],
  data: {
    type: "FeatureCollection",
    features: [10, 10.1].map((lng, i) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lng, 50] },
      properties: { name: `${name} ${"AB"[i]}` },
    })),
  },
});
const layered = game(
  { radars: [500, 1000, 2000], features: [layer("Airport"), layer("Museum")] },
  500,
);
const at = { lat: 50, lng: 10 };
const add = (id: string, data: object = {}) =>
  addQuestion({ id, data: { ...at, ...data } } as never);
const dataOf = (i: number) => questions.get()[i].data as any;

afterEach(() => {
  setActiveGameDefinition(null);
  questions.set([]);
  hiderMode.set(false);
});

describe("asked questions", () => {
  // Only what identifies a question matters here.
  const list = [
    { id: "matching", key: 1, data: { type: "matching-airport" } },
    { id: "matching", key: 2, data: { type: "matching-museum", enabled: false } },
    { id: "matching", key: 3, data: { type: "custom-points" } },
    { id: "measuring", key: 4, data: { type: "measuring-airport" } },
    { id: "tentacles", key: 5, data: { locationType: "tentacle-museum" } },
    { id: "tentacles", key: 6, data: { locationType: "custom" } },
    { id: "radius", key: 7, data: { radius: 2, unit: "kilometers" } },
  ] as unknown as Questions;

  it("lists the types each family asked, disabled ones included, but not the asking one", () => {
    expect(askedVariants(list, "matching")).toEqual(
      new Set(["matching-airport", "matching-museum"]),
    );
    expect(askedVariants(list, "measuring")).toEqual(new Set(["measuring-airport"]));
    expect(askedVariants(list, "tentacles")).toEqual(new Set(["tentacle-museum"]));
    expect(askedVariants(list, "matching", 1)).toEqual(new Set(["matching-museum"]));
    expect(askedHints(list, "matching", 2)).toEqual({ "matching-airport": "✓ asked" });
  });

  it("compares radar sizes by length, leaving out a radius of 0 or less, or none", () => {
    const asked = askedVariants(list, "radius");
    expect(asked).toEqual(new Set([radarVariant(2, "kilometers")]));
    expect(asked.has(radarVariant(2000, "meters"))).toBe(true);
    expect(asked.has(radarVariant(2, "miles"))).toBe(false);
    const radars = [2, 0, -3, null, Number.NaN].map((radius, key) => ({
      id: "radius",
      key,
      data: { radius, unit: "kilometers" },
    })) as unknown as Questions;
    expect(askedVariants(radars, "radius")).toEqual(new Set([radarVariant(2, "kilometers")]));
  });

  it("picks the first candidate not asked, or the first if all were", () => {
    const id = (s: string) => s;
    expect(firstUnasked(["a", "b", "c"], new Set(["a"]), id)).toBe("b");
    expect(firstUnasked(["a", "b"], new Set(["a", "b"]), id)).toBe("a");
    expect(firstUnasked([], new Set(), id)).toBeUndefined();
  });
});

describe("adding a question", () => {
  it("moves matching, measuring and tentacles to the next type not asked yet", () => {
    setActiveGameDefinition(layered);
    for (const id of ["matching", "measuring", "tentacles"]) [1, 2, 3].forEach(() => add(id));
    expect(questions.get().map((q: any) => q.data.type ?? q.data.locationType)).toEqual([
      "matching-airport",
      "matching-museum",
      // Every type was asked: back to the first.
      "matching-airport",
      "measuring-airport",
      "measuring-museum",
      "measuring-airport",
      "tentacle-airport",
      "tentacle-museum",
      "tentacle-airport",
    ]);
  });

  it("counts a disabled question as asked, and keeps a type the caller picked", () => {
    setActiveGameDefinition(layered);
    add("matching", { enabled: false });
    add("matching");
    add("matching", { type: "matching-airport" });
    expect([1, 2].map((i) => dataOf(i).type)).toEqual(["matching-museum", "matching-airport"]);
  });

  it("starts a radar at the first declared size not asked yet, or keeps the one picked", () => {
    setActiveGameDefinition(layered);
    // 0.5 km asks the declared 500 m.
    add("radius", { radius: 0.5, unit: "kilometers" });
    add("radius");
    expect(dataOf(1)).toMatchObject({ radius: 1000, unit: "meters" });
    questions.set([]);
    setActiveGameDefinition(game({ radars: [400, 600] }));
    add("radius");
    add("radius", { radius: 600, unit: "meters" });
    expect(questions.get()[0].id).toBe("radius");
    expect([dataOf(0), dataOf(1)]).toMatchObject([
      { radius: 400, unit: "meters" },
      { radius: 600, unit: "meters" },
    ]);
    // radars: true starts at the base hiding radius.
    questions.set([]);
    setActiveGameDefinition(game({ radars: true }, 350));
    add("radius");
    expect(dataOf(0)).toMatchObject({ radius: 350, unit: "meters" });
  });

  it("adds the player-drawn variant of each layer-backed family in a game without layers", () => {
    setActiveGameDefinition(game());
    ["matching", "measuring", "tentacles", "tentacles"].forEach((id) => add(id));
    const [matching, measuring, tentacles, otherTentacles] = questions.get() as any[];
    expect(matching.data.type).toBe("custom-points");
    expect(measuring.data.type).toBe("custom-measure");
    expect(tentacles.data).toMatchObject({ locationType: "custom", places: [] });
    // Each question gets its own list of drawn places.
    expect(tentacles.data.places).not.toBe(otherTentacles.data.places);
    // Radar and thermometer still need declaring.
    questions.set([]);
    expect(() => add("radius")).toThrow("not part of the active game");
    expect(questions.get()).toEqual([]);
  });

  it("throws until the game's definition has loaded", () => {
    for (const [id, data] of [
      ["radius"],
      ["matching"],
      ["tentacles", { locationType: "custom" }],
    ] as const) {
      expect(() => add(id, data)).toThrow("The game has not loaded yet");
    }
    expect(questions.get()).toEqual([]);
  });
});

describe("declared radar radii", () => {
  it("lists the declared radii, or the hiding radius for radars: true", () => {
    const radii = (extra: object) => radarRadii(compileGameDefinition(game(extra, 350)));
    expect(radii({})).toEqual([]);
    expect(radii({ radars: true })).toEqual([{ value: 350, unit: "meters" }]);
    expect(radii({ radars: [400, 600, 400], unit: "kilometers" })).toEqual([
      { value: 400, unit: "kilometers" },
      { value: 600, unit: "kilometers" },
    ]);
  });

  it("resolves radar questions of a radii-list game to a compiled radar", () => {
    setActiveGameDefinition(game({ radars: [400, 600], thermometer: true }));
    const compiled = compiledGameAtom.get()!;
    const family = (id: string, data: object) =>
      resolveCompiledQuestion({ id, data }, compiled)?.family;
    expect(family("radius", { radius: 600, unit: "meters" })).toBe("radius");
    expect(family("thermometer", {})).toBe("thermometer");
  });
});

describe("question names", () => {
  const radar = (data: object = {}) =>
    questionSchema.parse({ id: "radius", data: { lat: 50, lng: 6, ...data } });

  it("numbers questions within their type", () => {
    const list = [
      { id: "radius", key: 1 },
      { id: "thermometer", key: 2 },
      { id: "radius", key: 3 },
    ] as const;
    expect([1, 2, 3, 4].map((key) => defaultQuestionLabel(list, key))).toEqual([
      "Radius 1",
      "Thermometer 1",
      "Radius 2",
      "",
    ]);
  });

  it("tidies typed names, treats blank as no name and reads only strings", () => {
    expect(normalizeQuestionName("  Airport   radar ")).toBe("Airport radar");
    expect(normalizeQuestionName("   ")).toBeUndefined();
    expect(normalizeQuestionName("x".repeat(100))).toHaveLength(QUESTION_NAME_MAX_LENGTH);
    // An emoji at the limit is kept whole or dropped, never split.
    const atLimit = normalizeQuestionName("x".repeat(QUESTION_NAME_MAX_LENGTH - 1) + "🚉🚉")!;
    expect(Array.from(atLimit)).toHaveLength(QUESTION_NAME_MAX_LENGTH);
    expect(atLimit.endsWith("🚉")).toBe(true);
    expect(atLimit.isWellFormed()).toBe(true);
    expect([{ name: " Bridge " }, { name: 42 }, {}].map(questionName)).toEqual([
      "Bridge",
      undefined,
      undefined,
    ]);
    // A cleared name drops the key.
    const data: { name?: string } = {};
    setQuestionName(data, "Station");
    expect(data).toEqual({ name: "Station" });
    setQuestionName(data, undefined);
    expect("name" in data).toBe(false);
  });

  it("keeps a name through the schema, so a pasted question keeps it, and ignores a malformed one", () => {
    expect(radar({ name: "  North radar " }).data.name).toBe("North radar");
    const train = { latA: 50, lngA: 6, latB: 51, lngB: 6, name: "Train" };
    expect(questionSchema.parse({ id: "thermometer", data: train }).data.name).toBe("Train");
    expect(radar({ name: { evil: true } }).data.name).toBeUndefined();
    expect(radar().data.name).toBeUndefined();
    const points = { ...at, type: "custom-points", geo: [], name: 7 };
    expect(isQuestionSupported({ id: "matching", key: 1, data: points }, null)).toBe(true);
  });
});

describe("station name length", () => {
  const limburg = (extra = {}) => {
    const file = readFileSync(resolve("tests/fixtures/games/south-limburg-2026.game.json"), "utf8");
    setActiveGameDefinition({ ...JSON.parse(file), ...extra });
    return compiledGameAtom.get()!.hidingZones.stations!;
  };

  it("rules out the zones whose names don't fit the answer, once answered", () => {
    const zones = limburg();
    const [lng, lat] = zones[0].coordinates;
    const data: any = { type: STATION_NAME_LENGTH, lat, lng, drag: true };
    questions.set([{ id: "matching", key: 1, data }]);
    expect(ruledOutZones.get()).toEqual([]);
    questions.set([{ id: "matching", key: 1, data: { ...data, same: true } }]);
    const sameLength = zones.filter((zone) => nameLength(zone.name) === nameLength(zones[0].name));
    expect(sameLength.length).toBeGreaterThan(0);
    expect(ruledOutZones.get()).toHaveLength(zones.length - sameLength.length);
    expect(ruledOutZones.get()).not.toContain(String(zones[0].id));
  });

  it("is answered in hider mode from the zone nearest the hider, when the game declares it", async () => {
    const zones = limburg({ stationNameLength: true });
    const [lng, lat] = zones[0].coordinates;
    const other = zones.find((zone) => nameLength(zone.name) !== nameLength(zones[0].name))!;
    const question: any = {
      id: "matching",
      key: 1,
      data: { type: STATION_NAME_LENGTH, lat, lng, drag: true },
    };
    hiderMode.set({ latitude: other.coordinates[1], longitude: other.coordinates[0] });
    await hiderifyQuestion(question);
    expect(question.data.same).toBe(false);
    hiderMode.set({ latitude: lat, longitude: lng });
    await hiderifyQuestion(question);
    expect(question.data.same).toBe(true);
  });
});
