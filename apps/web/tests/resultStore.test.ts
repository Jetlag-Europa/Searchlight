import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORED_USER_KEY } from "@/lib/activeSession";
import { startCalculation } from "@/lib/calculating";
import {
  _resetResultStoreForTests,
  chainKeys,
  clearStoredResults,
  keptOr,
  MAX_STORED_RESULTS,
  READ_TIMEOUT_MS,
  readResults,
  resultOwner,
  resultScope,
  storeResult,
  survivorsKey,
} from "@/maps/resultStore";

import { FakeIndexedDB } from "./fakeIndexedDB";

const local = new Map<string, string>();
let idb: FakeIndexedDB;

beforeEach(() => {
  vi.useFakeTimers();
  idb = new FakeIndexedDB();
  local.clear();
  local.set(STORED_USER_KEY, "user-1");
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("__BUILD_ID__", "build-1");
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => void local.set(k, v),
    removeItem: (k: string) => void local.delete(k),
  });
  _resetResultStoreForTests();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// Lets the store open, write (once the map is quiet) and read.
const settle = () => vi.advanceTimersByTimeAsync(2000);
async function read(keys: string[], ahead: string[] = []) {
  const result = readResults(keys, ahead);
  await vi.advanceTimersByTimeAsync(10);
  return await result;
}
const reads = () =>
  idb.transactions.filter((tx) => tx.mode === "readonly" && tx.stores[0] === "values");

const region = (n: number) => ({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: {},
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [n, 0],
            [n + 1, 0],
            [n + 1, 1],
            [n, 0],
          ],
        ],
      },
    },
  ],
});

describe("resultScope", () => {
  const playArea = region(0);
  const compiled = { playArea };

  it("names the build, the revision and the game's own boundary", () => {
    const scope = resultScope("rev-1", compiled, playArea, playArea);
    expect(scope).toBe(JSON.stringify(["build-1", "rev-1", "game"]));
    vi.stubGlobal("__BUILD_ID__", "build-2");
    expect(resultScope("rev-1", compiled, playArea, playArea)).not.toBe(scope);
    vi.stubGlobal("__BUILD_ID__", "build-1");
    expect(resultScope("rev-2", compiled, playArea, playArea)).not.toBe(scope);
  });

  it("keeps nothing without a build, a revision or a game", () => {
    expect(resultScope(undefined, compiled, playArea, playArea)).toBeUndefined();
    expect(resultScope("rev-1", null, playArea, playArea)).toBeUndefined();
    vi.stubGlobal("__BUILD_ID__", undefined);
    expect(resultScope("rev-1", compiled, playArea, playArea)).toBeUndefined();
  });

  it("names another boundary by its content", () => {
    const drawn = region(5);
    const scope = resultScope("rev-1", compiled, drawn, drawn);
    expect(scope).not.toBe(resultScope("rev-1", compiled, playArea, playArea));
    // The same boundary drawn again, as another object.
    expect(resultScope("rev-1", compiled, structuredClone(drawn), structuredClone(drawn))).toBe(
      scope,
    );
    expect(resultScope("rev-1", compiled, region(6), region(6))).not.toBe(scope);
    // A boundary the evaluators read apart from the base one counts too.
    expect(resultScope("rev-1", compiled, playArea, drawn)).not.toBe(
      resultScope("rev-1", compiled, playArea, playArea),
    );
  });
});

describe("keys worked out from regions", () => {
  it("names every chain link by all the regions up to it", () => {
    const [first, second, third] = chainKeys(["a", "b", "c"]);
    expect(first).toBeUndefined();
    expect(second).toBeDefined();
    expect(third).toBeDefined();
    expect(chainKeys(["a", "b", "d"])[1]).toBe(second);
    expect(chainKeys(["a", "b", "d"])[2]).not.toBe(third);
    expect(chainKeys(["b", "a", "c"])[2]).not.toBe(third);
    // A region without a key ends the chain's keys.
    expect(chainKeys(["a", undefined, "c"])).toEqual([undefined, undefined, undefined]);
  });

  it("names the zones left by the revision, the regions and their zone sizes", () => {
    const key = survivorsKey("rev-1", [
      { key: "a", zoneScale: 1 },
      { key: "b", zoneScale: 1 },
    ]);
    expect(key).toBeDefined();
    expect(
      survivorsKey("rev-1", [
        { key: "a", zoneScale: 1 },
        { key: "b", zoneScale: 2 },
      ]),
    ).not.toBe(key);
    expect(
      survivorsKey("rev-2", [
        { key: "a", zoneScale: 1 },
        { key: "b", zoneScale: 1 },
      ]),
    ).not.toBe(key);
    expect(survivorsKey("rev-1", [{ key: undefined, zoneScale: 1 }])).toBeUndefined();
  });
});

describe("readResults and storeResult", () => {
  it("reads back an equal copy of what was kept", async () => {
    const value = region(1);
    storeResult("k1", value);
    await settle();
    const found = await read(["k1", "k2"]);
    expect(found.get("k1")).toEqual(value);
    expect(found.get("k1")).not.toBe(value);
    expect(found.has("k2")).toBe(false);
  });

  it("writes only once the map and its zones are done", async () => {
    const finish = startCalculation("zones");
    storeResult("k1", region(1));
    await vi.advanceTimersByTimeAsync(5000);
    expect(idb.records("searchlight-map-results", "values").size).toBe(0);
    finish();
    await settle();
    expect(idb.records("searchlight-map-results", "values").size).toBe(1);
  });

  it("reads nothing it knows isn't kept, without a transaction", async () => {
    storeResult("k1", region(1));
    await settle();
    const before = reads().length;
    expect((await read(["other"])).size).toBe(0);
    expect(reads().length).toBe(before);
  });

  it("reads results ahead in the same transaction", async () => {
    storeResult("region", region(1));
    storeResult("mask", region(2));
    await settle();
    const before = reads().length;
    const found = await read(["region"], ["mask", "missing"]);
    expect(found.get("region")).toEqual(region(1));
    expect(found.has("mask")).toBe(false);
    expect((await read(["mask"])).get("mask")).toEqual(region(2));
    expect(reads().length).toBe(before + 1);
  });

  it("works things out once and then reads them", async () => {
    const work = vi.fn(async () => [1, 2, 3]);
    const first = keptOr("zones", work);
    await vi.advanceTimersByTimeAsync(10);
    expect(await first).toEqual([1, 2, 3]);
    await settle();
    _resetResultStoreForTests();
    const again = keptOr("zones", work);
    await vi.advanceTimersByTimeAsync(10);
    expect(await again).toEqual([1, 2, 3]);
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("keeps results only for the account stored here", async () => {
    storeResult("k1", region(1));
    await settle();
    local.set(STORED_USER_KEY, "user-2");
    expect((await read(["k1"])).size).toBe(0);
    local.delete(STORED_USER_KEY);
    expect((await read(["k1"])).size).toBe(0);
    storeResult("k2", region(2));
    await settle();
    expect(idb.records("searchlight-map-results", "values").size).toBe(1);
  });

  it("drops another account's results when it keeps its own", async () => {
    storeResult("k1", region(1));
    await settle();
    local.set(STORED_USER_KEY, "user-2");
    storeResult("k2", region(2));
    await settle();
    const values = idb.records("searchlight-map-results", "values");
    expect([...values.values()].map((record) => record.owner)).toEqual(["user-2"]);
  });

  it("doesn't write what was worked out for an account that logged out", async () => {
    storeResult("k1", region(1));
    local.set(STORED_USER_KEY, "user-2");
    await settle();
    expect(idb.records("searchlight-map-results", "values").size).toBe(0);
  });

  it("doesn't keep what was started for another account, or before a clear", async () => {
    const before = resultOwner();
    local.set(STORED_USER_KEY, "user-2");
    storeResult("k1", region(1), before);
    local.set(STORED_USER_KEY, "user-1");
    const cleared = clearStoredResults();
    await settle();
    await cleared;
    storeResult("k2", region(2), before);
    await settle();
    expect(idb.records("searchlight-map-results", "values").size).toBe(0);
  });

  it("doesn't wait for the store before anything was kept here", async () => {
    // Opens only once asked to keep something.
    expect((await readResults(["k1"])).size).toBe(0);
    expect(idb.databases.size).toBe(0);
  });

  it("forgets everything on logout, including writes still queued", async () => {
    storeResult("k1", region(1));
    await settle();
    storeResult("k2", region(2));
    const cleared = clearStoredResults();
    await settle();
    await cleared;
    expect(idb.records("searchlight-map-results", "values").size).toBe(0);
    expect(idb.records("searchlight-map-results", "meta").size).toBe(0);
    expect((await read(["k1", "k2"])).size).toBe(0);
  });

  it("drops the least recently used beyond its bounds", async () => {
    storeResult("old", region(0));
    await settle();
    storeResult("read-again", region(1));
    await settle();
    // Reading one makes it recent again.
    await read(["read-again"]);
    await settle();
    for (let i = 0; i < MAX_STORED_RESULTS - 1; i++) storeResult(`new-${i}`, [i]);
    await settle();
    const values = idb.records("searchlight-map-results", "values");
    expect(values.size).toBe(MAX_STORED_RESULTS);
    const kept = new Set([...values.values()].map((record) => record.full));
    expect(kept.has("old")).toBe(false);
    expect(kept.has("read-again")).toBe(true);
  }, 20_000);

  it("keeps working when writes fail, as when out of quota", async () => {
    idb.failWrites = true;
    storeResult("k1", region(1));
    await settle();
    expect((await read(["k1"])).size).toBe(0);
    idb.failWrites = false;
    storeResult("k2", region(2));
    await settle();
    expect((await read(["k2"])).get("k2")).toEqual(region(2));
  });

  it("skips what can't be copied", async () => {
    storeResult("bad", { f: () => 1 });
    storeResult("good", region(1));
    await settle();
    expect((await read(["bad", "good"])).get("good")).toEqual(region(1));
  });

  it("gives up on a stalled read", async () => {
    storeResult("k1", region(1));
    await settle();
    idb.stallReads = true;
    const found = readResults(["k1"]);
    await vi.advanceTimersByTimeAsync(READ_TIMEOUT_MS + 10);
    expect((await found).size).toBe(0);
  });

  it("works without IndexedDB, or when it refuses to open", async () => {
    idb.refuseOpen = true;
    storeResult("k1", region(1));
    await settle();
    expect((await read(["k1"])).size).toBe(0);
    vi.stubGlobal("indexedDB", undefined);
    _resetResultStoreForTests();
    storeResult("k1", region(1));
    await settle();
    expect((await read(["k1"])).size).toBe(0);
    await expect(clearStoredResults()).resolves.toBeUndefined();
  });

  it("keeps nothing without a build ID", async () => {
    vi.stubGlobal("__BUILD_ID__", undefined);
    storeResult("k1", region(1));
    await settle();
    expect(idb.databases.size).toBe(0);
  });
});
