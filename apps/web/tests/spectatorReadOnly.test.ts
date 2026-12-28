// A spectator (role viewer) sees the session but changes nothing in it.
import type { EventRecord } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { addStroke, strokes } from "@/annotations/hooks/useAnnotationStore";
import { deleteStrokeFromServer, saveStrokeToServer } from "@/annotations/storage/serverStore";
import {
  activeSessionId,
  activeSessionRole,
  sessionReadOnly,
  verifiedUserId,
} from "@/lib/activeSession";
import { addQuestion, hiderMode, planningModeEnabled, questions } from "@/lib/context";
import {
  applyUnsyncedEvents,
  conflictsKey,
  enqueueEvent,
  getCachedSession,
  getPendingEvents,
  setCachedSession,
} from "@/lib/eventQueue";
import { shouldSuppressHiderSave } from "@/lib/hiderSaveSuppress";
import { shouldSuppressPlanningModeSave } from "@/lib/planningModeSaveSuppress";
import { questionConflicts } from "@/lib/questionConflicts";
import {
  becomeSpectator,
  cacheSessionRole,
  discardSessionEdits,
  executeHiderPatch,
  saveHiderModeToServer,
  savePlanningModeToServer,
  saveQuestionsDebounced,
  saveQuestionsToServer,
} from "@/lib/sessionState";
import {
  SESSION_ROLE_CHANGED_EVENT,
  SESSION_STREAM_RECONNECTED_EVENT,
  startSSE,
  stopSSE,
} from "@/lib/sseManager";
import { flushPendingEvents } from "@/lib/syncManager";
import type { Questions } from "@/maps/schema";

import { FakeEventSource, stubStorage } from "./helpers/browserFakes";
import { keep, session, stroke } from "./helpers/sessionFixtures";

const store = stubStorage();
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);
vi.stubGlobal("EventSource", FakeEventSource);
vi.stubGlobal("window", new EventTarget());

const SID = "spectated-session";
const USER = "user-1";

const queueStroke = (sessionId: string, clientUuid: string) =>
  enqueueEvent({
    sessionId,
    type: "stroke.create",
    payloadJson: stroke(clientUuid),
    clientUuid: `stroke-create-${clientUuid}`,
    clientCreatedAt: Date.now(),
  });
// The active session, played as `role`.
const as = (role: "viewer" | "member", sessionId = SID) => {
  activeSessionId.set(sessionId);
  activeSessionRole.set(role);
};

let sequence = 0;
const serverEvent = (type: string, payloadJson: unknown) => {
  const event = {
    id: `ev-${++sequence}`,
    sequence,
    sessionId: SID,
    userId: "other-user",
    type,
    payloadJson,
    clientUuid: `ev-uuid-${sequence}`,
    clientCreatedAt: "2025-01-01T00:00:00.000Z",
    serverReceivedAt: "2025-01-01T00:00:00.000Z",
  } as EventRecord;
  FakeEventSource.last?.onmessage?.({ data: JSON.stringify(event) });
};
// The details of the window events named.
const heard = (name: string) => {
  const details: unknown[] = [];
  window.addEventListener(name, (event) => details.push((event as CustomEvent).detail));
  return details;
};

beforeEach(() => {
  store.clear();
  mockFetch.mockReset();
  mockFetch.mockResolvedValue(new Response(null, { status: 200 }));
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  strokes.set([]);
});

afterEach(() => {
  stopSSE();
  sequence = 0;
  activeSessionRole.set(null);
  activeSessionId.set("");
  verifiedUserId.set(null);
  hiderMode.set(false);
  planningModeEnabled.set(false);
  questions.set([] as Questions);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("sessionReadOnly is true only while the active session's role is viewer", () => {
  as("member");
  expect(sessionReadOnly.get()).toBe(false);
  activeSessionRole.set("viewer");
  expect(sessionReadOnly.get()).toBe(true);
  activeSessionRole.set("creator");
  expect(sessionReadOnly.get()).toBe(false);
});

test("a spectator's edits of every kind are neither queued, sent nor shown", async () => {
  as("viewer");
  queueStroke(SID, "s1");
  addStroke(stroke("s1"));
  saveQuestionsDebounced(SID, [] as Questions);
  saveHiderModeToServer(SID, { latitude: 1, longitude: 2 });
  savePlanningModeToServer(SID, true);
  await vi.advanceTimersByTimeAsync(1_000);
  await saveQuestionsToServer(SID, [] as Questions);
  await executeHiderPatch(SID, false);
  await saveStrokeToServer(SID, stroke("s1"));
  await deleteStrokeFromServer(SID, "s1");
  expect(getPendingEvents(SID)).toEqual([]);
  expect(mockFetch).not.toHaveBeenCalled();
  expect(strokes.get()).toEqual([]);
  expect(() => addQuestion({ id: "radius", data: {} })).toThrow("Spectators can't add questions");
  // Edits to another session still are.
  queueStroke("played-session", "s1");
  expect(getPendingEvents("played-session")).toHaveLength(1);
});

describe("edits queued before spectating", () => {
  test("aren't flushed", async () => {
    as("member");
    queueStroke(SID, "s1");
    expect(getPendingEvents(SID)).toHaveLength(1);
    activeSessionRole.set("viewer");
    await flushPendingEvents(SID);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  test("are discarded, so they aren't replayed onto the board", () => {
    as("member");
    queueStroke(SID, "s1");
    as("viewer");
    discardSessionEdits(SID);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(applyUnsyncedEvents(SID, { strokes: [], questions: [] }).strokes).toEqual([]);
  });

  test("waiting in a debounce are dropped too", async () => {
    as("member");
    saveQuestionsDebounced(SID, [] as Questions);
    as("viewer");
    discardSessionEdits(SID);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe("the stream", () => {
  test("passes participant.role-changed on to the board with the streamed session's id", () => {
    const roles = heard(SESSION_ROLE_CHANGED_EVENT);
    startSSE(SID);
    // Live only, so it isn't held back while missed events are fetched.
    FakeEventSource.last?.onmessage?.({
      data: JSON.stringify({
        type: "participant.role-changed",
        payloadJson: { userId: "u1", role: "viewer" },
      }),
    });
    expect(roles).toEqual([{ sessionId: SID, userId: "u1", role: "viewer" }]);
  });

  test("passes reconnecting on to the board, the first open too", () => {
    const opens = heard(SESSION_STREAM_RECONNECTED_EVENT);
    startSSE(SID);
    FakeEventSource.last?.onopen?.(new Event("open"));
    expect(opens).toEqual([{ sessionId: SID }]);
    FakeEventSource.last?.onopen?.(new Event("open"));
    expect(opens).toEqual([{ sessionId: SID }, { sessionId: SID }]);
  });
});

describe("hider and planning updates from the server", () => {
  test("leave a spectator's hidden hider alone, and suppress nothing", () => {
    as("viewer");
    startSSE(SID);
    serverEvent("hider.update", { hiderLat: null, hiderLng: null });
    serverEvent("hider.update", { hiderLat: null, hiderLng: null });
    expect(hiderMode.get()).toBe(false);

    // Made a player again: their first moves are saved.
    activeSessionRole.set("member");
    expect(shouldSuppressHiderSave({ latitude: 1, longitude: 2 })).toBe(false);
    expect(shouldSuppressHiderSave(false)).toBe(false);
  });

  test("that change nothing don't swallow the next move", () => {
    as("member");
    startSSE(SID);
    // The hider is already hidden: the save effect doesn't run.
    serverEvent("hider.update", { hiderLat: null, hiderLng: null });
    expect(shouldSuppressHiderSave({ latitude: 1, longitude: 2 })).toBe(false);
    expect(shouldSuppressHiderSave(false)).toBe(false);
  });

  test("aren't saved back when they change the board", () => {
    as("member");
    startSSE(SID);
    serverEvent("hider.update", { hiderLat: 1, hiderLng: 2 });
    serverEvent("planning.toggle", { planningModeEnabled: true });
    expect(shouldSuppressHiderSave(hiderMode.get())).toBe(true);
    expect(shouldSuppressPlanningModeSave(true)).toBe(true);
    // Only once: the next change is the user's.
    expect(shouldSuppressHiderSave(false)).toBe(false);
    expect(shouldSuppressPlanningModeSave(false)).toBe(false);
  });

  test("that echo planning mode don't swallow the next toggle", () => {
    as("member");
    planningModeEnabled.set(true);
    startSSE(SID);
    serverEvent("planning.toggle", { planningModeEnabled: true });
    expect(shouldSuppressPlanningModeSave(false)).toBe(false);
    expect(shouldSuppressPlanningModeSave(true)).toBe(false);
  });

  test("are forgotten when another session loads", () => {
    as("member");
    hiderMode.set({ latitude: 1, longitude: 2 });
    startSSE(SID);
    serverEvent("hider.update", { hiderLat: null, hiderLng: null });
    serverEvent("planning.toggle", { planningModeEnabled: true });

    // Switching sessions stops the stream before the board changes.
    stopSSE();
    expect(shouldSuppressHiderSave(false)).toBe(false);
    expect(shouldSuppressPlanningModeSave(true)).toBe(false);
  });
});

describe("becoming a spectator", () => {
  // A player's board, with an edit that hasn't reached the server yet.
  const playWithCache = () => {
    verifiedUserId.set(USER);
    as("member");
    keep(SID, { userId: USER, role: "member", strokes: [stroke("from-server")] });
    queueStroke(SID, "unsent");
    strokes.set([stroke("from-server"), stroke("unsent")]);
  };
  // A question conflict held for this account to decide.
  const holdConflict = () => {
    const q = { id: "radius", key: 0.5 };
    const conflict = { key: 0.5, kind: "both-changed", mine: q, theirs: q, base: q };
    const at = { baseSequence: 1, theirsSequence: 2, detectedAt: 0 };
    localStorage.setItem(conflictsKey(SID), JSON.stringify([{ ...conflict, ...at }]));
    // Shown to a player; the atom follows the account and session.
    activeSessionId.set("");
    activeSessionId.set(SID);
  };

  test("makes the board read-only, showing the cached server state without unsent edits", () => {
    playWithCache();
    becomeSpectator(SID);
    expect(sessionReadOnly.get()).toBe(true);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(strokes.get().map((feature) => feature.properties.clientUuid)).toEqual(["from-server"]);
    // Remembered in the cache, so an offline start is read-only.
    expect(getCachedSession(SID)?.role).toBe("viewer");
    expect(getCachedSession(SID)?.strokes).toHaveLength(1);
  });

  test("keeps the session's details for an offline restore without the hider", () => {
    playWithCache();
    const kept = session(SID, { role: "member", hiderLat: 47.37, hiderLng: 8.54 });
    setCachedSession({ ...getCachedSession(SID)!, session: kept });
    becomeSpectator(SID);
    expect(getCachedSession(SID)?.session).toEqual({
      ...kept,
      role: "viewer",
      hiderLat: null,
      hiderLng: null,
    });
  });

  test("drops the question conflicts held for a decision, and shows none", () => {
    playWithCache();
    holdConflict();
    expect(questionConflicts.get()).toHaveLength(1);
    becomeSpectator(SID);
    expect(localStorage.getItem(conflictsKey(SID))).toBeNull();
    expect(questionConflicts.get()).toEqual([]);
  });

  test("hides conflicts still stored while the board is read-only", () => {
    playWithCache();
    activeSessionRole.set("viewer");
    holdConflict();
    expect(questionConflicts.get()).toEqual([]);
    // Another tab, say, wrote them: still none for the spectator.
    expect(localStorage.getItem(conflictsKey(SID))).not.toBeNull();
  });

  test("doesn't show another account's cached copy", () => {
    playWithCache();
    verifiedUserId.set("someone-else");
    becomeSpectator(SID);
    expect(strokes.get()).toHaveLength(2);
    expect(getPendingEvents(SID)).toEqual([]);
    // Nor marks it as a spectator's: the other account may play.
    expect(getCachedSession(SID)?.role).toBe("member");
  });
});

describe("the cached role", () => {
  beforeEach(() => verifiedUserId.set(USER));

  test("follows the server's, so a player made one again keeps their offline edits", () => {
    keep(SID, { userId: USER, role: "viewer", strokes: [stroke("from-server")] });
    cacheSessionRole(SID, "member");
    expect(getCachedSession(SID)?.role).toBe("member");
    expect(getCachedSession(SID)?.strokes).toHaveLength(1);
  });

  test("is written to the kept session's details too", () => {
    const kept = session(SID, { role: "member", hiderLat: 47.37, hiderLng: 8.54 });
    keep(SID, { userId: USER, role: "member", session: kept });
    cacheSessionRole(SID, "viewer");
    expect(getCachedSession(SID)).toMatchObject({
      role: "viewer",
      session: { role: "viewer", hiderLat: null, hiderLng: null },
    });
  });

  test("isn't written to another account's cached copy, nor without one", () => {
    keep(SID, { userId: "account-a", role: "member" });
    cacheSessionRole(SID, "viewer");
    expect(getCachedSession(SID)?.role).toBe("member");
    cacheSessionRole("not-cached", "member");
    expect(getCachedSession("not-cached")).toBeNull();
  });
});
