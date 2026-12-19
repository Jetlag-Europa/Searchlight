// Games and sessions kept in this browser for /local play, and the game files
// and links they're loaded from.
import { readFileSync } from "node:fs";

import type { GameDefinition } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  loadLocalGameFromLink,
  loadLocalGameFromUrl,
  MAX_LOCAL_GAME_BYTES,
  parseAndValidateLocalGame,
  validateExternalGameUrl,
} from "@/lib/localGameLoader";
import {
  _resetLocalStoreForTests,
  clearLastLocalSessionId,
  createLocalSession,
  deleteLocalGame,
  deleteLocalSession,
  getLocalGameDefinition,
  getLocalSession,
  listLocalGames,
  listLocalSessions,
  readLastLocalSessionId,
  saveLocalGame,
  updateLocalSession,
  writeLastLocalSessionId,
} from "@/lib/localStore";

import { memoryStorage } from "./helpers/browserFakes";

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/games/${name}-2026.game.json`, import.meta.url), "utf8");
const parisText = fixture("paris");
const paris: GameDefinition = JSON.parse(parisText);
const stockholm: GameDefinition = JSON.parse(fixture("stockholm"));
const fromFile = { kind: "file", label: "paris.game.json" } as const;
const REMOVED = "This saved game was removed from browser storage.";

beforeEach(() => {
  _resetLocalStoreForTests();
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("localStore", () => {
  test("supports multiple local sessions per game and patches fields without clobbering", async () => {
    const game = await saveLocalGame(paris, fromFile);
    const s1 = await createLocalSession(game, "Round 1");
    const s2 = await createLocalSession(game, "Round 2");
    await updateLocalSession(s1.id, { disabledZones: ["zone-a"], planningMode: true });
    await updateLocalSession(s1.id, { hiderMode: { latitude: 48.85, longitude: 2.35 } });
    expect(await getLocalSession(s1.id)).toMatchObject({
      disabledZones: ["zone-a"],
      planningMode: true,
      hiderMode: { latitude: 48.85, longitude: 2.35 },
    });
    expect(await getLocalSession(s2.id)).toMatchObject({ disabledZones: [], planningMode: false });
    expect((await listLocalSessions()).map((s) => s.name).sort()).toEqual(["Round 1", "Round 2"]);
  });

  test("keeps the saved game when deleting a session, and cascades when deleting a game", async () => {
    const parisGame = await saveLocalGame(paris, fromFile);
    const stockholmGame = await saveLocalGame(stockholm, { kind: "file", label: "stockholm" });
    const [p1, p2] = [
      await createLocalSession(parisGame, "Paris 1"),
      await createLocalSession(parisGame, "Paris 2"),
    ];
    const st1 = await createLocalSession(stockholmGame, "Stockholm 1");

    await deleteLocalSession(p1.id);
    expect(await getLocalSession(p1.id)).toBeNull();
    expect(await getLocalGameDefinition(parisGame.id)).not.toBeNull();

    expect(await deleteLocalGame(parisGame.id)).toEqual([p2.id]);
    expect(await getLocalSession(p2.id)).toBeNull();
    expect(await getLocalGameDefinition(parisGame.id)).toBeNull();
    // Other games and their sessions stay untouched.
    expect(await getLocalSession(st1.id)).not.toBeNull();
    expect((await listLocalGames()).map((g) => g.id)).toEqual([stockholmGame.id]);
  });

  test("stores the last local session pointer apart from the online taibled-* keys", () => {
    localStorage.setItem("taibled-last-session", "online-session-1");
    sessionStorage.setItem("taibled-active-session", "online-session-1");
    expect(readLastLocalSessionId()).toBe("");
    writeLastLocalSessionId("local-session-42");
    expect(readLastLocalSessionId()).toBe("local-session-42");
    clearLastLocalSessionId();
    expect(readLastLocalSessionId()).toBe("");
    expect(localStorage.getItem("taibled-last-session")).toBe("online-session-1");
    expect(sessionStorage.getItem("taibled-active-session")).toBe("online-session-1");
  });

  test("rejects a session for a saved game that's gone (in-memory fallback)", async () => {
    const game = await saveLocalGame(paris, fromFile);
    await deleteLocalGame(game.id);
    await expect(createLocalSession(game, "Orphan")).rejects.toThrow(REMOVED);
    expect(await listLocalSessions()).toEqual([]);
  });

  test("checks the game is there in the IndexedDB transaction that creates the session", async () => {
    const stores = new Map(
      ["gameMeta", "gameDefinitions", "sessions"].map((name) => [name, new Map<string, unknown>()]),
    );
    const transactions: Array<{ storeNames: string[]; mode: string }> = [];
    // An IDBRequest that succeeds with `result` after the current microtasks.
    const request = (result?: unknown) => {
      const req: Record<string, unknown> = { result, onsuccess: null, onerror: null };
      queueMicrotask(() => (req.onsuccess as (() => void) | null)?.());
      return req;
    };
    const db = {
      objectStoreNames: { contains: (name: string) => stores.has(name) },
      close: () => {},
      transaction: (names: string | string[], mode: string) => {
        transactions.push({ storeNames: [names].flat(), mode });
        const tx: Record<string, unknown> = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          error: null,
          objectStore: (name: string) => {
            const map = stores.get(name)!;
            return {
              get: (key: string) => request(map.get(key)),
              put: (value: { id: string }) => {
                map.set(value.id, structuredClone(value));
                return request(value.id);
              },
              delete: (key: string) => request(void map.delete(key)),
              getAll: () => request([...map.values()].map((v) => structuredClone(v))),
            };
          },
        };
        // Completes once pending microtasks drain.
        setTimeout(() => (tx.oncomplete as (() => void) | null)?.(), 0);
        return tx;
      },
    };
    vi.stubGlobal("indexedDB", { open: () => request(db) });
    _resetLocalStoreForTests();

    const game = await saveLocalGame(paris, fromFile);
    transactions.length = 0;
    const created = await createLocalSession(game, "Valid Session");
    expect(created.gameId).toBe(game.id);
    expect(transactions).toEqual([
      { storeNames: ["gameDefinitions", "sessions"], mode: "readwrite" },
    ]);
    expect(stores.get("sessions")!.has(created.id)).toBe(true);

    // The definition goes before createLocalSession runs.
    stores.get("gameDefinitions")!.delete(game.id);
    await expect(createLocalSession(game, "Orphan IDB")).rejects.toThrow(REMOVED);
    expect(stores.get("sessions")!.size).toBe(1);
  });
});

describe("loading a local game", () => {
  test("accepts a valid definition, with a default serverId when the file has none", () => {
    expect(parseAndValidateLocalGame(parisText)).toMatchObject({
      ok: true,
      definition: { name: paris.name },
    });
    expect(
      parseAndValidateLocalGame(JSON.stringify({ ...paris, serverId: undefined })),
    ).toMatchObject({
      ok: true,
      definition: { serverId: "home-games" },
    });
  });

  test("rejects malformed JSON and schema-invalid definitions with clear messages", () => {
    expect(parseAndValidateLocalGame("{not json")).toMatchObject({
      ok: false,
      error: expect.stringContaining("Not valid JSON"),
    });
    expect(parseAndValidateLocalGame("[]")).toMatchObject({
      ok: false,
      error: expect.stringContaining("JSON object"),
    });
    expect(parseAndValidateLocalGame(JSON.stringify({ name: "Empty" }))).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.anything()]),
    });
  });

  test.each([
    ["https://example.com/game.json", true],
    ["http://localhost:8080/game.json", true],
    ["http://127.0.0.1:8080/game.json", true],
    ["http://example.com/game.json", false],
    ["javascript:alert(1)", false],
    ["file:///etc/passwd", false],
    ["https://user:pass@example.com/game.json", false],
  ])("takes a game from %s: %s", (url, ok) => {
    expect(validateExternalGameUrl(url).ok).toBe(ok);
  });

  test.each([
    [
      "downloads and validates a remote game.json",
      "https://raw.githubusercontent.com/org/repo/main/paris.game.json",
      async () => new Response(parisText),
      { ok: true },
    ],
    [
      "rejects a Content-Length over MAX_LOCAL_GAME_BYTES",
      "https://example.com/huge.game.json",
      async () =>
        new Response("{}", { headers: { "Content-Length": String(MAX_LOCAL_GAME_BYTES + 1) } }),
      { ok: false, error: expect.stringContaining("too large") },
    ],
    [
      "gives a CORS hint when fetch fails with a network error",
      "https://drive.google.com/file/d/123",
      async () => Promise.reject(new TypeError("Failed to fetch")),
      { ok: false, error: expect.stringContaining("CORS") },
    ],
  ])("from a URL, %s", async (_, url, answer, expected) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(answer);
    expect(await loadLocalGameFromUrl(url)).toMatchObject(expected);
  });

  test("from a link, fetches /game-links/:token/definition and marks 404 as invalidLink", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(parisText))
      .mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect((await loadLocalGameFromLink("https://api.test", "tok123")).ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      "https://api.test/game-links/tok123/definition",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(await loadLocalGameFromLink("https://api.test", "bad")).toMatchObject({
      ok: false,
      invalidLink: true,
    });
  });
});
