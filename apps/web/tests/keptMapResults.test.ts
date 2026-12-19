import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { STORED_USER_KEY, verifiedUserId } from "@/lib/activeSession";
import { polyGeoJSON } from "@/lib/context";
import { computePerQuestionRegions, determinePlanningPolygons, eliminationMask } from "@/maps";
import type * as GeoUtils from "@/maps/geo-utils";
import { survivingZoneIndexes } from "@/maps/geo-utils/hidingZones";
import { calculateFilterZoneIndexes } from "@/maps/geo-utils/zoneFilter";

import { FakeIndexedDB } from "./fakeIndexedDB";

const idb = new FakeIndexedDB();
vi.stubGlobal("indexedDB", idb);
verifiedUserId.set("alice");
const local = new Map([[STORED_USER_KEY, "alice"]]);
vi.stubGlobal("localStorage", { getItem: (key: string) => local.get(key) ?? null });
vi.stubEnv("PUBLIC_BUILD_ID", "build-1");

// Every game loaded here is the same revision.
vi.mock("@/game-definition/store", async (importActual) => ({
  ...(await importActual<object>()),
  revisionOf: () => '["stockholm","rev-1"]',
}));
let buffers = 0;
let crashes = 0;
vi.mock("@/maps/geo-utils", async (importActual) => {
  const actual = await importActual<typeof GeoUtils>();
  return {
    ...actual,
    arcBuffer: (...args: Parameters<typeof actual.arcBuffer>) => {
      buffers++;
      return actual.arcBuffer(...args);
    },
    arcBufferToPoint: (...args: Parameters<typeof actual.arcBufferToPoint>) =>
      crashes-- > 0
        ? Promise.reject(new actual.GeometryWorkerError("crashed"))
        : actual.arcBufferToPoint(...args),
  };
});

// A fresh load of the game: new objects, so nothing is cached in memory.
function load() {
  setActiveGameDefinition(
    JSON.parse(
      readFileSync(resolve(process.cwd(), "tests/fixtures/games/stockholm-2026.game.json"), "utf8"),
    ),
  );
  const compiled = compiledGameAtom.get()!;
  polyGeoJSON.set(compiled.playArea);
  return compiled;
}

const radar = (key: number, radius: number, drag = false): any => ({
  id: "radius",
  key,
  data: { lat: 59.33, lng: 18.06, radius, unit: "kilometers", within: true, drag },
});

async function draw() {
  const compiled = load();
  const regions = await computePerQuestionRegions(
    [radar(1, 5), radar(2, 3)],
    compiled.playArea,
    false,
  );
  const board = await eliminationMask(regions, compiled.playArea);
  const zones = await survivingZoneIndexes(compiled, regions, calculateFilterZoneIndexes);
  const outlines = await determinePlanningPolygons([radar(1, 5), radar(3, 2, true)], true);
  return { regions, board, zones, outlines };
}

afterEach(() => setActiveGameDefinition(null));

describe("a reload", () => {
  it("draws the map from the results kept by the load before", async () => {
    const first = await draw();
    expect(buffers).toBe(3);
    expect(first.outlines[1]).toBeTruthy();
    // Regions, mask, zones and the outline, written once the page is quiet.
    await vi.waitFor(() => expect(idb.stores.get("values")?.size).toBe(5), { timeout: 5000 });

    buffers = 0;
    const second = await draw();
    expect(buffers).toBe(0);
    expect(second).toEqual(first);
  });

  it("doesn't keep an outline that failed", async () => {
    load();
    const drawn: any = {
      id: "measuring",
      key: 4,
      data: {
        type: "custom-measure",
        lat: 59.33,
        lng: 18.06,
        geo: {
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: {},
              geometry: { type: "Point", coordinates: [18.1, 59.34] },
            },
          ],
        },
        hiderCloser: true,
        drag: true,
      },
    };
    crashes = 1;
    expect((await determinePlanningPolygons([drawn], true))[0]).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    load();
    expect((await determinePlanningPolygons([drawn], true))[0]).toBeTruthy();
  });
});
