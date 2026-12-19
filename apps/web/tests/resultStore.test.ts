import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STORED_USER_KEY } from "@/lib/activeSession";

import { FakeIndexedDB } from "./fakeIndexedDB";

const local = new Map<string, string>();
let idb: FakeIndexedDB;

async function loadStore() {
  vi.resetModules();
  idb = new FakeIndexedDB();
  vi.stubGlobal("indexedDB", idb);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => local.get(key) ?? null,
    setItem: (key: string, value: string) => local.set(key, value),
    removeItem: (key: string) => local.delete(key),
  });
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
