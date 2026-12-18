import "./arcgisNode";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as turf from "@turf/turf";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  compiledGameAtom,
  filterSupportedQuestions,
  setActiveGameDefinition,
} from "@/game-definition/store";
import { hiderMode, polyGeoJSON } from "@/lib/context";
import { computePerQuestionRegions, determinePlanningPolygon, hiderifyQuestion } from "@/maps";
import type * as GeoUtils from "@/maps/geo-utils";

// Radars of these radii stand in for geometry that fails in each way.
const FAILS_ONCE_RADIUS = 8;
const SUPERSEDED_RADIUS = 7;
const WORKER_FAILS_RADIUS = 9;
// Waits for `gate` before it is buffered.
const GATED_RADIUS = 6;
let failOnce = false;
let gate: Promise<void> | undefined;
const buffered: unknown[] = [];
vi.mock("@/maps/geo-utils", async (importActual) => {
  const actual = await importActual<typeof GeoUtils>();
  return {
    ...actual,
    arcBuffer: async (...args: Parameters<typeof actual.arcBuffer>) => {
      buffered.push(args[1]);
      if (args[1] === GATED_RADIUS) await gate;
      if (args[1] === SUPERSEDED_RADIUS) throw new actual.SupersededError();
      if (args[1] === WORKER_FAILS_RADIUS) throw new actual.GeometryWorkerError();
      if (args[1] === FAILS_ONCE_RADIUS && failOnce) {
        failOnce = false;
        throw new Error("Geometry failed");
      }
      return actual.arcBuffer(...args);
    },
  };
});

const { GeometryWorkerError, SupersededError } = await import("@/maps/geo-utils");

function loadStockholm() {
  setActiveGameDefinition(
    JSON.parse(
      readFileSync(resolve(process.cwd(), "tests/fixtures/games/stockholm-2026.game.json"), "utf8"),
    ),
  );
  const compiled = compiledGameAtom.get()!;
  polyGeoJSON.set(compiled.playArea);
  return compiled.playArea;
}

afterEach(() => {
  setActiveGameDefinition(null);
  hiderMode.set(false);
});

const radar = (key: number, data: Record<string, unknown> = {}): any => ({
  id: "radius",
  key,
  data: {
    lat: 59.33,
    lng: 18.06,
    radius: 5,
    unit: "kilometers",
    within: true,
    drag: false,
    ...data,
  },
});

const area = (region: any) => turf.area(region);

describe("a radar with a radius of 0 or less, or none", () => {
  for (const radius of [0, -1, null]) {
    it(`(${radius}) eliminates nothing, and the other radar still draws, also in hider mode`, async () => {
      const base = loadStockholm();
      for (const hider of [false, { latitude: 59.33, longitude: 18.06 }] as const) {
        hiderMode.set(hider);
        const questions = filterSupportedQuestions(
          [radar(1), radar(2, { radius })],
          compiledGameAtom.get()!,
        ) as any[];
        expect(questions).toHaveLength(2);
        for (const question of questions) await hiderifyQuestion(question);

        const regions = await computePerQuestionRegions(questions, base, false);
        expect(area(regions[0].region)).toBeLessThan(area(base) / 2);
        expect(area(regions[1].region)).toBeCloseTo(area(base), -3);
      }
    });

    it(`(${radius}) has no planning outline`, async () => {
      loadStockholm();
      expect(
        await determinePlanningPolygon(radar(1, { radius, drag: true }), true),
      ).toBeUndefined();
    });
  }
});

describe("a question whose geometry fails", () => {
  it("eliminates nothing, uncached, so it's drawn once it works again", async () => {
    const base = loadStockholm();
    const questions = [radar(1, { radius: FAILS_ONCE_RADIUS })];
    failOnce = true;
    const [failed] = await computePerQuestionRegions(questions, base, false);
    expect(area(failed.region)).toBeCloseTo(area(base), -3);
    const [drawn] = await computePerQuestionRegions(questions, base, false);
    expect(area(drawn.region)).toBeLessThan(area(base) / 2);
  });

  it("still stops the refresh when superseded or the worker failed", async () => {
    const base = loadStockholm();
    for (const [radius, error] of [
      [SUPERSEDED_RADIUS, SupersededError],
      [WORKER_FAILS_RADIUS, GeometryWorkerError],
    ] as const)
      await expect(
        computePerQuestionRegions([radar(1), radar(2, { radius })], base, false),
      ).rejects.toBeInstanceOf(error);
  });
});

describe("the questions' regions", () => {
  it("are worked out side by side and come back in order", async () => {
    const base = loadStockholm();
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    buffered.length = 0;
    const questions = [radar(1, { radius: GATED_RADIUS }), radar(2), radar(3, { radius: 4 })];
    const pending = computePerQuestionRegions(questions, base, false);
    // The later radars are buffered while the first waits.
    await vi.waitFor(() => expect(buffered).toEqual([GATED_RADIUS, 5, 4]));
    open();
    const regions = await pending;
    expect(regions.map(({ question }) => question.key)).toEqual([1, 2, 3]);
    expect(area(regions[0].region)).toBeGreaterThan(area(regions[1].region));
    expect(area(regions[1].region)).toBeGreaterThan(area(regions[2].region));
  });

  it("are worked out once for the same question twice", async () => {
    const base = loadStockholm();
    buffered.length = 0;
    const regions = await computePerQuestionRegions(
      [radar(1, { radius: 3 }), radar(2, { radius: 3 })],
      base,
      false,
    );
    expect(buffered).toEqual([3]);
    expect(regions[0].region).toBe(regions[1].region);
  });
});
