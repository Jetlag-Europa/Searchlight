import { bboxPolygon, polygon } from "@turf/turf";
import { afterEach, expect, test, vi } from "vitest";
import { compileGameDefinition } from "@/game-definition/compile";
import { activeGameDefinitionAtom, isQuestionSupported } from "@/game-definition/store";
import {
  advice,
  captureWeather,
  reading,
  roundWeather,
  readWeatherLink,
  snapshotSchema,
  weatherLink,
} from "@/lib/weather";
import { disabledStations, perQuestionMapData, questions } from "@/lib/context";
import { decodeWeatherZones, encodeWeatherZones } from "@/lib/weatherZonePreview";
import { shareWeatherZones, weatherExclusions, zoneAllowsWeather } from "@/lib/weatherZones";
import { computePerQuestionRegions } from "@/maps";
import { questionSchema } from "@/maps/schema";
import game from "./fixtures/games/south-limburg-2026.game.json";
import type { GameDefinition } from "@searchlight/shared";

const snapshot = snapshotSchema.parse({
  version: 1,
  step: 1,
  temperatureUnit: "C",
  metric: "temperature",
  askedAt: 1234,
  bounds: [1, 1, 7, 7],
  values: Array.from({ length: 49 }, (_, i) => i),
  seeker: 24,
});
afterEach(() => vi.unstubAllGlobals());
test("both teams use the same rounded surface, including at the edges", () => {
  expect(reading(snapshot, 1, 1)).toBe(0);
  expect(reading(snapshot, 7, 7)).toBe(48);
  expect(reading(snapshot, 1.5, 1.5)).toBe(4);
  expect(reading(snapshot, 0, 3)).toBeUndefined();
  expect(advice(snapshot, 4, 4.4)).toContain("Tie");
  expect(advice(snapshot, 4, 4.6)).toContain("Higher");
  expect(advice(snapshot, 4, 3)).toContain("Lower");
  vi.stubGlobal("location", { origin: "https://example.org" });
  expect(readWeatherLink(weatherLink(snapshot).split("=")[1])).toEqual(snapshot);
  expect(readWeatherLink("invalid")).toBeNull();
});
test("Weather is opt-in and filters zones separately from the area mask", async () => {
  for (const higher of [true, false]) {
    const q = questionSchema.parse({
      id: "weather",
      data: { lat: 4, lng: 4, metric: "temperature", snapshot, higher },
    });
    expect(isQuestionSupported(q, compileGameDefinition(game as unknown as GameDefinition))).toBe(
      false,
    );
    expect(
      isQuestionSupported(
        q,
        compileGameDefinition({ ...game, weather: true } as unknown as GameDefinition),
      ),
    ).toBe(true);
    expect(await computePerQuestionRegions([q], {}, false)).toEqual([]);
  }
});
test.each([
  ["wind", "wind_speed_10m"],
  ["air", "us_aqi"],
  ["temperature", "temperature_2m"],
  ["humidity", "relative_humidity_2m"],
] as const)("captures only %s at ask time", async (metric, field) => {
  const fetcher = vi.fn(async (url: URL) => {
    expect(url.searchParams.get("current")).toBe(field);
    expect(url.searchParams.get("latitude")?.split(",")).toHaveLength(49);
    return Response.json(
      Array.from({ length: 49 }, (_, location_id) => ({ location_id, current: { [field]: 20.4 } })),
    );
  });
  vi.stubGlobal("fetch", fetcher);
  expect((await captureWeather(metric, snapshot.bounds, 3, 4)).seeker).toBe(20);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
test("rain uses the fraction of wet full-day forecasts and missing data fails safely", async () => {
  const daily = Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [
      ["rain_sum_member" + i, [i < 5 ? 1 : 0]],
      ["showers_sum_member" + i, [0]],
    ]).flat(),
  );
  vi.stubGlobal("fetch", async () =>
    Response.json(Array.from({ length: 49 }, (_, location_id) => ({ location_id, daily }))),
  );
  expect((await captureWeather("rain", snapshot.bounds, 3, 4)).seeker).toBe(25);
  await expect(captureWeather("humidity", snapshot.bounds, 3, 4)).rejects.toThrow("incomplete");
});

test("step precision changes which readings tie, including negative temperatures", () => {
  expect(roundWeather(10.375, 0.25)).toBe(10.5);
  expect(roundWeather(-2.26, 0.5)).toBe(-2.5);
  expect(roundWeather(-2.25, 0.5)).toBe(-2);
  expect(roundWeather(0.15, 0.1)).toBe(0.2);
  expect(roundWeather(0.3, 0.1)).toBe(0.3);
  const fine = snapshotSchema.parse({ ...snapshot, step: 0.25 });
  expect(advice(snapshot, 4, 4.4)).toContain("Tie");
  expect(advice(fine, 4, 4.4)).toBe("24.5°C · Higher");
  expect(advice(fine, 4, 4.1)).toContain("Tie");
  expect(snapshotSchema.safeParse({ ...fine, step: 0 }).success).toBe(false);
  expect(snapshotSchema.safeParse({ ...fine, temperatureUnit: undefined }).success).toBe(false);
});

test("Fahrenheit is converted before rounding and both teams share the frozen scale", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      Array.from({ length: 49 }, (_, location_id) => ({
        location_id,
        current: { temperature_2m: 10.2 },
      })),
    ),
  );
  vi.stubGlobal("location", { origin: "https://example.org" });
  const s = await captureWeather("temperature", snapshot.bounds, 2, 3, {
    temperatureUnit: "F",
    temperature: 0.25,
  });
  expect(s.seeker).toBe(50.25);
  const linked = readWeatherLink(weatherLink(s).split("=")[1])!;
  expect(advice(linked, 5.4, 6.3)).toBe("50.25°F · Tie · choose Higher or Lower");
  expect(advice(snapshot, 4, 4)).toBe("24°C · Tie · choose Higher or Lower");
});

test("weather keeps ties on either side, including a narrow tie at the zone edge", () => {
  const s = { ...snapshot, values: snapshot.values.map((i) => i % 7), seeker: 3 };
  const zone = (left: number, right: number) => bboxPolygon([left, 2, right, 2.1]).geometry;
  expect(zoneAllowsWeather(zone(3, 3.49), s, true)).toBe(false);
  expect(zoneAllowsWeather(zone(3, 3.5), s, true)).toBe(true);
  expect(zoneAllowsWeather(zone(3.51, 4.49), s, true)).toBe(true);
  expect(zoneAllowsWeather(zone(3.51, 4.49), s, false)).toBe(true);
  expect(zoneAllowsWeather(zone(4.5, 5), s, false)).toBe(false);
  expect(zoneAllowsWeather(zone(3, 3.5), { ...s, step: 0.25 }, true)).toBe(false);
  expect(zoneAllowsWeather(zone(0.9, 1.1), s, true)).toBe(true);
});

test("weather detects interior peaks, holes and an extremum between vertices", () => {
  const s = { ...snapshot, values: snapshot.values.map((i) => (i === 8 ? 4 : 0)), seeker: 4 };
  const outer = bboxPolygon([1, 1, 3, 3]).geometry;
  expect(zoneAllowsWeather(outer, s, true)).toBe(true);
  const hole = bboxPolygon([1.5, 1.5, 2.5, 2.5]).geometry;
  expect(
    zoneAllowsWeather(
      { ...outer, coordinates: [...outer.coordinates, ...hole.coordinates] },
      s,
      true,
    ),
  ).toBe(false);
  // 4xy on the unit triangle peaks at the midpoint of its diagonal.
  const triangle = polygon([
    [
      [1, 1],
      [2, 1],
      [1, 2],
      [1, 1],
    ],
  ]).geometry;
  expect(zoneAllowsWeather(triangle, { ...s, seeker: 1 }, true)).toBe(true);
  expect(zoneAllowsWeather(triangle, { ...s, seeker: 2 }, true)).toBe(false);
});

test("visible answers combine independently at their original zone sizes", async () => {
  const definition = { ...game, weather: true } as unknown as GameDefinition;
  const frozen = {
    ...snapshot,
    bounds: game.map.bounds,
    values: snapshot.values.map((i) => i % 7),
    seeker: 3,
  };
  const card = (higher: boolean, enabled = true) =>
    questionSchema.parse({
      id: "weather",
      data: {
        lat: 50.85,
        lng: 5.87,
        metric: "temperature",
        snapshot: frozen,
        higher,
        enabled,
        drag: false,
      },
    });
  const resize = questionSchema.parse({ id: "zone-size", data: { multiplier: 2 } });
  activeGameDefinitionAtom.set(definition);
  try {
    questions.set([card(true)]);
    const west = weatherExclusions.get();
    expect(west.size).toBe(17);
    questions.set([card(true), resize, card(false, false)]);
    expect(weatherExclusions.get()).toEqual(west);
    questions.set([resize, card(true)]);
    expect(weatherExclusions.get().size).toBeLessThan(west.size);
    questions.set([card(false)]);
    const east = weatherExclusions.get();
    expect(east.size).toBeGreaterThan(0);
    const current = card(false);
    const shared = async () =>
      decodeWeatherZones(await shareWeatherZones(current.key, snapshotSchema.parse(frozen)))!;
    questions.set([current]);
    const initial = await shared();
    expect(initial).toHaveLength(51);
    expect(initial.filter((z) => z.higher)).toHaveLength(34);
    expect(initial.filter((z) => z.lower)).toHaveLength(51 - east.size);
    expect(initial.some((z) => z.lower && z.higher)).toBe(true);
    disabledStations.set([String(game.hidingZones.features.features[0].id)]);
    // Manual exclusions and custom drawings must not reveal seeker deductions.
    perQuestionMapData.set([
      {
        question: { id: "matching", data: { type: "custom-zone", same: true, name: "private" } },
        region: null,
      },
    ]);
    expect(await shared()).toEqual(initial);
    perQuestionMapData.set([{ question: { id: "radius", data: { within: true } }, region: null }]);
    expect(await shared()).toEqual([]);
    perQuestionMapData.set([]);
    disabledStations.set([]);
    questions.set([card(true), current]);
    expect(await shared()).toHaveLength(34);
    expect(initial).toHaveLength(51);
    expect(weatherExclusions.get()).toEqual(new Set([...west, ...east]));
    questions.set([]);
    expect(weatherExclusions.get().size).toBe(0);
  } finally {
    perQuestionMapData.set([]);
    questions.set([]);
    disabledStations.set([]);
    activeGameDefinitionAtom.set(null);
  }
});

test("compact zone markers round-trip public positions and both eligibility flags", () => {
  const examples = [
    { lat: -90, lng: 180, lower: true, higher: false },
    { lat: 90, lng: -180, lower: false, higher: true },
    { lat: 0, lng: 0, lower: true, higher: true },
  ];
  const packed = encodeWeatherZones(examples)!;
  expect(packed).toHaveLength(24);
  expect(decodeWeatherZones(packed)).toEqual(examples);
  expect(decodeWeatherZones("")).toEqual([]);
  for (const invalid of ["__", "%%------", "AAAAAAAA", "________"])
    expect(decodeWeatherZones(invalid)).toBeUndefined();
});
