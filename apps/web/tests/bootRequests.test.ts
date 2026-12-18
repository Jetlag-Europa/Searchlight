// The map page starts its first load's requests from its HTML (the inline
// script in pages/map.astro), and the code that would make each takes it
// over (lib/bootRequests.ts). The script runs here as the browser runs it,
// against a fake server, and the code's own loaders take what it started:
// a key or URL that drifted apart would show as a request made twice.
import { readFileSync } from "node:fs";

import type { GameDefinition } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const API = import.meta.env.PUBLIC_API_BASE as string;

const local = new Map<string, string>();
const tab = new Map<string, string>();
const storage = (map: Map<string, string>) => ({
  getItem: (k: string) => map.get(k) ?? null,
  setItem: (k: string, v: string) => void map.set(k, String(v)),
  removeItem: (k: string) => void map.delete(k),
});
const window = Object.assign(new EventTarget(), {
  __searchlightBoot: undefined as unknown,
});
vi.stubGlobal("window", window);
vi.stubGlobal("localStorage", storage(local));
vi.stubGlobal("sessionStorage", storage(tab));

// Node has no Cache API: this keeps responses in memory.
class FakeCache {
  readonly entries = new Map<string, Response>();
  async put(key: string, response: Response) {
    this.entries.set(key, response);
  }
  async match(key: string) {
    return this.entries.get(key)?.clone();
  }
  async keys() {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
  async delete(key: string) {
    return this.entries.delete(key);
  }
}
const cache = new FakeCache();
const cacheStorage = {
  open: vi.fn(async () => cache),
  keys: async () => ["searchlight-game-revisions-v1"],
  delete: async () => true,
};
vi.stubGlobal("caches", cacheStorage);

import { fetchGameRevisionJSON } from "@/game-definition/api";
import { readStoredRevision } from "@/game-definition/revisionCache";
import { watchAuth } from "@/lib/authCheck";
import {
  BOOT_SESSION_STATE,
  dropBootRequests,
  takeBootRequest,
  takeBootResponse,
} from "@/lib/bootRequests";
import { fetchSessionDetails } from "@/lib/sessionProbe";
import { loadSessionContent } from "@/lib/sessionState";

const definition = {
  id: "game",
  name: "Game",
  map: { center: [0, 0], playArea: { type: "FeatureCollection", features: [] } },
} as unknown as GameDefinition;
const details = (id: string) => ({
  id,
  gameId: "game 1",
  gameName: "Game",
  serverId: "server-1",
  name: `Session ${id}`,
  visibility: "private",
  role: "creator",
  createdAt: "2026-01-01T00:00:00.000Z",
  hiderLat: null,
  hiderLng: null,
  planningModeEnabled: false,
  gameRevisionId: "rev/1",
});
const revisionUrl = (sessionId: string) =>
  `${API}/games/game%201/revisions/rev%2F1?sessionId=${sessionId}`;
const keptKey = "https://game-revisions.invalid/game%201/rev%2F1";

// The fake server. A path can be held back until `release` answers it.
const held = new Map<string, () => void>();
const hold = (path: string) => held.set(path, () => {});
const release = (path: string) => held.get(path)!();
const answer = (path: string): unknown => {
  if (path === "/me") return { user: { discordId: "u1" }, preferences: {} };
  if (path.startsWith("/sessions/gone")) return null;
  if (/^\/sessions\/[^/]+$/.test(path)) return details(path.split("/")[2]);
  if (path.endsWith("/events/cursor")) return { sequence: 7 };
  if (path.endsWith("/strokes")) return { strokes: [] };
  if (path.endsWith("/questions")) return { questions: [], sequence: 7 };
  if (path.includes("/revisions/")) return definition;
  return null;
};
const fetched: string[] = [];
const signals = new Map<string, AbortSignal>();
const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
  const url = new URL(input);
  const path = decodeURIComponent(url.pathname);
  fetched.push(`${url.pathname}${url.search}`);
  if (init?.signal) signals.set(`${url.pathname}${url.search}`, init.signal);
  if (held.has(path)) {
    await new Promise<void>((resolve) => {
      held.set(path, resolve);
      init?.signal?.addEventListener("abort", () => resolve());
    });
  }
  init?.signal?.throwIfAborted();
  const body = answer(path);
  return body === null
    ? new Response(null, { status: 404 })
    : new Response(JSON.stringify(body), { status: 200 });
});
vi.stubGlobal("fetch", fetchMock);

// The page's inline script, as the browser runs it: Astro hands it apiBase.
const pageScript = (() => {
  const page = readFileSync(new URL("../src/pages/map.astro", import.meta.url), "utf8");
  const match = /<script slot="head-start" define:vars=\{\{ apiBase \}\}>([\s\S]*?)<\/script>/.exec(
    page,
  );
  return new Function("apiBase", "location", match![1]) as (
    apiBase: string,
    location: { href: string },
  ) => void;
})();
const openPage = async () => {
  pageScript(API, { href: "http://localhost:4321/map" });
  await settle();
};
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setImmediate(resolve));
};

beforeEach(() => {
  local.clear();
  tab.clear();
  cache.entries.clear();
  held.clear();
  fetched.length = 0;
  signals.clear();
  window.__searchlightBoot = undefined;
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("the map page's first requests", () => {
  test("are the first load's, and the code takes each over instead of asking again", async () => {
    tab.set("taibled-active-session", "s1");
    await openPage();
    expect(fetched.sort()).toEqual(
      [
        "/me",
        "/sessions/s1",
        "/sessions/s1/events/cursor",
        "/sessions/s1/strokes",
        "/sessions/s1/questions",
        "/sessions/s1",
        "/games/game%201/revisions/rev%2F1?sessionId=s1",
      ].sort(),
    );
    fetched.length = 0;

    const signedIn = vi.fn();
    const stop = watchAuth(`${API}/me`, {
      signedIn,
      signedOut: vi.fn(),
      unreachable: vi.fn(),
    });
    await settle();
    stop();
    expect(signedIn).toHaveBeenCalledWith(answer("/me"));

    expect(await fetchSessionDetails("s1")).toEqual({ kind: "ready", session: details("s1") });
    const content = await loadSessionContent("s1", "u1");
    expect(content).toMatchObject({ cursor: 7, questionsSequence: 7, session: details("s1") });
    const revision = await fetchGameRevisionJSON("game 1", "rev/1", "s1");
    expect(revision.definition).toEqual(definition);
    expect(JSON.parse(revision.json)).toEqual(definition);

    expect(fetched).toEqual([]);
    expect(window.__searchlightBoot).toEqual({});
  });

  test("ask for the session's lists only once its cursor is answered", async () => {
    tab.set("taibled-active-session", "s1");
    hold("/sessions/s1/events/cursor");
    await openPage();
    expect(fetched).not.toContain("/sessions/s1/strokes");
    expect(fetched).not.toContain("/sessions/s1/questions");

    release("/sessions/s1/events/cursor");
    await settle();
    expect(fetched.indexOf("/sessions/s1/strokes")).toBeGreaterThan(
      fetched.indexOf("/sessions/s1/events/cursor"),
    );
    expect(fetched).toContain("/sessions/s1/questions");
  });

  test("ask for the game only once the server has answered for the session", async () => {
    tab.set("taibled-active-session", "gone");
    await openPage();
    expect(fetched.some((path) => path.includes("/revisions/"))).toBe(false);
  });

  test("read the game from the copy kept here, if there is one", async () => {
    tab.set("taibled-active-session", "s1");
    local.set("taibled-kept-revisions", JSON.stringify([keptKey]));
    await cache.put(keptKey, new Response(JSON.stringify(definition)));
    await openPage();
    expect(fetched.some((path) => path.includes("/revisions/"))).toBe(false);
    expect(cacheStorage.open).toHaveBeenCalledWith("searchlight-game-revisions-v1");
    cacheStorage.open.mockClear();

    expect(await readStoredRevision("game 1", "rev/1")).toEqual(definition);
    // Taken over: the code didn't open the cache itself.
    expect(cacheStorage.open).not.toHaveBeenCalled();
  });

  test("are for the session a link just opened, else this tab's, else the last one's", async () => {
    local.set("taibled-last-session", "last");
    await openPage();
    expect(fetched).toContain("/sessions/last");

    fetched.length = 0;
    tab.set("taibled-active-session", "own");
    await openPage();
    expect(fetched).toContain("/sessions/own");

    fetched.length = 0;
    local.set("taibled-pending-link-session", "linked");
    await openPage();
    expect(fetched).toContain("/sessions/linked");
    expect(fetched).not.toContain("/sessions/own");
  });

  test("ask only who is signed in for a tab whose session was cleared", async () => {
    local.set("taibled-last-session", "last");
    tab.set("taibled-active-session", "");
    await openPage();
    expect(fetched).toEqual(["/me"]);
  });

  test("are taken over only for the URL they were made for", async () => {
    tab.set("taibled-active-session", "s1");
    await openPage();
    expect(takeBootRequest("session", `${API}/sessions/s2`)).toBeUndefined();
    expect(takeBootRequest("cursor", `${API}/sessions/s1`)).toBeUndefined();
    expect(takeBootResponse("session", `${API}/sessions/s1`)).toBeDefined();
    // Once.
    expect(takeBootResponse("session", `${API}/sessions/s1`)).toBeUndefined();
  });

  test("stop when the code that took one over gives up on it", async () => {
    tab.set("taibled-active-session", "s1");
    hold("/sessions/s1");
    // Nor is the session asked for again, after the cursor.
    hold("/sessions/s1/events/cursor");
    await openPage();
    const controller = new AbortController();
    const response = takeBootResponse("session", `${API}/sessions/s1`, controller.signal)!;
    controller.abort();
    await expect(response).rejects.toThrow();
    expect(signals.get("/sessions/s1")?.aborted).toBe(true);
  });

  test("stop when dropped, the session's state alone or all of them", async () => {
    tab.set("taibled-active-session", "s1");
    hold("/games/game 1/revisions/rev/1");
    await openPage();
    dropBootRequests(BOOT_SESSION_STATE);
    expect(Object.keys(window.__searchlightBoot as object).sort()).toEqual([
      "me",
      "revision",
      "session",
    ]);
    dropBootRequests();
    expect(window.__searchlightBoot).toEqual({});
    expect(signals.get(new URL(revisionUrl("s1")).pathname + "?sessionId=s1")?.aborted).toBe(true);
  });
});
