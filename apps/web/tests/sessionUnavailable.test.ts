// Telling a session that is gone (or no longer ours) from a request that
// failed: the answers that say so, the probe before a reload, and the notice.
import type { GameSessionSummary } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { deletedSessionNotice } from "@/lib/deletedSessionNotice";
import { fetchSessionDetails, PROBE_TIMEOUT_MS, probeSession } from "@/lib/sessionProbe";
import { sessionUnavailableStatus } from "@/lib/sessionUnavailable";

import {
  forbidden,
  htmlForbidden,
  notTheSession,
  plainTextNotFound,
  routeNotFound,
  SESSION_NOT_FOUND_BODY,
  sessionNotFound,
} from "./apiResponses";
import { hang } from "./helpers/browserFakes";
import { sessionApi } from "./helpers/sessionFixtures";

const status = (code: number) => (body?: unknown) => () =>
  body === undefined ? new Response(null, { status: code }) : Response.json(body, { status: code });

afterEach(() => vi.useRealTimers());

describe("sessionUnavailableStatus", () => {
  it.each([
    ["the API's 404 for the session", sessionNotFound, 404],
    ["the API's 403", forbidden, 403],
    [
      "the API's 403 with its own message",
      status(403)({ statusCode: 403, error: "Forbidden", message: "Spectators can't do that" }),
      403,
    ],
    // A build the PWA cached, or a rolled-back API, asked for a route the
    // running API doesn't have.
    ["the API's 404 for a route", () => routeNotFound("GET", "/sessions/s1/events/cursor"), null],
    ["a plain-text 404", plainTextNotFound, null],
    ["a JSON 404 with an empty object", status(404)({}), null],
    ["a JSON 404 with an array", status(404)([SESSION_NOT_FOUND_BODY]), null],
    [
      "a JSON 404 with another message",
      status(404)({ statusCode: 404, message: "Not Found" }),
      null,
    ],
    // A proxy's or firewall's block page, on a same-origin setup: the
    // session may still be there (audit SYNC-04).
    ["an HTML 403", htmlForbidden, null],
    ["an empty 403", status(403)(), null],
    ["a JSON 403 that isn't the API's", status(403)({ error: "blocked" }), null],
    ["a 500", status(500)({ statusCode: 500, error: "Internal", message: "Internal" }), null],
  ])("takes %s as %s", async (_, answer, expected) => {
    expect(await sessionUnavailableStatus(answer())).toBe(expected);
  });

  it("leaves the body for the caller to read, and clears its timer", async () => {
    vi.useFakeTimers();
    const res = sessionNotFound();
    expect(await sessionUnavailableStatus(res)).toBe(404);
    expect(vi.getTimerCount()).toBe(0);
    expect(await res.json()).toEqual(SESSION_NOT_FOUND_BODY);
  });

  // Retries wait on the answer.
  it("gives up on a 404 whose body never ends", async () => {
    vi.useFakeTimers();
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode('{"message":"Session')),
    });
    let result: 403 | 404 | null | undefined;
    void sessionUnavailableStatus(new Response(body, { status: 404 })).then((s) => (result = s));
    await vi.advanceTimersByTimeAsync(4999);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("probing a session", () => {
  const SID = "probe-session";
  const BASE = `http://localhost:3001/sessions/${SID}`;
  const session = {
    id: SID,
    name: "Team B",
    gameId: "game-1",
    gameRevisionId: "revision-1",
    role: "member",
  } as GameSessionSummary;
  const mockFetch = vi.fn();
  // Each read answered as given, else as the API does when all is well.
  const answer = (answers: Record<string, () => Response | Promise<Response>>) =>
    mockFetch.mockImplementation(
      sessionApi(session, {
        "/questions": status(200)({ questions: [], sequence: 3 }),
        ...answers,
      }),
    );
  const offline = () => Promise.reject(new TypeError("Failed to fetch"));
  const unauthorized = status(401)();
  const ready = { kind: "ready", session };

  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubGlobal("fetch", mockFetch);
  });

  it("is ready when the session and its content answer, only reading them", async () => {
    answer({});
    expect(await probeSession(SID)).toEqual(ready);
    expect(mockFetch.mock.calls.map(([url]) => url).sort()).toEqual([
      BASE,
      `${BASE}/questions`,
      `${BASE}/strokes`,
    ]);
    for (const [, init] of mockFetch.mock.calls) {
      expect(init).toEqual({ credentials: "include", signal: expect.any(AbortSignal) });
    }
  });

  it.each([
    [404, sessionNotFound],
    [403, forbidden],
  ] as const)("says the session is unavailable on its %i", async (code, res) => {
    answer({ "": res });
    expect(await probeSession(SID)).toEqual({ kind: "unavailable", status: code });
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it.each<[string, string?]>([
    [""],
    ["/strokes"],
    ["/questions"],
    ["/strokes", "/questions"],
    ["/questions", "/strokes"],
  ])(
    "says the user is signed out when %s answers 401 (and %s can't be reached)",
    async (part, down) => {
      answer({ [part]: unauthorized, ...(down && { [down]: offline }) });
      expect(await probeSession(SID)).toEqual({ kind: "signedOut" });
    },
  );

  it.each([
    ...notTheSession,
    ["a 503", status(503)()],
    ["unreadable details", () => new Response("<html>", { status: 200 })],
    ["no details", status(200)(null)],
    ["another session's details", status(200)({ ...session, id: "other" })],
    ["details without a game", status(200)({ ...session, gameId: undefined })],
    ["no network", offline],
  ])("retries when the session answers with %s", async (_, res) => {
    answer({ "": res });
    expect(await probeSession(SID)).toEqual({ kind: "retry" });
  });

  const page = (body: string, type: string) => () =>
    new Response(body, { status: 200, headers: { "content-type": type } });
  // The session answers but a load would still fail.
  it.each([
    ["strokes", "a 503", status(503)()],
    ["questions", "a route-not-found 404", () => routeNotFound()],
    ["strokes", "the session's 404", sessionNotFound],
    ["questions", "no network", offline],
    ["strokes", "a page that isn't JSON", page("<html>", "text/html")],
    ["strokes", "JSON cut short", page('{"strokes":[{"clientUuid"', "application/json")],
    ["questions", "no list", status(200)({ questions: null })],
    ["strokes", "no list", status(200)({ strokes: {} })],
  ])("retries when its %s answer with %s", async (part, _, res) => {
    answer({ [`/${part}`]: res });
    expect(await probeSession(SID)).toEqual({ kind: "retry" });
  });

  // The load skips them (see loadStrokesFromServer and fetchQuestions):
  // retrying wouldn't help.
  it("is ready when some entries are malformed", async () => {
    answer({
      "/strokes": status(200)({ strokes: [null, { payloadJson: "x" }, { payloadJson: {} }] }),
      "/questions": status(200)({ questions: [null, 3] }),
    });
    expect(await probeSession(SID)).toEqual(ready);
  });

  it("gives up on a request that hangs after the timeout, and retries", async () => {
    vi.useFakeTimers();
    mockFetch.mockImplementation((_url: string, init: RequestInit) => hang(init.signal));
    let result: unknown;
    void probeSession(SID).then((probe) => (result = probe));
    await vi.advanceTimersByTimeAsync(PROBE_TIMEOUT_MS - 1);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toEqual({ kind: "retry" });
    expect(vi.getTimerCount()).toBe(0);
  });

  // A big session's strokes on a slow link (~80 KiB gzipped at 100 kbit/s),
  // after the details on a fresh connection: each try must get long enough,
  // or the board never goes live again (audit 2026-11-04 round 3, SYNC3-O-1).
  it("waits for content that takes a slow link several seconds", async () => {
    vi.useFakeTimers();
    const delays: Record<string, number> = { "": 1_500, "/strokes": 9_000, "/questions": 300 };
    answer({});
    const answered = mockFetch.getMockImplementation()!;
    mockFetch.mockImplementation(
      (url: string, init: RequestInit) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(
            () => resolve(answered(url, init)),
            delays[url.slice(BASE.length)],
          );
          init.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );
    const probe = probeSession(SID);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(await probe).toEqual(ready);
  });

  // A load reads the content itself.
  it("fetchSessionDetails reads only the session's details, and says why there are none", async () => {
    answer({});
    expect(await fetchSessionDetails(SID)).toEqual(ready);
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(BASE, {
      credentials: "include",
      signal: undefined,
    });
    answer({ "": sessionNotFound });
    expect(await fetchSessionDetails(SID)).toEqual({ kind: "unavailable", status: 404 });
    answer({ "": status(200)(null) });
    expect(await fetchSessionDetails(SID)).toEqual({ kind: "retry" });
  });
});

describe("deletedSessionNotice", () => {
  const open = {
    sessionId: "s1",
    status: 404,
    activeSessionId: "s1",
    deletedHere: false,
    name: "Team B",
  } as Parameters<typeof deletedSessionNotice>[0];

  it.each([
    [{ role: "member" }, "The session “Team B” was deleted by its creator."],
    [{ role: "member", name: undefined }, "The session you had open was deleted by its creator."],
    // Lost access.
    [{ status: 403 }, null],
    // The tab that deleted it cleared it before its own stream got the 404.
    [{ activeSessionId: "" }, null],
    [{ activeSessionId: "s2" }, null],
    // Its reply was lost, so it never cleared the session it deleted.
    [{ deletedHere: true }, null],
    // Only the creator can delete it, so they did, somewhere else.
    [{ role: "creator" }, "The session “Team B” was deleted from another tab or device."],
    // A stored session can turn out deleted before its details have loaded.
    [{}, "The session “Team B” was deleted."],
  ] as const)("for %o is %s", (change, notice) => {
    expect(deletedSessionNotice({ ...open, ...change })).toBe(notice);
  });
});
