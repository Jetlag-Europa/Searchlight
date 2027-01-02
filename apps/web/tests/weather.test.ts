import { afterEach, expect, test, vi } from "vitest";
import { compileGameDefinition } from "@/game-definition/compile";
import { isQuestionSupported } from "@/game-definition/store";
import {
  advice,
  captureWeather,
  reading,
  readWeatherLink,
  snapshotSchema,
  weatherLink,
} from "@/lib/weather";
import { computePerQuestionRegions } from "@/maps";
import { questionSchema } from "@/maps/schema";
import game from "./fixtures/games/south-limburg-2026.game.json";
import type { GameDefinition } from "@searchlight/shared";

const snapshot = snapshotSchema.parse({
  version: 1,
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
test("Weather is opt-in and neither answer eliminates area", async () => {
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
