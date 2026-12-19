import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const API = "http://localhost:3001";
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);
const local = new Map<string, string>();
const session = new Map<string, string>();
const storage = (map: Map<string, string>) => ({ getItem: (key: string) => map.get(key) ?? null });
vi.stubGlobal(
  "window",
  Object.assign(new EventTarget(), {
    localStorage: storage(local),
    sessionStorage: storage(session),
  }),
);

import { fetchGameRevisionJSON } from "@/game-definition/api";
import { verifiedMe, watchAuth } from "@/lib/authCheck";
import { dropBootFetches, startBootFetches, takeBootFetch } from "@/lib/bootFetch";
import { fetchSessionDetails } from "@/lib/sessionProbe";
import { fetchServerCursor } from "@/lib/sessionState";

const details = {
  id: "s1",
  name: "Session",
  gameId: "g 1",
  gameRevisionId: "r/1",
};
const json = (body: unknown) => new Response(JSON.stringify(body));
const requested = () => mockFetch.mock.calls.map(([url]) => url as string);

// The page runs the function's source in its <head>, away from this module.
function bootAsThePageDoes() {
  new Function(`(${startBootFetches})(${JSON.stringify(API)})`)();
}

beforeEach(() => {
  local.clear();
  session.clear();
  mockFetch.mockReset();
  mockFetch.mockImplementation(async (url: string) => {
    if (url.endsWith("/me")) return json({ user: { discordId: "u1" }, preferences: {} });
    if (url.endsWith("/events/cursor")) return json({ sequence: 7 });
    if (url.endsWith("/sessions/s1")) return json(details);
    if (url.includes("/revisions/")) return json({ id: "g 1", name: "Game" });
    return json({});
  });
});

afterEach(() => dropBootFetches());

describe("the map page's first requests", () => {
  test("ask for /me only without a stored session", async () => {
    bootAsThePageDoes();
    await vi.waitFor(() => expect(requested()).toEqual([`${API}/me`]));
  });

  test("ask for the stored session, its state after its cursor, and its game", async () => {
    session.set("taibled-active-session", "s1");
    bootAsThePageDoes();
    expect(requested()).toEqual([
      `${API}/me`,
      `${API}/sessions/s1`,
      `${API}/sessions/s1/events/cursor`,
    ]);
    await vi.waitFor(() => expect(requested()).toHaveLength(7));
    expect(requested().slice(3).sort()).toEqual(
      [
        `${API}/sessions/s1/strokes`,
        `${API}/sessions/s1/questions`,
        `${API}/sessions/s1`,
        `${API}/games/g%201/revisions/r%2F1?sessionId=s1`,
      ].sort(),
    );
  });

  test("open a session just joined first", async () => {
    local.set("taibled-last-session", "s2");
    local.set("taibled-pending-link-session", "s1");
    bootAsThePageDoes();
    expect(requested()[1]).toBe(`${API}/sessions/s1`);
  });

  test("don't download a game revision this browser kept", async () => {
    session.set("taibled-active-session", "s1");
    local.set(
      "taibled-kept-revisions",
      JSON.stringify(["https://game-revisions.invalid/g%201/r%2F1"]),
    );
    bootAsThePageDoes();
    await vi.waitFor(() => expect(requested()).toHaveLength(6));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(requested().some((url) => url.includes("/revisions/"))).toBe(false);
  });

  test("are taken over by the code that makes them, once", async () => {
    session.set("taibled-active-session", "s1");
    bootAsThePageDoes();
    await vi.waitFor(() => expect(requested()).toHaveLength(7));
    const before = mockFetch.mock.calls.length;

    expect(await fetchSessionDetails("s1")).toEqual({ kind: "ready", session: details });
    expect(await fetchServerCursor("s1")).toBe(7);
    // As loadGameDefinition downloads it.
    expect((await fetchGameRevisionJSON("g 1", "r/1", "s1")).definition).toEqual({
      id: "g 1",
      name: "Game",
    });
    expect(mockFetch).toHaveBeenCalledTimes(before);

    // The second read of the session's details (loadSessionContent's) is the later one.
    expect(takeBootFetch(`${API}/sessions/s1`)).toBeDefined();
    expect(takeBootFetch(`${API}/sessions/s1`)).toBeUndefined();
    await fetchServerCursor("s1");
    expect(mockFetch).toHaveBeenCalledTimes(before + 1);
  });

  test("verify the login through the /me the page asked for", async () => {
    bootAsThePageDoes();
    const signedIn = vi.fn();
    const stop = watchAuth(`${API}/me`, { signedIn, signedOut: vi.fn(), unreachable: vi.fn() });
    await vi.waitFor(() => expect(signedIn).toHaveBeenCalled());
    stop();
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(verifiedMe()?.user.discordId).toBe("u1");
  });

  test("stop when dropped, and abort with the taker's signal", async () => {
    session.set("taibled-active-session", "s1");
    bootAsThePageDoes();
    const signals = () => mockFetch.mock.calls.map(([, init]) => (init as RequestInit).signal!);
    const controller = new AbortController();
    void takeBootFetch(`${API}/me`, controller.signal);
    controller.abort();
    expect(signals()[0].aborted).toBe(true);

    dropBootFetches(`${API}/sessions/s1`);
    expect(
      signals()
        .slice(1)
        .every((signal) => signal.aborted),
    ).toBe(true);
    expect(takeBootFetch(`${API}/sessions/s1/events/cursor`)).toBeUndefined();
  });

  test("start nothing more for what was dropped", async () => {
    session.set("taibled-active-session", "s1");
    bootAsThePageDoes();
    // The cursor still on its way, as a load with queued edits drops it.
    dropBootFetches(`${API}/sessions/s1`);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(requested().filter((url) => url.startsWith(`${API}/sessions/s1`))).toEqual([
      `${API}/sessions/s1`,
      `${API}/sessions/s1/events/cursor`,
    ]);
    expect(takeBootFetch(`${API}/sessions/s1/strokes`)).toBeUndefined();
  });

  test("discard the first account's session when a fresh /me verifies another account", async () => {
    session.set("taibled-active-session", "s1");
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    bootAsThePageDoes();
    await vi.waitFor(() => expect(requested()).toHaveLength(7));
    mockFetch.mockImplementation(async (url: string) =>
      url.endsWith("/me")
        ? json({ user: { discordId: "u2" }, preferences: {} })
        : new Response(JSON.stringify({ statusCode: 403 }), { status: 403 }),
    );
    const signedIn = vi.fn();
    const stop = watchAuth(`${API}/me`, { signedIn, signedOut: vi.fn(), unreachable: vi.fn() });
    try {
      await vi.waitFor(() => expect(signedIn).toHaveBeenCalled());
      expect(verifiedMe()?.user.discordId).toBe("u2");
      expect(await fetchSessionDetails("s1")).toEqual({ kind: "unavailable", status: 403 });
      expect(window.__searchlightBoot?.fetches).toHaveLength(0);
    } finally {
      stop();
    }
  });

  test("drop speculative data when another tab changes the browser login", async () => {
    session.set("taibled-active-session", "s1");
    bootAsThePageDoes();
    await vi.waitFor(() => expect(requested()).toHaveLength(7));
    window.dispatchEvent(Object.assign(new Event("storage"), { key: "taibled-authed-user" }));
    expect(window.__searchlightBoot?.fetches).toHaveLength(0);
  });

  test("honor a completed /me 401 even if the network then goes offline", async () => {
    mockFetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockRejectedValue(new TypeError("Offline"));
    bootAsThePageDoes();
    await new Promise((resolve) => setTimeout(resolve, 0));
    const handlers = { signedIn: vi.fn(), signedOut: vi.fn(), unreachable: vi.fn() };
    const stop = watchAuth(`${API}/me`, handlers);
    try {
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(handlers.signedOut).toHaveBeenCalledOnce();
      expect(handlers.unreachable).not.toHaveBeenCalled();
      expect(mockFetch).toHaveBeenCalledOnce();
    } finally {
      stop();
    }
  });

  test("retain a login denial through the boot timeout until explicitly dropped", async () => {
    vi.useFakeTimers();
    try {
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
      bootAsThePageDoes();
      await vi.advanceTimersByTimeAsync(60_000);
      expect((await takeBootFetch(`${API}/me`))?.status).toBe(401);
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
      bootAsThePageDoes();
      await vi.advanceTimersByTimeAsync(60_000);
      dropBootFetches();
      expect(takeBootFetch(`${API}/me`)).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([403, 404])("pass a session denial (%i) on to the session probe", async (status) => {
    session.set("taibled-active-session", "s1");
    mockFetch.mockImplementation(
      async () =>
        new Response(JSON.stringify({ statusCode: status, message: "Session not found" }), {
          status,
        }),
    );
    bootAsThePageDoes();
    await new Promise((resolve) => setTimeout(resolve, 0));
    mockFetch.mockRejectedValue(new TypeError("Offline"));
    expect(await fetchSessionDetails("s1")).toEqual({ kind: "unavailable", status });
  });

  test("aren't taken once they failed", async () => {
    session.set("taibled-active-session", "s1");
    mockFetch.mockImplementation(async (url: string) => {
      if (url.endsWith("/me")) throw new TypeError("Failed to fetch");
      return new Response("", { status: 503 });
    });
    bootAsThePageDoes();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(takeBootFetch(`${API}/me`)).toBeUndefined();
    expect(takeBootFetch(`${API}/sessions/s1`)).toBeUndefined();
    // Nor is the session's state asked for without its cursor.
    expect(requested()).toHaveLength(3);
  });

  test("ask for no session in a tab that cleared its own", async () => {
    session.set("taibled-active-session", "");
    local.set("taibled-last-session", "s1");
    bootAsThePageDoes();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(requested()).toEqual([`${API}/me`]);
  });
});
