// Loading a session's game: switches racing each other and the session, the
// board kept across loads, the revisions kept for offline play, and storage
// that throws.
import type { GameDefinition, GameSessionSummary } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { FeatureCollection } from "geojson";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  clearStoredRevisions,
  MAX_STORED_REVISIONS,
  readStoredRevision,
  storeRevision,
} from "@/game-definition/revisionCache";
import {
  cacheRevisionDefinition,
  clearDefinitionCache,
  compiledGameAtom,
  getCachedRevisionDefinition,
  KEEP_REVISION_AFTER_MS,
  loadGameDefinition,
  setActiveGameDefinition,
} from "@/game-definition/store";
import { activeSessionId, clearActiveSession, setActiveSession } from "@/lib/activeSession";
import {
  disabledStations,
  displayHidingZones,
  displayHidingZonesStyle,
  gameDefinitionReady,
  mapGeoJSON,
  permanentOverlay,
  polyGeoJSON,
  questions,
  setDisabledStations,
  trainStations,
} from "@/lib/context";
import {
  applyGameDefinition,
  currentGameId,
  fetchGameCatalog,
  leaveGame,
  resetGameState,
  switchToGame,
} from "@/lib/games";
import { isQuestionSaveSuppressed } from "@/lib/questionSaveSuppress";
import { hidingZoneCircles } from "@/maps/geo-utils";
import type { Questions } from "@/maps/schema";

import { deferred, memoryStorage, tick } from "./helpers/browserFakes";

const game = {
  id: "loading-game",
  gameKey: "loading-game-key",
  label: "Loading game",
  serverId: "server",
  serverName: "Server",
  size: "medium",
};

// Compiles: a play area and one hiding zone.
const definition = (radius: number, name = `Game ${radius}`): GameDefinition => ({
  id: game.id,
  name,
  serverId: game.serverId,
  map: { center: [0, 0], playArea: { type: "FeatureCollection", features: [] } },
  hidingZones: {
    radius,
    features: {
      type: "FeatureCollection",
      features: [
        {
          type: "Feature",
          geometry: { type: "Point", coordinates: [0, 0] },
          properties: { name: "Station" },
        },
      ],
    },
  },
});
const response = (radius: number) => new Response(JSON.stringify(definition(radius)));

// A session playing `game`, pinned to a revision; every switch loads it.
const pinnedSession = {
  id: "session-one",
  name: "Session one",
  gameId: game.id,
  serverId: game.serverId,
  gameRevisionId: "revision-one",
} as GameSessionSummary;
const pinned = { revisionId: "revision-one", sessionId: "session-one" };
const revisionTwo = { ...pinned, revisionId: "revision-two" };

const appliedRadius = () => compiledGameAtom.get()?.hidingZones.baseRadius.value;
const state = () => ({
  radius: appliedRadius(),
  ready: gameDefinitionReady.get(),
  gameId: currentGameId.get(),
});
// fetch answers with each of `answers` in turn.
const fetchOnce = (...answers: Promise<Response>[]) => {
  const spy = vi.spyOn(globalThis, "fetch");
  for (const answer of answers) spy.mockReturnValueOnce(answer);
  return spy;
};

let local: Map<string, string>;
beforeEach(() => {
  local = new Map();
  vi.stubGlobal("localStorage", memoryStorage(local));
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.spyOn(console, "warn").mockImplementation(() => {});
  clearDefinitionCache();
  clearActiveSession();
  setActiveGameDefinition(null);
  currentGameId.set("");
});
afterEach(() => {
  setDisabledStations([]);
  leaveGame();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("switching games", () => {
  const sessionThree = () => activeSessionId.set("session-three");
  test.each([
    ["the game is left", () => setActiveSession(pinnedSession), revisionTwo, leaveGame, false],
    [
      "its session is cleared",
      () => activeSessionId.set("session-one"),
      revisionTwo,
      clearActiveSession,
      false,
    ],
    [
      "another session is active",
      () => activeSessionId.set("session-zero"),
      pinned,
      sessionThree,
      false,
    ],
    // A session load starts the game before it activates the session.
    [
      "its own session is activated",
      () => activeSessionId.set("session-zero"),
      pinned,
      () => setActiveSession(pinnedSession),
      true,
    ],
  ] as const)(
    "a switch still loading when %s: applied %s",
    async (_, before, to, meanwhile, applied) => {
      before();
      const request = deferred<Response>();
      fetchOnce(request.promise);
      const loaded = switchToGame(game, to);
      meanwhile();
      request.resolve(response(500));
      expect(await loaded).toBe(applied);
      expect(state()).toMatchObject({ radius: applied ? 500 : undefined, ready: applied });
      if (meanwhile === leaveGame) expect(currentGameId.get()).toBe("");
    },
  );

  test("reads a server's game catalog", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).includes("/games?")
        ? Response.json({ games: [{ ...game, id: "other-game", serverId: "other" }] })
        : Response.json({ servers: [] }),
    );
    expect((await fetchGameCatalog("other")).map((entry) => entry.id)).toEqual(["other-game"]);
  });

  test("gives concurrent callers one successful selection", async () => {
    const request = deferred<Response>();
    const fetchSpy = fetchOnce(request.promise);
    const both = Promise.all([switchToGame(game, pinned), switchToGame(game, pinned)]);
    request.resolve(response(400));
    expect(await both).toEqual([true, true]);
    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(String(fetchSpy.mock.calls[0][0])).toContain(
      "/revisions/revision-one?sessionId=session-one",
    );
    expect(state()).toMatchObject({ radius: 400, ready: true });
  });

  test("reuses a switch in flight selected again, which a switch in between doesn't overwrite", async () => {
    const [first, other] = [deferred<Response>(), deferred<Response>()];
    const fetchSpy = fetchOnce(first.promise, other.promise);
    const firstLoad = switchToGame(game, pinned);
    const otherGame = { ...game, id: "other-game", gameKey: "other-key" };
    const otherLoad = switchToGame(otherGame, pinned);
    const latest = switchToGame(game, pinned);
    first.resolve(response(600));
    expect(await Promise.all([firstLoad, latest])).toEqual([false, true]);
    other.resolve(response(900));
    expect(await otherLoad).toBe(false);
    expect(state()).toEqual({ radius: 600, ready: true, gameId: game.id });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test.each([
    ["sessions", { ...pinned, sessionId: "session-two" }],
    ["revisions", revisionTwo],
  ])("keeps concurrent loads for other %s apart, kept ones too", async (_, other) => {
    const [first, second] = [deferred<Response>(), deferred<Response>()];
    const fetchSpy = fetchOnce(first.promise, second.promise);
    const firstLoad = switchToGame(game, pinned);
    const secondLoad = switchToGame(game, other);
    second.resolve(response(700));
    expect(await secondLoad).toBe(true);
    first.resolve(response(300));
    expect(await firstLoad).toBe(false);
    expect(appliedRadius()).toBe(700);
    expect(await switchToGame(game, pinned)).toBe(true);
    expect(appliedRadius()).toBe(300);
    expect(await switchToGame(game, other)).toBe(true);
    expect(appliedRadius()).toBe(700);
    expect(fetchSpy.mock.calls.map(([url]) => String(url).split("/games/")[1])).toEqual([
      `${game.id}/revisions/revision-one?sessionId=session-one`,
      `${game.id}/revisions/${other.revisionId}?sessionId=${other.sessionId}`,
    ]);
  });

  test("clears stale game state after failure and evicts the failed request for retry", async () => {
    applyGameDefinition(definition(100));
    const failed = deferred<Response>();
    const fetchSpy = fetchOnce(failed.promise, Promise.resolve(response(900)));
    const failing = switchToGame(game, pinned);
    failed.reject(new Error("Connection lost"));
    expect(await failing).toBe(false);
    expect([compiledGameAtom.get(), trainStations.get(), mapGeoJSON.get()]).toEqual([
      null,
      [],
      null,
    ]);
    expect(gameDefinitionReady.get()).toBe(false);
    expect(await switchToGame(game, pinned)).toBe(true);
    expect(state()).toMatchObject({ radius: 900, ready: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test("hides unsupported questions without publishing them as a local edit", () => {
    const custom = { id: "matching", data: { type: "custom-points", lat: 1, lng: 2 } };
    questions.set([{ id: "radius", data: { lat: 1, lng: 2 } }, custom] as unknown as Questions);
    // A session load applies the definition while the outgoing session is
    // still active; the filtered list must not be saved into it.
    applyGameDefinition(definition(100));
    expect(questions.get()).toEqual([custom]);
    expect(isQuestionSaveSuppressed(questions.get())).toBe(true);
    // The player's next edit publishes a new list, which still saves.
    expect(isQuestionSaveSuppressed([...questions.get()])).toBe(false);
    questions.set([]);
  });

  test("uses the game-wide radius even when a zone with ID 0 has its own", () => {
    const zoned = definition(400);
    zoned.hidingZones.unit = "kilometers";
    Object.assign(zoned.hidingZones.features.features[0], {
      id: 0,
      properties: { name: "Station", radius: 2 },
    });
    applyGameDefinition(zoned);
    expect(compiledGameAtom.get()?.hidingZones.baseRadius).toEqual({
      value: 400,
      unit: "kilometers",
    });
    const [zone] = hidingZoneCircles(compiledGameAtom.get()!);
    expect(zone.properties.properties).toEqual({ id: "0", name: "Station" });
    // A 2 km circle, not the game-wide 400 km.
    const [west, , east] = turf.bbox(zone);
    expect(turf.distance([west, 0], [east, 0])).toBeCloseTo(4, 1);
  });

  test("bounds session-scoped full definitions while retaining recently visited revisions", () => {
    const cache = (i: number) =>
      cacheRevisionDefinition(game.id, `revision-${i}`, definition(i), `session-${i}`);
    const cached = (i: number) =>
      getCachedRevisionDefinition(game.id, `revision-${i}`, `session-${i}`) !== undefined;
    for (let i = 0; i < 5; i++) cache(i);
    expect([0, 1, 2].map(cached)).toEqual([false, true, true]);
    cache(5);
    expect([3, 1].map(cached)).toEqual([false, true]);
  });

  test("leaving clears the game's board, so a failed session switch leaves no other game", () => {
    applyGameDefinition(definition(500));
    currentGameId.set(game.id);
    trainStations.set(hidingZoneCircles(compiledGameAtom.get()!));
    expect(trainStations.get()).not.toEqual([]);
    expect(polyGeoJSON.get()).not.toBeNull();
    resetGameState();
    expect([compiledGameAtom.get(), polyGeoJSON.get(), mapGeoJSON.get()]).toEqual([
      null,
      null,
      null,
    ]);
    expect(trainStations.get()).toEqual([]);
    expect(state()).toMatchObject({ ready: false, gameId: "" });
  });
});

describe("keeping the board", () => {
  const overlay: FeatureCollection = { type: "FeatureCollection", features: [] };
  beforeEach(() => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => response(500));
    setActiveSession(pinnedSession);
  });

  test("keeps the disabled zones when the session's game loads again", async () => {
    expect(await switchToGame(game, pinned)).toBe(true);
    expect(appliedRadius()).toBe(500);
    setDisabledStations(["a", "b"]);
    // Reloading the session loads its game again.
    expect(await switchToGame(game, pinned)).toBe(true);
    expect(disabledStations.get()).toEqual(["a", "b"]);
  });

  test("keeps the overlay and zone display for the same game only, and not once it's left", async () => {
    const board = () => [
      permanentOverlay.get(),
      displayHidingZones.get(),
      displayHidingZonesStyle.get(),
    ];
    const draw = () => {
      permanentOverlay.set(overlay);
      displayHidingZones.set(false);
      displayHidingZonesStyle.set("stations");
    };
    await switchToGame(game, pinned);
    draw();
    leaveGame();
    expect(permanentOverlay.get()).toBeNull();
    await switchToGame(game, pinned);
    expect(displayHidingZones.get()).toBe(true);
    draw();
    // A revision upgrade keeps the game.
    expect(await switchToGame(game, revisionTwo)).toBe(true);
    expect(board()).toEqual([overlay, false, "stations"]);
    await switchToGame({ id: "other-game" }, pinned);
    expect(board()).toEqual([null, true, "zones"]);
  });

  // A new tab takes the last tab's game.
  test.each([false, true])(
    "keeps the zone display when another tab loads another game (a new tab: %s)",
    async (newTab) => {
      if (newTab) local.set("boardGameId", game.id);
      await switchToGame(game, pinned);
      displayHidingZonesStyle.set("stations");
      local.set("boardGameId", "other-game");
      await switchToGame(game, pinned);
      expect(displayHidingZonesStyle.get()).toBe("stations");
    },
  );
});

// Node has no Cache API: this keeps responses in memory.
const urlOf = (r: RequestInfo | URL) =>
  typeof r === "string" ? r : r instanceof URL ? r.href : r.url;
class FakeCache {
  readonly entries = new Map<string, Response>();
  async put(r: RequestInfo | URL, response: Response) {
    this.entries.set(urlOf(r), response);
  }
  async match(r: RequestInfo | URL) {
    return this.entries.get(urlOf(r))?.clone();
  }
  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
  async delete(r: RequestInfo | URL) {
    return this.entries.delete(urlOf(r));
  }
}
class FakeCacheStorage {
  readonly caches = new Map<string, FakeCache>();
  async open(name: string) {
    if (!this.caches.has(name)) this.caches.set(name, new FakeCache());
    return this.caches.get(name)!;
  }
  async keys() {
    return [...this.caches.keys()];
  }
  async delete(name: string) {
    return this.caches.delete(name);
  }
}

describe("kept game revisions", () => {
  let storage: FakeCacheStorage;
  const entries = () => [...storage.caches.values()].flatMap((c) => [...c.entries.keys()]);
  const json = (name: string) => JSON.stringify(definition(1, name));
  const store = (revision: string) => storeRevision("game", revision, json(revision));
  const kept = async (revision: string) => (await readStoredRevision("game", revision))?.name;
  const fill = async () => {
    for (let i = 1; i <= MAX_STORED_REVISIONS; i++) await store(`r${i}`);
  };
  const revisions = () => storage.open("searchlight-game-revisions-v1");

  beforeEach(() => {
    local.set("taibled-authed-user", "u1");
    vi.stubGlobal("caches", (storage = new FakeCacheStorage()));
  });

  // Storing `revision`, the call to the cache's `method` waits until
  // `meanwhile` has run: keys() lists after the wait, put() stores before it.
  async function meanwhileIn(method: "keys" | "put", revision: string, meanwhile: () => unknown) {
    const cache = await revisions();
    const real = (cache[method] as (...args: unknown[]) => Promise<unknown>).bind(cache);
    const [reached, goOn] = [deferred(), deferred()];
    vi.spyOn(
      cache as unknown as Record<string, () => Promise<unknown>>,
      method,
    ).mockImplementationOnce(async (...args: unknown[]) => {
      const stored = method === "put" ? await real(...args) : undefined;
      reached.resolve();
      await goOn.promise;
      return method === "put" ? stored : real(...args);
    });
    const acting = store(revision);
    await reached.promise;
    await meanwhile();
    goOn.resolve();
    await acting;
  }

  test("keep only the most recently used ones", async () => {
    await fill();
    // The oldest is read again, as a session still playing it would.
    expect(await kept("r1")).toBe("r1");
    await store("new");
    expect(await Promise.all(["r1", "r2", "new"].map(kept))).toEqual(["r1", undefined, "new"]);
    expect(entries()).toHaveLength(MAX_STORED_REVISIONS);
  });

  test("drop an unreadable copy", async () => {
    await store("r1");
    const [cache] = storage.caches.values();
    cache.entries.set([...cache.entries.keys()][0], new Response("{not json"));
    expect(await kept("r1")).toBeUndefined();
    expect(entries()).toHaveLength(0);
  });

  test("aren't kept once nobody is logged in here", async () => {
    local.delete("taibled-authed-user");
    await store("r1");
    expect(entries()).toHaveLength(0);
  });

  const denied = () => Promise.reject(new DOMException("denied"));
  test.each([
    ["without the Cache API", undefined],
    ["when it refuses", { open: denied, keys: denied }],
  ])("are skipped %s", async (_, caches) => {
    vi.stubGlobal("caches", caches);
    await store("r1");
    expect(await kept("r1")).toBeUndefined();
    await clearStoredRevisions();
  });

  test("survive another store finishing while one cleans up", async () => {
    await meanwhileIn("keys", "r1", () => store("r2"));
    expect(await Promise.all(["r1", "r2"].map(kept))).toEqual(["r1", "r2"]);
  });

  // r2's copy is in the cache, but its tab hasn't gone on yet when r1's
  // store (in another tab) cleans up.
  test("survive another tab's store, whose index it may see late", async () => {
    await meanwhileIn("put", "r2", () => store("r1"));
    expect(await Promise.all(["r1", "r2"].map(kept))).toEqual(["r1", "r2"]);
  });

  test("keep no more than that when the index can't be written", async () => {
    await fill();
    vi.spyOn(localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    await store("new");
    expect(entries()).toHaveLength(MAX_STORED_REVISIONS);
    expect(await kept("new")).toBe("new");
  });

  test("keep the one a session reads while a store makes room", async () => {
    await fill();
    // Storing r5 pushes r1 out, but r1 is read (made recent) meanwhile.
    await meanwhileIn("keys", "r5", () => kept("r1"));
    expect(await Promise.all(["r1", "r5"].map(kept))).toEqual(["r1", "r5"]);
    expect(entries()).toHaveLength(MAX_STORED_REVISIONS);
  });

  test("survive a full disk as a no-op", async () => {
    vi.spyOn(await revisions(), "put").mockRejectedValue(
      new DOMException("full", "QuotaExceededError"),
    );
    await expect(store("r1")).resolves.toBeUndefined();
  });

  describe("loading a session's revision", () => {
    const load = () => loadGameDefinition("game", "r1", "s1");
    const served = (body: string) =>
      vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(body));

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    test("keeps what the server sent and reads it back without it", async () => {
      const fetchSpy = served(json("served"));
      expect(await load()).toEqual(definition(1, "served"));
      // Stored in the background after the idle delay.
      await vi.advanceTimersByTimeAsync(KEEP_REVISION_AFTER_MS + 50);
      expect(await kept("r1")).toBe("served");
      // A reload, with the server out of reach.
      clearDefinitionCache();
      fetchSpy.mockRejectedValue(new TypeError("Failed to fetch"));
      expect(await load()).toEqual(definition(1, "served"));
      expect(fetchSpy).toHaveBeenCalledOnce();
    });

    test("loads a kept copy that makes no game again, and keeps the new one", async () => {
      // A zone that isn't a feature: compiling it throws.
      const broken = {
        ...definition(1),
        hidingZones: { features: { type: "FeatureCollection", features: [null] } },
      };
      await storeRevision("game", "r1", JSON.stringify(broken));
      const fetchSpy = served(json("fixed"));
      expect(await load()).toEqual(definition(1, "fixed"));
      expect(fetchSpy).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(KEEP_REVISION_AFTER_MS + 50);
      expect(await kept("r1")).toBe("fixed");
    });

    test("doesn't keep a download that finishes after another account logged in", async () => {
      const request = deferred<Response>();
      const fetchSpy = fetchOnce(request.promise);
      const loading = load();
      await tick();
      expect(fetchSpy).toHaveBeenCalled();
      // u1 logs out (in another tab, say), and u2 logs in.
      local.delete("taibled-authed-user");
      await clearStoredRevisions();
      local.set("taibled-authed-user", "u2");
      request.resolve(new Response(json("u1's game")));
      await loading;
      await vi.advanceTimersByTimeAsync(KEEP_REVISION_AFTER_MS + 50);
      expect(entries()).toHaveLength(0);
    });

    test("never keeps an error", async () => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValue(new Response("Bad gateway", { status: 502 }));
      await expect(load()).rejects.toThrow("502");
      expect(await kept("r1")).toBeUndefined();
      clearDefinitionCache();
      fetchSpy.mockRejectedValue(new TypeError("Failed to fetch"));
      await expect(load()).rejects.toThrow();
    });
  });
});

describe("storage that throws", () => {
  beforeEach(() => vi.resetModules());
  afterEach(() => vi.stubGlobal("sessionStorage", memoryStorage()));

  // Privacy modes and blocked site data make the storage getter itself
  // throw, which a `typeof sessionStorage` check does not catch.
  test("loads the game module when sessionStorage access throws", async () => {
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      get() {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    });
    expect((await import("@/lib/games")).currentGameId.get()).toBe("");
  });

  test("switches games when sessionStorage writes throw", async () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      },
      removeItem: () => {},
    });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
    const fresh = await import("@/lib/games");
    const loaded = fresh.switchToGame(game, pinned);
    expect(fresh.currentGameId.get()).toBe(game.id);
    expect(await loaded).toBe(false);
  });
});
