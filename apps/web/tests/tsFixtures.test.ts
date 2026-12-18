import { expect, it } from "vitest";

import { defaultUnit } from "@/lib/context";
import { questionSchema } from "@/maps/schema";

it("defaults a thermometer to enabled and keeps an explicit false", () => {
  const enabled = (extra: object) =>
    questionSchema.parse({
      id: "thermometer",
      data: { latA: 0, lngA: 0, latB: 1, lngB: 1, warmer: true, ...extra },
    }).data.enabled;
  expect([enabled({}), enabled({ enabled: false })]).toEqual([true, false]);
});

it.each([
  // Older sessions may still hold questions from the retired built-in catalogue,
  // and a matching question no longer defaults to an airport.
  ["matching", {}, false],
  ["matching", { type: "airport" }, false],
  ["matching", { type: "zone" }, false],
  ["matching", { type: "same-train-line" }, false],
  ["measuring", { type: "mcdonalds" }, false],
  ["measuring", { type: "museum-full" }, false],
  ["tentacles", { locationType: "theme_park" }, false],
  // Game and player-drawn questions.
  ["matching", { type: "matching-zones" }, true],
  ["matching", { type: "custom-zone", geo: null }, true],
  ["matching", { type: "custom-points", geo: [] }, true],
  ["measuring", { type: "custom-measure", geo: null }, true],
  ["tentacles", { locationType: "tentacle-museums" }, true],
] as const)("parses the %s question %o: %s", (id, data, ok) => {
  expect(questionSchema.safeParse({ id, data: { lat: 0, lng: 0, ...data } }).success).toBe(ok);
});

it("starts a tentacle at 15 of the default unit, waiting for its answer", () => {
  const previous = defaultUnit.get();
  try {
    for (const unit of ["miles", "meters"] as const) {
      defaultUnit.set(unit);
      const { data } = questionSchema.parse({
        id: "tentacles",
        data: { lat: 0, lng: 0, locationType: "tentacle-museums" },
      });
      expect(data).toMatchObject({ radius: 15, unit });
      expect((data as { location?: unknown }).location).toBeUndefined();
    }
  } finally {
    defaultUnit.set(previous);
  }
});
