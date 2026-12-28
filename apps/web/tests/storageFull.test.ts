// Browser storage too full to queue an edit: the player is told, with
// Retry, and the edit isn't lost meanwhile. From the 2026-11-03 release audit
// (sync-engine-opus S1, SYNC-07).
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { memoryStorage } from "./helpers/browserFakes";

// localStorage with a quota.
const store = new Map<string, string>();
let capacity = Infinity;
const storage = memoryStorage(store, { quota: () => capacity });
vi.stubGlobal("localStorage", storage);
class MockEventSource {
  static CLOSED = 2;
  static last: MockEventSource | null = null;
  onopen = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror = null;
  readyState = 1;
  close() {}
  constructor() {
    MockEventSource.last = this;
  }
}
vi.stubGlobal("EventSource", MockEventSource);
vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { toast } from "react-toastify";

import { addStroke, strokes } from "@/annotations/hooks/useAnnotationStore";
import { clearStrokeTombstones } from "@/annotations/storage/serverStore";
import type { StrokeFeature } from "@/annotations/types";
import {
  activeSessionId,
  activeSessionRole,
  editingInOtherTab,
  verifiedUserId,
} from "@/lib/activeSession";
import { disabledStations, questions } from "@/lib/context";
import { applyUnsyncedEvents, getPendingEvents, setCachedSession } from "@/lib/eventQueue";
import {
  becomeSpectator,
  cancelPendingDisabledZonesSave,
  cancelPendingQuestionSave,
  hasScheduledQuestionSave,
  saveDisabledZonesDelta,
  saveQuestionsDebounced,
  setDisabledZonesBase,
} from "@/lib/sessionState";
import { startSSE, stopSSE } from "@/lib/sseManager";
import { flushPendingEvents } from "@/lib/syncManager";
import type { Questions } from "@/maps/schema";

const SID = "quota-session";

// One custom-zone-like question with a large polygon.
const bigList = (tag: string, chars: number) =>
  [
    {
      id: "matching",
      key: 0.5,
      data: {
        type: "custom-zone",
        tag,
        geo: Array.from({ length: Math.ceil(chars / 40) }, (_, i) => [i / 7, i / 13]),
      },
    },
  ] as unknown as Questions;
const cacheSession = (sessionId: string, list: Questions, sequence: number) =>
  setCachedSession({
    sessionId,
    userId: "me",
    strokes: [],
    questions: list,
    serverQuestions: { sequence, questions: list },
    lastSyncedAt: 0,
    lastSequence: sequence,
  });

// The toast's own close, as Retry calls it.
const closeToast = vi.fn();
// The Retry button of the toast shown last.
function retryButton() {
  const content = vi.mocked(toast.error).mock.lastCall?.[0] as (p: object) => ReactNode;
  const find = (node: ReactNode): (() => void) | undefined => {
    if (!node || typeof node !== "object") return undefined;
    if (Array.isArray(node)) return node.map(find).find(Boolean);
    const { type, props } = node as ReactElement<{ children?: ReactNode; onClick?: () => void }>;
    return type === "button" && props.children === "Retry" ? props.onClick : find(props.children);
  };
  return find(content({ closeToast }))!;
}

beforeEach(() => {
  store.clear();
  capacity = Infinity;
  closeToast.mockClear();
  mockFetch.mockReset();
  mockFetch.mockRejectedValue(new TypeError("Failed to fetch"));
  vi.useFakeTimers();
  vi.spyOn(toast, "error").mockImplementation(() => "toast");
  vi.spyOn(toast, "dismiss").mockImplementation(() => {});
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  verifiedUserId.set("me");
  activeSessionId.set(SID);
  strokes.set([]);
});
afterEach(() => {
  stopSSE();
  cancelPendingQuestionSave();
  cancelPendingDisabledZonesSave();
  clearStrokeTombstones();
  activeSessionId.set("");
  activeSessionRole.set(null);
  verifiedUserId.set(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an edit the queue has no room for", () => {
  // The board's list is on the server at 5; there is room for one more copy
  // of it, but a queued list keeps its base too. The edit is on the board.
  function editWithNoRoom() {
    cacheSession(SID, bigList("server", 300_000), 5);
    capacity = storage.used() + 450_000;
    const edited = bigList("edited", 300_000);
    questions.set(edited);
    saveQuestionsDebounced(SID, edited);
    vi.advanceTimersByTime(600);
    return edited;
  }

  test("is said, until Retry, and kept on the board waiting, with no timer left behind", () => {
    const edited = editWithNoRoom();
    expect(getPendingEvents(SID)).toHaveLength(0);
    expect(toast.error).toHaveBeenCalledOnce();
    // No close button, no swipe.
    expect(vi.mocked(toast.error).mock.lastCall?.[1]).toMatchObject({
      autoClose: false,
      closeButton: false,
      closeOnClick: false,
      draggable: false,
    });
    expect(vi.getTimerCount()).toBe(0);
    // Still to be saved: another player's list doesn't replace it.
    expect(hasScheduledQuestionSave(SID)).toBe(true);
    startSSE(SID);
    const now = new Date().toISOString();
    const other = {
      id: "e6",
      sessionId: SID,
      userId: "other",
      sequence: 6,
      type: "questions.replace",
      payloadJson: {
        replacementId: "r-other",
        questions: [
          { clientUuid: "c1", ordinal: 0, payloadJson: { id: "radius", key: 0.7, data: {} } },
        ],
      },
      clientUuid: "questions-replace-r-other",
      clientCreatedAt: now,
      serverReceivedAt: now,
    };
    MockEventSource.last!.onmessage!({ data: JSON.stringify(other) } as MessageEvent);
    expect(questions.get()).toBe(edited);
  });

  test("is queued by Retry once there's room, made from what the board was made from", () => {
    editWithNoRoom();
    // Still full: the toast stays, and so does the edit.
    retryButton()();
    expect(closeToast).not.toHaveBeenCalled();
    expect(getPendingEvents(SID)).toHaveLength(0);
    expect(hasScheduledQuestionSave(SID)).toBe(true);

    capacity = Infinity;
    retryButton()();
    expect(closeToast).toHaveBeenCalledOnce();
    expect(getPendingEvents(SID)).toMatchObject([{ payloadJson: { base: { sequence: 5 } } }]);
    expect(hasScheduledQuestionSave(SID)).toBe(false);
  });

  test("Retry acts for the session shown, whichever session the toast was shown for", () => {
    editWithNoRoom();
    // The toast stays as it was shown (react-toastify keeps one per id).
    const retry = retryButton();
    // To another session, whose edit doesn't fit either (the switch dropped
    // this one's), even once other copies are dropped.
    cancelPendingQuestionSave();
    const other = "other-session";
    cacheSession(other, [], 1);
    activeSessionId.set(other);
    capacity = 0;
    saveQuestionsDebounced(other, bigList("other", 1_000));
    vi.advanceTimersByTime(600);
    retry();
    expect(closeToast).not.toHaveBeenCalled();
    expect(hasScheduledQuestionSave(other)).toBe(true);
    capacity = Infinity;
    retry();
    expect(closeToast).toHaveBeenCalledOnce();
    expect(getPendingEvents(other)).toHaveLength(1);
  });

  test("Retry closes once no edit waits: a demotion dropped it", () => {
    editWithNoRoom();
    becomeSpectator(SID);
    retryButton()();
    expect(closeToast).toHaveBeenCalledOnce();
  });

  test("waits on Retry in a tab another one took the session over from", () => {
    editWithNoRoom();
    editingInOtherTab.set(true);
    capacity = Infinity;
    retryButton()();
    // Not taken as saved: nothing was queued.
    expect(closeToast).not.toHaveBeenCalled();
    expect(getPendingEvents(SID)).toHaveLength(0);
    expect(hasScheduledQuestionSave(SID)).toBe(true);
    editingInOtherTab.set(false);
  });

  test("is replaced by the next edit, which is queued once there's room", () => {
    editWithNoRoom();
    capacity = Infinity;
    const next = bigList("next", 1_000);
    saveQuestionsDebounced(SID, next);
    vi.advanceTimersByTime(600);
    expect(getPendingEvents(SID)).toMatchObject([
      { payloadJson: { questions: [{ payloadJson: next[0] }] } },
    ]);
  });
});

test("a drawing the queue has no room for is said", async () => {
  capacity = storage.used();
  addStroke({
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    properties: { tool: "pen", color: "#000000", widthMeters: 3, createdAt: 0, clientUuid: "s1" },
  } as unknown as StrokeFeature);
  await vi.advanceTimersByTimeAsync(0);
  expect(getPendingEvents(SID)).toEqual([]);
  expect(mockFetch).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(
    "This device's storage is full, so your last change wasn't saved.",
    expect.anything(),
  );
});

describe("a disabled zone the queue has no room for", () => {
  const zones = () => [...disabledStations.get()].sort();
  beforeEach(async () => {
    setDisabledZonesBase(SID, ["a"]);
    capacity = storage.used();
    saveDisabledZonesDelta(SID, { disableZoneIds: ["b"], enableZoneIds: [] });
    await vi.advanceTimersByTimeAsync(400);
    // Still on the board, waiting.
    expect(zones()).toEqual(["a", "b"]);
  });

  test("is said, and queued by Retry", () => {
    expect(getPendingEvents(SID)).toEqual([]);
    expect(toast.error).toHaveBeenCalledOnce();
    retryButton()();
    expect(closeToast).not.toHaveBeenCalled();
    capacity = Infinity;
    retryButton()();
    expect(closeToast).toHaveBeenCalledOnce();
    expect(getPendingEvents(SID)).toMatchObject([
      { type: "zones.disabled", payloadJson: { disableZoneIds: ["b"], enableZoneIds: [] } },
    ]);
    expect(zones()).toEqual(["a", "b"]);
  });

  test("leaves the board when a session load drops it", async () => {
    // The session loads again: it shows the server's zones, then drops what
    // wasn't queued (see cancelPendingSaves in SessionManager).
    setDisabledZonesBase(SID, ["a"]);
    cancelPendingDisabledZonesSave();
    // Nothing is left to save it, so the board doesn't show it either.
    expect(disabledStations.get()).toEqual(["a"]);
    capacity = Infinity;
    await vi.advanceTimersByTimeAsync(1000);
    expect(getPendingEvents(SID)).toEqual([]);
  });
});

// Kept for the account this session was kept for: it moves under that
// account's key, copied there first.
describe("a queue from before queues were per account", () => {
  const queued = (localId: string, padding: number) => ({
    localId,
    sessionId: SID,
    type: "stroke.create",
    payloadJson: {
      type: "Feature",
      geometry: {
        type: "LineString",
        coordinates: [
          [0, 0],
          [1, 1],
        ],
      },
      properties: {
        tool: "pen",
        color: "#000000",
        widthMeters: 3,
        createdAt: 0,
        clientUuid: localId,
        padding: "x".repeat(padding),
      },
    },
    clientUuid: `stroke-create-${localId}`,
    clientCreatedAt: 0,
    status: "pending",
    createdAt: 0,
  });
  const keep = (key: string, ...events: ReturnType<typeof queued>[]) =>
    store.set(`taibled-pending-${SID}${key}`, JSON.stringify(events));
  beforeEach(() => {
    setCachedSession({
      sessionId: SID,
      userId: "me",
      strokes: [],
      questions: [],
      lastSyncedAt: 0,
      lastSequence: 0,
    });
  });

  // This account's own queue may be there already, emptied.
  test.each([false, true])(
    "is shown and sent from where it is while there's no room to copy it (own emptied queue: %s)",
    async (emptied) => {
      keep("", queued("before", 100_000));
      if (emptied) keep("~me");
      capacity = storage.used() + 1_000;
      mockFetch.mockResolvedValue(new Response(null, { status: 201 }));
      expect(getPendingEvents(SID).map((e) => e.localId)).toEqual(["before"]);
      expect(applyUnsyncedEvents(SID, { strokes: [], questions: [] }).strokes).toHaveLength(1);
      await flushPendingEvents(SID);
      expect(mockFetch).toHaveBeenCalledOnce();
      expect(getPendingEvents(SID)).toEqual([]);
    },
  );

  test("waits while this account has edits of its own queued and there's no room", () => {
    keep("", queued("before", 60_000));
    keep("~me", queued("own", 10));
    capacity = storage.used() + 1_000;
    expect(getPendingEvents(SID).map((e) => e.localId)).toEqual(["own"]);
  });
});
