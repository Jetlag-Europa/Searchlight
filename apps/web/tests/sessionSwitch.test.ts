// Loading a session's content, and saving the edits of the one being left.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { strokes } from "@/annotations/hooks/useAnnotationStore";
import { activeSessionId, editingInOtherTab, verifiedUserId } from "@/lib/activeSession";
import { hiderMode, questions } from "@/lib/context";
import {
  applyPendingEventsToState,
  enqueueEvent,
  getCachedSession,
  getPendingEvents,
} from "@/lib/eventQueue";
import { LOAD_TIMEOUT_MS, LoadTimeoutError, startLoadDeadline } from "@/lib/loadDeadline";
import {
  flushQuestionSave,
  flushSavesOnPageExit,
  hasPendingQuestionSave,
  loadSessionContent,
  saveHiderModeToServer,
  saveQuestionsDebounced,
} from "@/lib/sessionState";
import { SessionUnavailableError } from "@/lib/sessionUnavailable";
import { flushPendingEvents } from "@/lib/syncManager";
import type { Questions } from "@/maps/schema";

import { forbidden, plainTextNotFound, sessionNotFound } from "./apiResponses";
import { hang, json, stubStorage } from "./helpers/browserFakes";
import { keep, sessionApi, stroke } from "./helpers/sessionFixtures";

const details = (id: string) => ({ id, name: "S", gameId: "game-1", gameRevisionId: "rev-1" });
const bigList = [{ id: "q-big", notes: "x".repeat(70 * 1024) }] as unknown as Questions;
const put = (id: string, init: object) => [
  expect.stringContaining(`/sessions/${id}/questions`),
  expect.objectContaining({ method: "PUT", ...init }),
];
let store: Map<string, string>;
let fetchMock: ReturnType<typeof vi.fn>;
const serve = (answer: (url: string, init?: RequestInit) => unknown) => {
  fetchMock = vi.fn(answer);
  vi.stubGlobal("fetch", fetchMock);
};

beforeEach(() => {
  store = stubStorage();
  serve(async () => new Response(null, { status: 200 }));
  strokes.set([]);
  questions.set([]);
});
afterEach(() => vi.unstubAllGlobals());

describe("the edits of a session being left", () => {
  it("are flushed when the switch cancels their debounce", async () => {
    serve(async () => json({ ok: true }));
    saveQuestionsDebounced("session-out", [{ id: "q-edited" }] as unknown as Questions);
    expect(hasPendingQuestionSave("session-out")).toBe(true);
    await flushQuestionSave("session-out");
    expect(hasPendingQuestionSave("session-out")).toBe(false);
    expect(fetchMock).toHaveBeenCalledWith(...put("session-out", {}));
  });

  it("are queued at once on a switch, without keepalive or waiting on the network", () => {
    // Never settles: a slow network must not hold up the switch.
    serve(() => new Promise(() => {}));
    saveQuestionsDebounced("session-out", bigList);
    void flushQuestionSave("session-out");

    // Durable before any network work, so nothing is lost if it fails.
    expect(getPendingEvents("session-out")).toHaveLength(1);
    // Keepalive bodies are capped at 64 KiB and would be rejected.
    expect(fetchMock).toHaveBeenCalledWith(...put("session-out", { keepalive: false }));
  });

  it("are sent without keepalive on unload when over its cap", async () => {
    saveQuestionsDebounced("session-big", bigList);
    await flushQuestionSave("session-big", true);
    expect(fetchMock).toHaveBeenCalledWith(...put("session-big", { keepalive: false }));
    expect(getPendingEvents("session-big")).toEqual([]);
  });
});

describe("loading a session", () => {
  it("fails offline, leaving the kept copy and the edits queued on it to replay", async () => {
    keep("session-sel", { strokes: [stroke("base-stroke")], lastSyncedAt: 1000 });
    // Drawn while disconnected.
    enqueueEvent({
      sessionId: "session-sel",
      type: "stroke.create",
      payloadJson: stroke("offline-stroke"),
      clientUuid: "offline-stroke",
      clientCreatedAt: 1005,
    });
    serve(() => Promise.reject(new Error("Network offline")));
    await expect(loadSessionContent("session-sel", "verified-user")).rejects.toThrow();
    const cached = getCachedSession("session-sel")!;
    const pending = getPendingEvents("session-sel").filter((e) => e.status === "pending");
    const derived = applyPendingEventsToState(cached, pending);
    expect(derived.strokes.map((s) => s.properties.clientUuid)).toEqual([
      "base-stroke",
      "offline-stroke",
    ]);
  });

  it("reads the server's cursor before the content, and keeps it rather than the clock", async () => {
    const reads: string[] = [];
    const answer = sessionApi(details("cursor"), {
      "/events/cursor": () => json({ sequence: 42 }),
    });
    serve((url) => (reads.push(new URL(url).pathname), answer(url)));
    const loaded = await loadSessionContent("cursor", "verified-user");
    expect(reads[0]).toBe("/sessions/cursor/events/cursor");
    expect(loaded.cursor).toBe(42);
    expect(getCachedSession("cursor")).toMatchObject({ lastSequence: 42, userId: "verified-user" });
  });

  it("restores flushed hider and planning metadata at the replay cursor", async () => {
    const server = {
      ...details("meta"),
      hiderLat: null,
      hiderLng: null,
      planningModeEnabled: false,
    };
    let sequence = 0;
    const answer = sessionApi(server, { "/events/cursor": () => json({ sequence }) });
    serve(async (url, init) => {
      if (init?.method !== "PATCH") return answer(url);
      Object.assign(server, JSON.parse(init.body as string));
      sequence++;
      return json(server);
    });
    enqueueEvent({
      sessionId: "meta",
      type: "hider.update",
      payloadJson: { hiderLat: 50.85, hiderLng: 4.35 },
      clientUuid: "offline-location",
      clientCreatedAt: 1,
    });
    enqueueEvent({
      sessionId: "meta",
      type: "planning.toggle",
      payloadJson: { planningModeEnabled: true },
      clientUuid: "offline-planning",
      clientCreatedAt: 2,
    });
    await flushPendingEvents("meta");
    const restored = await loadSessionContent("meta", "verified-user");
    expect(restored.cursor).toBe(2);
    expect(restored.session).toMatchObject({
      hiderLat: 50.85,
      hiderLng: 4.35,
      planningModeEnabled: true,
    });
    expect(getPendingEvents("meta")).toEqual([]);
  });

  it("doesn't replace the board's annotations before the caller accepts it", async () => {
    const theirs = stroke("old-session");
    // A storage without key() or length, and a cursor without a sequence.
    vi.stubGlobal("localStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    serve(
      sessionApi(details("old-session"), {
        "/strokes": () => json({ strokes: [{ clientUuid: "old-session", payloadJson: theirs }] }),
        "/events/cursor": () => json({}),
      }),
    );
    strokes.set([stroke("active")]);
    const loaded = await loadSessionContent("old-session", "verified-user");
    expect(loaded.strokes).toEqual([theirs]);
    expect(strokes.get()).toEqual([stroke("active")]);
  });

  // A load still running in a tab another one took over (see tabLock) keeps
  // nothing: the copy is the other tab's now, and newer (audit review of #B).
  it("keeps nothing when it ends after another tab took the session over", async () => {
    const theirs = JSON.stringify({
      sessionId: "s1",
      serverQuestions: { sequence: 7, questions: [] },
    });
    store.set("taibled-cache-s1", theirs);
    const answered = Promise.withResolvers<void>();
    const answer = sessionApi(details("s1"), {
      "/events/cursor": () => json({ sequence: 2 }),
      "/questions": () => json({ questions: [], sequence: 2 }),
    });
    serve(async (url) => (await answered.promise, answer(url)));
    const load = loadSessionContent("s1", "verified-user");
    editingInOtherTab.set(true);
    answered.resolve();
    await expect(load).rejects.toThrow();
    expect(store.get("taibled-cache-s1")).toBe(theirs);
    editingInOtherTab.set(false);
  });

  it("stops the reads at its deadline, so nothing is kept", async () => {
    vi.useFakeTimers();
    try {
      serve((_url, init) => hang(init?.signal));
      let error: unknown;
      void loadSessionContent("slow", "verified-user", startLoadDeadline().signal).catch(
        (e: unknown) => (error = e),
      );
      await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS - 1);
      expect(error).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(error).toBeInstanceOf(LoadTimeoutError);
      expect(getCachedSession("slow")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("fails, keeping nothing, when the details aren't the session's", async () => {
    serve(
      sessionApi(
        {},
        {
          "/events/cursor": () => json({ sequence: 3 }),
          "/questions": () => json({ questions: [], sequence: 3 }),
        },
      ),
    );
    await expect(loadSessionContent("odd", "verified-user")).rejects.toThrow("unreadable details");
    expect(getCachedSession("odd")).toBeNull();
  });

  // Each read can be the first to find the session gone: the load forgets it
  // whichever does (SessionManager), but not on a 404 that isn't the API's.
  it.each(["", "/strokes", "/questions"])("finds the session gone from %s", async (gone) => {
    for (const [status, res] of [
      [404, sessionNotFound],
      [403, forbidden],
    ] as const) {
      serve(sessionApi(details("s1"), { [gone]: res }));
      const error = await loadSessionContent("s1", "u1").catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SessionUnavailableError);
      expect((error as SessionUnavailableError).status).toBe(status);
    }
    serve(sessionApi(details("s1"), { [gone]: plainTextNotFound }));
    const error = await loadSessionContent("s1", "u1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(SessionUnavailableError);
  });
});

describe("page exit flush", () => {
  const sessionId = "session-exit";
  const page = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
  });
  let stopFlushing: () => void;

  beforeEach(() => {
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", page);
    page.visibilityState = "visible";
    activeSessionId.set(sessionId);
    verifiedUserId.set("user-1");
    stopFlushing = flushSavesOnPageExit();
    // Edits still waiting on their debounce.
    saveQuestionsDebounced(sessionId, [{ id: "q-1" }] as unknown as Questions);
    hiderMode.set({ latitude: 1, longitude: 2 });
    saveHiderModeToServer(sessionId, { latitude: 1, longitude: 2 });
  });

  afterEach(() => {
    stopFlushing();
    activeSessionId.set("");
    verifiedUserId.set(null);
    hiderMode.set(false);
  });

  it("queues and sends debounced edits with keepalive on pagehide", async () => {
    window.dispatchEvent(new Event("pagehide"));
    expect(getPendingEvents(sessionId).map((e) => e.type)).toEqual([
      "questions.replace",
      "hider.update",
    ]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    for (const [, options] of fetchMock.mock.calls) {
      expect(options).toMatchObject({ keepalive: true });
    }
  });

  it("queues debounced edits when the tab is hidden, not when it is shown", () => {
    document.dispatchEvent(new Event("visibilitychange"));
    expect(getPendingEvents(sessionId)).toEqual([]);
    page.visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(getPendingEvents(sessionId)).toHaveLength(2);
    expect(hasPendingQuestionSave(sessionId)).toBe(true);
  });
});
