import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORED_USER_KEY } from "@/lib/activeSession";
import type * as GeoUtils from "@/maps/geo-utils";

import { FakeIndexedDB } from "./fakeIndexedDB";
import { memoryStorage } from "./helpers/browserFakes";
import { fixture } from "./helpers/geoFixtures";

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

const local = new Map<string, string>();
let idb: FakeIndexedDB;

async function loadStore() {
  vi.resetModules();
  idb = new FakeIndexedDB();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("localStorage", memoryStorage(local, { plain: true }));
  vi.stubEnv("PUBLIC_BUILD_ID", "build-1");
  const { verifiedUserId } = await import("@/lib/activeSession");
  verifiedUserId.set("alice");
  return import("@/maps/resultStore");
}

// Lets the store write what it was given, once the page is quiet.
const settle = () => vi.advanceTimersByTimeAsync(5000);

describe("kept map results", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    local.clear();
    local.set(STORED_USER_KEY, "alice");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("reads back what was kept, and nothing for other keys", async () => {
    const { keeper, keepResult, readResults, resultKey } = await loadStore();
    const key = resultKey("rev", "q1");
    expect(key).toBe(resultKey("rev", "q1"));
    expect(key).not.toBe(resultKey("rev", "q2"));
    keepResult(keeper(), key, { type: "FeatureCollection", features: [] });
    await settle();
    const reading = readResults(keeper(), [key, resultKey("rev", "q2")]);
    await settle();
    expect(await reading).toEqual(new Map([[key, { type: "FeatureCollection", features: [] }]]));
  });

  it("keeps nothing without an account or a build", async () => {
    const { keeper } = await loadStore();
    expect(keeper()).toEqual({ owner: "alice", generation: 0 });
    local.delete(STORED_USER_KEY);
    expect(keeper()).toBeUndefined();
    local.set(STORED_USER_KEY, "alice");
    vi.stubEnv("PUBLIC_BUILD_ID", "");
    expect(keeper()).toBeUndefined();
  });

  it("doesn't adopt another tab's login while this board stays open", async () => {
    const { keeper } = await loadStore();
    const { offlineUserId, verifiedUserId } = await import("@/lib/activeSession");
    local.set(STORED_USER_KEY, "bob");
    expect(keeper()).toBeUndefined();
    verifiedUserId.set(null);
    expect(keeper()).toBeUndefined();
    offlineUserId.set("alice");
    expect(keeper()).toBeUndefined();
    local.set(STORED_USER_KEY, "alice");
    expect(keeper()?.owner).toBe("alice");
  });

  it("belongs to the account it was worked out for", async () => {
    const { keeper, keepResult, readResults } = await loadStore();
    const alice = keeper();
    keepResult(alice, "a", 1);
    await settle();
    local.set(STORED_USER_KEY, "bob");
    // Alice's work, finishing after Bob logged in, isn't kept for either.
    keepResult(alice, "late", 2);
    (await import("@/lib/activeSession")).verifiedUserId.set("bob");
    const bob = keeper();
    const reading = readResults(bob, ["a", "late"]);
    await settle();
    expect((await reading).size).toBe(0);
    // Bob's first write drops Alice's results.
    keepResult(bob, "b", 3);
    await settle();
    expect([...idb.stores.get("values")!.keys()]).toEqual(["b"]);
  });

  it("is cleared, also of work started before", async () => {
    const { clearStoredResults, keeper, keepResult, readResults } = await loadStore();
    const before = keeper();
    keepResult(before, "a", 1);
    await settle();
    const clearing = clearStoredResults();
    await settle();
    await clearing;
    keepResult(before, "b", 2);
    await settle();
    expect(idb.stores.get("values")!.size).toBe(0);
    const reading = readResults(keeper(), ["a"]);
    await settle();
    expect((await reading).size).toBe(0);
  });

  it("keeps the most recently used results within its bounds", async () => {
    const { keeper, keepResult, readResults, MAX_STORED_BYTES } = await loadStore();
    const owner = keeper();
    // Each about 22% of the budget: four fit.
    const big = () => Array.from({ length: MAX_STORED_BYTES / 4.5 / 9 }, () => 0);
    for (const key of ["a", "b", "c", "d"]) {
      keepResult(owner, key, big());
      await settle();
    }
    // Reading "a" makes it the most recent; then "e" pushes out "b".
    const reading = readResults(owner, ["a"]);
    await settle();
    expect((await reading).has("a")).toBe(true);
    keepResult(owner, "e", big());
    await settle();
    expect([...idb.stores.get("values")!.keys()].sort()).toEqual(["a", "c", "d", "e"]);
    // One result larger than a quarter of the budget isn't kept at all.
    keepResult(
      owner,
      "huge",
      Array.from({ length: MAX_STORED_BYTES / 3 / 9 }, () => 0),
    );
    await settle();
    expect(idb.stores.get("values")!.has("huge")).toBe(false);
  });

  it("gives up on a slow or refused store", async () => {
    const { keeper, keepResult, readResults } = await loadStore();
    keepResult(keeper(), "a", 1);
    await settle();
    idb.stall = true;
    const stalled = readResults(keeper(), ["a"]);
    await settle();
    expect((await stalled).size).toBe(0);

    const refused = await loadStore();
    idb.refuseOpen = true;
    const reading = refused.readResults(refused.keeper(), ["a"]);
    await settle();
    expect((await reading).size).toBe(0);
  });

  it("doesn't hold up a logout on a stalled store", async () => {
    const { clearStoredResults } = await loadStore();
    idb.stall = true;
    let cleared = false;
    void clearStoredResults().then(() => (cleared = true));
    await settle();
    expect(cleared).toBe(true);
  });

  it("opens the store again once the browser closed it", async () => {
    const { clearStoredResults, keeper, keepResult, readResults } = await loadStore();
    keepResult(keeper(), "a", 1);
    await settle();
    idb.closeConnections();
    const reading = readResults(keeper(), ["a"]);
    await settle();
    expect((await reading).get("a")).toBe(1);
    idb.closeConnections();
    const clearing = clearStoredResults();
    await settle();
    await clearing;
    expect(idb.stores.get("values")!.size).toBe(0);
  });
});

describe("a reload", () => {
  let setActiveGameDefinition: typeof import("@/game-definition/store").setActiveGameDefinition;
  let compiledGameAtom: typeof import("@/game-definition/store").compiledGameAtom;
  let polyGeoJSON: typeof import("@/lib/context").polyGeoJSON;
  let computePerQuestionRegions: typeof import("@/maps").computePerQuestionRegions;
  let determinePlanningPolygons: typeof import("@/maps").determinePlanningPolygons;
  let eliminationMask: typeof import("@/maps").eliminationMask;
  let survivingZoneIndexes: typeof import("@/maps/geo-utils/hidingZones").survivingZoneIndexes;
  let calculateFilterZoneIndexes: typeof import("@/maps/geo-utils/zoneFilter").calculateFilterZoneIndexes;

  beforeEach(async () => {
    vi.useFakeTimers();
    buffers = 0;
    crashes = 0;
    local.clear();
    local.set(STORED_USER_KEY, "alice");
    await loadStore();
    ({ compiledGameAtom, setActiveGameDefinition } = await import("@/game-definition/store"));
    ({ polyGeoJSON } = await import("@/lib/context"));
    ({ computePerQuestionRegions, determinePlanningPolygons, eliminationMask } = await import(
      "@/maps"
    ));
    ({ survivingZoneIndexes } = await import("@/maps/geo-utils/hidingZones"));
    ({ calculateFilterZoneIndexes } = await import("@/maps/geo-utils/zoneFilter"));
  });

  afterEach(() => {
    setActiveGameDefinition(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  // A fresh load of the game: new objects, so nothing is cached in memory.
  function load() {
    setActiveGameDefinition(fixture("stockholm-2026"));
    const compiled = compiledGameAtom.get()!;
    polyGeoJSON.set(compiled.playArea);
    return compiled;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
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

  it("draws the map from the results kept by the load before", async () => {
    const firstPromise = draw();
    await settle();
    const first = await firstPromise;
    expect(buffers).toBe(3);
    expect(first.outlines[1]).toBeTruthy();
    // Regions, mask, zones and the outline, written once the page is quiet.
    expect(idb.stores.get("values")?.size).toBe(5);

    buffers = 0;
    const secondPromise = draw();
    await settle();
    const second = await secondPromise;
    expect(buffers).toBe(0);
    expect(second).toEqual(first);
  });

  it("doesn't keep an outline that failed", async () => {
    load();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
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
    const failed = determinePlanningPolygons([drawn], true);
    await settle();
    expect((await failed)[0]).toBe(false);
    load();
    const retried = determinePlanningPolygons([drawn], true);
    await settle();
    expect((await retried)[0]).toBeTruthy();
  });
});
