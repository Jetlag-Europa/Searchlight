// Sending the queue: retries, edits the server refuses, requests that never answer, and saves
// that race each other.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { EventType } from "@/lib/eventQueue";
import type { Questions } from "@/maps/schema";

import { hangs, memoryStorage, status, stubPage } from "./helpers/browserFakes";
import { edit, snapshot, stroke } from "./helpers/sessionFixtures";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", memoryStorage(store, { plain: true }));
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);
// Node's navigator, without onLine: a failed send also says the device is offline.
const { page } = stubPage(null);
const toastError = vi.hoisted(() => vi.fn());
vi.mock("react-toastify", () => ({ toast: { error: toastError } }));

import {
  clearStrokeTombstones,
  deleteStrokeFromServer,
  isStrokeTombstoned,
  saveStrokeToServer,
} from "@/annotations/storage/serverStore";
import { activeSessionId } from "@/lib/activeSession";
import { syncStatus } from "@/lib/context";
import {
  enqueueEvent,
  getCachedSession,
  getPendingEvents,
  markEventSynced,
  setCachedSession,
} from "@/lib/eventQueue";
import { handleRejectedEdits, RELOAD_DELAY_MS } from "@/lib/rejectedEdits";
import {
  executeHiderPatch,
  executePlanningPatch,
  flushHiderSave,
  flushPlanningModeSave,
  flushQuestionSave,
  hasPendingHiderSave,
  hasPendingPlanningModeSave,
  saveHiderModeToServer,
  savePlanningModeToServer,
  saveQuestionsDebounced,
  saveQuestionsToServer,
} from "@/lib/sessionState";
import {
  classifySendFailure,
  flushPendingEvents,
  onEventRejected,
  sendPendingEvent,
  startSyncManager,
  stopSyncManager,
} from "@/lib/syncManager";

import { notTheSession, routeNotFound, sessionNotFound } from "./apiResponses";

const SID = "retry-session";
const ok = () => status(200);
const hider = () => executeHiderPatch(SID, { latitude: 1, longitude: 2 });
const queue = (type: EventType, payloadJson = {}) =>
  enqueueEvent(edit(SID, type, payloadJson, `${type}-offline`));
const body = (call: number) => JSON.parse(mockFetch.mock.calls[call][1].body as string);
// Questions with only what these tests look at.
const list = (...items: object[]) => items as unknown as Questions;
const radius = list({ id: "radius", key: 1, data: {} });
async function expectFetches(ms: number, n: number) {
  await vi.advanceTimersByTimeAsync(ms);
  expect(mockFetch).toHaveBeenCalledTimes(n);
}

beforeEach(() => {
  store.clear();
  mockFetch.mockReset();
  clearStrokeTombstones();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("with the sync manager running", () => {
  const rejected = vi.fn();
  let unlisten: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    activeSessionId.set(SID);
    startSyncManager();
    rejected.mockReset();
    unlisten = onEventRejected(rejected);
  });
  afterEach(() => {
    unlisten();
    stopSyncManager();
    activeSessionId.set("");
    vi.useRealTimers();
  });

  test("retries a failed edit with doubling delays, capped at 30 seconds, until it syncs", async () => {
    mockFetch.mockResolvedValue(status(503));
    await expect(hider()).rejects.toThrow();
    expect(getPendingEvents(SID)[0].status).toBe("failed");
    // 1 + 2 + 4 + 8 + 16 seconds, then every 30.
    for (const [ms, n] of [
      [999, 1],
      [1, 2],
      [1999, 2],
      [1, 3],
      [28_000, 6],
      [29_999, 6],
      [1, 7],
    ])
      await expectFetches(ms, n);
    mockFetch.mockResolvedValue(ok());
    await expectFetches(30_000, 8);
    expect(getPendingEvents(SID)).toEqual([]);
    await expectFetches(120_000, 8);
  });

  test("stops retrying once another session becomes active, and retries its leftovers when it is again", async () => {
    mockFetch.mockResolvedValue(status(503));
    await expect(hider()).rejects.toThrow();
    activeSessionId.set("other-session");
    await expectFetches(120_000, 1);
    expect(getPendingEvents(SID)[0].status).toBe("failed");

    mockFetch.mockResolvedValue(ok());
    activeSessionId.set(SID);
    await expectFetches(1000, 2);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  test("flushes without waiting out the backoff when the tab is shown", async () => {
    mockFetch.mockResolvedValueOnce(status(503)).mockResolvedValue(ok());
    await expect(hider()).rejects.toThrow();
    page.dispatchEvent(new Event("visibilitychange"));
    await expectFetches(0, 2);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  test("treats a 4xx but 401, 408 and 429 as permanent", () => {
    for (const s of [400, 409, 413, 422]) expect(classifySendFailure(s, false)).toBe("rejected");
    // Only the API's own 403/404 for the session says it is unavailable.
    for (const s of [403, 404]) {
      expect(classifySendFailure(s, true)).toBe("unavailable");
      expect(classifySendFailure(s, false)).toBe("retry");
    }
    for (const s of [undefined, 401, 408, 429, 500, 502, 503])
      expect(classifySendFailure(s, false)).toBe("retry");
  });

  test.each([
    ["an edit", 400, "hider.update", hider],
    ["an edit", 413, "hider.update", hider],
    ["a stroke", 409, "stroke.create", () => saveStrokeToServer(SID, stroke("stroke-1"))],
  ])("drops %s answered %i, reports it and stops retrying", async (_, code, type, save) => {
    mockFetch.mockResolvedValue(status(code));
    await expect(save()).rejects.toThrow();
    expect(getPendingEvents(SID)).toEqual([]);
    expect(rejected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type }),
      code,
      "rejected",
    );
    if (type === "hider.update") expect(syncStatus.get()).toBe("synced");
    await expectFetches(120_000, 1);
  });

  test.each([
    ["401", () => Promise.resolve(status(401))],
    ["429", () => Promise.resolve(status(429))],
    ["500", () => Promise.resolve(status(500))],
    ["a network error", () => Promise.reject(new TypeError("offline"))],
    ...notTheSession.map(([name, answer]): [string, () => Promise<Response>] => [
      name,
      async () => answer(),
    ]),
  ])("keeps an edit that failed with %s and retries it, unreported", async (_, fail) => {
    mockFetch.mockImplementationOnce(fail).mockResolvedValue(ok());
    await expect(hider()).rejects.toThrow();
    expect(getPendingEvents(SID)[0].status).toBe("failed");
    expect(syncStatus.get()).toBe("offline");
    await expectFetches(1000, 2);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(rejected).not.toHaveBeenCalled();
  });

  test("keeps an edit to a session that is gone, and reports it; erasing a stroke there is done", async () => {
    mockFetch.mockImplementation(async () => sessionNotFound());
    await expect(hider()).rejects.toThrow();
    expect(getPendingEvents(SID)[0].status).toBe("failed");
    expect(rejected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "hider.update" }),
      404,
      "unavailable",
    );
    // Its session is gone, so the stroke is too: nothing left to erase.
    store.clear();
    rejected.mockReset();
    await deleteStrokeFromServer(SID, "stroke-1");
    expect(getPendingEvents(SID)).toEqual([]);
    expect(rejected).not.toHaveBeenCalled();
  });

  test.each(notTheSession)(
    "keeps erasing a stroke answered with %s: retried, and kept by a flush",
    async (_, notFound) => {
      mockFetch.mockImplementationOnce(async () => notFound()).mockResolvedValue(ok());
      await expect(deleteStrokeFromServer(SID, "stroke-1")).rejects.toThrow();
      const failedErase = [expect.objectContaining({ type: "stroke.delete", status: "failed" })];
      expect(getPendingEvents(SID)).toEqual(failedErase);
      await expectFetches(1000, 2);
      expect(getPendingEvents(SID)).toEqual([]);

      activeSessionId.set("other-session");
      queue("stroke.delete", { clientUuid: "stroke-1" });
      mockFetch.mockImplementation(async () => notFound());
      await flushPendingEvents(SID);
      expect(getPendingEvents(SID)).toEqual(failedErase);
      expect(rejected).not.toHaveBeenCalled();
    },
  );

  test.each([...notTheSession, ["a 502", () => status(502)] as [string, () => Response]])(
    "a flush stops at an edit answered with %s, keeping it",
    async (_, answer) => {
      activeSessionId.set("other-session");
      queue("hider.update");
      queue("planning.toggle");
      mockFetch.mockImplementation(async () => answer());
      await flushPendingEvents(SID);
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(getPendingEvents(SID)).toHaveLength(2);
      expect(rejected).not.toHaveBeenCalled();
    },
  );

  test("a flush goes on to the edits queued after a rejected one", async () => {
    activeSessionId.set("other-session");
    queue("questions.replace", { replacementId: "r1", questions: [] });
    queue("hider.update");
    queue("planning.toggle");
    mockFetch.mockResolvedValueOnce(status(413)).mockResolvedValue(ok());
    await flushPendingEvents(SID);
    expect(mockFetch).toHaveBeenCalledTimes(3);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(rejected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ type: "questions.replace" }),
      413,
      "rejected",
    );
  });

  test("a rejected snapshot a newer one replaced in flight is not reported", async () => {
    let respond: (res: Response) => void = () => {};
    mockFetch
      .mockReturnValueOnce(new Promise((resolve) => (respond = resolve)))
      .mockResolvedValue(ok());
    const first = saveQuestionsToServer(SID, []);
    await vi.advanceTimersByTimeAsync(0);
    const second = saveQuestionsToServer(SID, []);
    respond(status(413));
    await expect(first).rejects.toThrow();
    await second;
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(rejected).not.toHaveBeenCalled();
    expect(getPendingEvents(SID)).toEqual([]);
  });

  // A request on mobile data that died without a reset never answers: it must
  // not hold up the session's later saves (audit SYNC-06).
  describe("a request that never answers", () => {
    const TIMEOUT_MS = 45_000;
    // Headers that come, and a body that never ends until aborted.
    const bodyHangs = (code: number) => (_url: string, init?: RequestInit) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener("abort", () => controller.error(init.signal!.reason));
            },
          }),
          { status: code, headers: { "Content-Type": "application/json" } },
        ),
      );
    // Made from the server's list at 3: a refusal may say it moved on.
    const keptAt3 = () =>
      setCachedSession(
        snapshot(SID, { serverQuestions: { sequence: 3, questions: [] }, lastSequence: 3 }),
      );

    // Not taken as saved without its sequence: still queued.
    test.each([
      ["never answers", hangs],
      ["answers 200 but its body is cut off", bodyHangs(200)],
    ])("sends a question list that %s again under its own id", async (_, first) => {
      mockFetch
        .mockImplementationOnce(first)
        .mockResolvedValue(Response.json({ sequence: 1, duplicate: true }));
      const save = saveQuestionsToServer(SID, radius);
      save.catch(() => {});
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      await expect(save).rejects.toThrow();
      expect(getPendingEvents(SID)).toHaveLength(1);
      // The usual retry.
      await expectFetches(1_000, 2);
      expect(body(1).replacementId).toBe(body(0).replacementId);
      expect(getPendingEvents(SID)).toEqual([]);
    });

    test("keeps a list whose refusal never finishes arriving, to merge later", async () => {
      keptAt3();
      mockFetch.mockImplementationOnce(bodyHangs(409));
      const save = saveQuestionsToServer(SID, radius);
      save.catch(() => {});
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      await expect(save).rejects.toThrow();
      // Not refused for good: queued, to be sent again.
      expect(getPendingEvents(SID)).toMatchObject([{ status: "failed" }]);
    });

    test("gives each request of a merged save its own time", async () => {
      keptAt3();
      // Each answer takes 40 seconds: refused, the server's list, saved.
      const slow = (res: () => Response) => (_url: string, init?: RequestInit) =>
        new Promise<Response>((resolve, reject) => {
          const timer = setTimeout(() => resolve(res()), 40_000);
          init?.signal?.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(init.signal!.reason);
          });
        });
      mockFetch
        .mockImplementationOnce(
          slow(() => Response.json({ code: "QUESTIONS_CHANGED" }, { status: 409 })),
        )
        .mockImplementationOnce(slow(() => Response.json({ sequence: 4, questions: [] })))
        .mockImplementationOnce(slow(() => Response.json({ sequence: 5 })));
      const save = saveQuestionsToServer(SID, radius);
      await vi.advanceTimersByTimeAsync(120_000);
      await save;
      expect(mockFetch).toHaveBeenCalledTimes(3);
      expect(getPendingEvents(SID)).toEqual([]);
    });

    test("doesn't hold up erasing a stroke whose drawing never answered", async () => {
      mockFetch.mockImplementationOnce(hangs).mockResolvedValue(ok());
      saveStrokeToServer(SID, stroke("stroke-1")).catch(() => {});
      const erased = deleteStrokeFromServer(SID, "stroke-1");
      await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
      await erased;
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[1][1].method).toBe("DELETE");
    });
  });
});

describe("rejected edits", () => {
  const reload = vi.fn();
  const confirmUnavailable = vi.fn();
  let loading = false;
  let stop: () => void;
  const strokes = (count: number) => {
    for (let i = 0; i < count; i++)
      enqueueEvent(
        edit(SID, "stroke.create", { properties: { clientUuid: `s${i}` } }, `stroke-create-s${i}`),
      );
  };
  async function flushAnswering(answer: () => Response) {
    mockFetch.mockImplementation(async () => answer());
    await flushPendingEvents(SID);
    await vi.advanceTimersByTimeAsync(RELOAD_DELAY_MS);
  }
  beforeEach(() => {
    for (const fn of [toastError, reload, confirmUnavailable]) fn.mockReset();
    loading = false;
    vi.useFakeTimers();
    activeSessionId.set(SID);
    stop = handleRejectedEdits({ isLoading: () => loading, reload, confirmUnavailable });
  });
  afterEach(() => {
    stop();
    activeSessionId.set("");
    vi.useRealTimers();
  });

  test("many refused edits share one toast and one reload", async () => {
    strokes(20);
    mockFetch.mockImplementation(async () => status(400));
    await flushPendingEvents(SID);
    expect(mockFetch).toHaveBeenCalledTimes(20);
    // react-toastify shows one toast per toastId.
    expect(new Set(toastError.mock.calls.map(([, opts]) => opts.toastId))).toEqual(
      new Set(["rejected-stroke.create"]),
    );
    expect(toastError.mock.calls[0][0]).toBe(
      "A drawing couldn't be saved (error 400), so the board shows what's saved instead.",
    );
    expect(reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(RELOAD_DELAY_MS);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(confirmUnavailable).not.toHaveBeenCalled();
  });

  test("a session load in progress isn't loaded again", async () => {
    loading = true;
    strokes(1);
    await flushAnswering(() => status(413));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  test.each([
    ["another session's refused edits", "other-session", () => status(400)],
    // A build the PWA cached, or a rolled-back API, without that route.
    [
      "a 404 for a route the API doesn't have",
      SID,
      () => routeNotFound("POST", `/sessions/${SID}/strokes`),
    ],
  ])("%s say, reload and ask nothing", async (_, active, answer) => {
    activeSessionId.set(active);
    strokes(1);
    await flushAnswering(answer);
    expect(toastError).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(confirmUnavailable).not.toHaveBeenCalled();
  });

  test("a 403/404 only asks the server once whether the session is gone", async () => {
    strokes(3);
    await flushAnswering(sessionNotFound);
    expect(toastError).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    expect(confirmUnavailable).toHaveBeenCalledExactlyOnceWith(SID);
  });
});

// Saves of one field in a row: the newest wins, and a replay never sends an older one after it.
describe.each([
  {
    name: "questions",
    save: (id: string, v: number) => saveQuestionsToServer(id, list({ id: `q-${v}` })),
    debounce: (id: string, v: number) => saveQuestionsDebounced(id, list({ id: `q-${v}` })),
    flush: (id: string) => flushQuestionSave(id, true),
    payload: (v: number) => ({ questions: [{ payloadJson: { id: `q-${v}` } }] }),
  },
  {
    name: "hider",
    save: (id: string, v: number) => executeHiderPatch(id, { latitude: v, longitude: v }),
    debounce: (id: string, v: number) => saveHiderModeToServer(id, { latitude: v, longitude: v }),
    flush: (id: string, v: number) => flushHiderSave(id, { latitude: v, longitude: v }, true),
    payload: (v: number) => ({ hiderLat: v, hiderLng: v }),
  },
  {
    name: "planning",
    save: (id: string, v: number) => executePlanningPatch(id, v > 1),
    debounce: (id: string, v: number) => savePlanningModeToServer(id, v > 1),
    flush: (id: string, v: number) => flushPlanningModeSave(id, v > 1, true),
    payload: (v: number) => ({ planningModeEnabled: v > 1 }),
  },
])("$name saves racing each other", (field) => {
  // The first request waits for release(); later ones answer 200 at once.
  function firstHangs() {
    const first = Promise.withResolvers<Response>();
    const sent: RequestInit[] = [];
    mockFetch.mockImplementation((_url: string, init: RequestInit) => {
      sent.push(init);
      return sent.length === 1 ? first.promise : Promise.resolve(ok());
    });
    return {
      sent,
      bodies: () => sent.map((s) => JSON.parse(s.body as string)),
      release: () => first.resolve(ok()),
    };
  }

  test("persists the latest save while an older request is pending and shares replay dispatch", async () => {
    const sid = `slow-${field.name}`;
    const { bodies, release } = firstHangs();
    const saves = [
      field.save(sid, 1),
      field.save(sid, 2),
      field.save(sid, 3),
      flushPendingEvents(sid),
    ];
    expect(bodies()).toHaveLength(1);
    const durable = JSON.parse(store.get(`taibled-pending-${sid}`)!);
    expect(durable).toMatchObject([{ payloadJson: field.payload(3) }]);
    release();
    await Promise.all(saves);
    expect(bodies()).toMatchObject([{}, field.payload(3)]);
    expect(getPendingEvents(sid)).toEqual([]);
  });

  test("debounce and unload persist a newer edit without overtaking a slow request", async () => {
    const sid = `unload-${field.name}`;
    const { sent, release } = firstHangs();
    const oldSave = field.save(sid, 1);
    field.debounce(sid, 2);
    const unload = field.flush(sid, 2);
    expect(sent).toHaveLength(1);
    expect(getPendingEvents(sid)[0].payloadJson).toMatchObject(field.payload(2));
    release();
    await oldSave;
    await unload;
    await flushPendingEvents(sid);
    expect(sent).toHaveLength(2);
    expect(sent[1].keepalive).toBe(true);
    expect(JSON.parse(sent[1].body as string)).toMatchObject(field.payload(2));
    expect(getPendingEvents(sid)).toEqual([]);
  });

  test.each(["rejection", "lost acknowledgement"])(
    "a newer success cannot be rolled back by replay after %s",
    async (failure) => {
      const sid = `superseded-${field.name}-${failure}`;
      let serverValue: unknown;
      const bodies: unknown[] = [];
      mockFetch.mockImplementation(async (_url: string, init: RequestInit) => {
        const sent = JSON.parse(init.body as string);
        bodies.push(sent);
        if (bodies.length === 1 && failure === "rejection") return status(500);
        serverValue = sent;
        if (bodies.length === 1) throw new TypeError("connection lost after commit");
        return ok();
      });
      await expect(field.save(sid, 1)).rejects.toThrow();
      expect(getPendingEvents(sid)[0].status).toBe("failed");
      await field.save(sid, 2);
      await flushPendingEvents(sid);
      expect(serverValue).toMatchObject(field.payload(2));
      expect(bodies).toHaveLength(2);
      expect(getPendingEvents(sid)).toEqual([]);
    },
  );

  test("a lost acknowledgement retains the exact durable operation for a shared retry", async () => {
    const sid = `uncertain-${field.name}`;
    const bodies: unknown[] = [];
    mockFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      if (bodies.length === 1) throw new TypeError("response lost");
      return ok();
    });
    await expect(field.save(sid, 2)).rejects.toThrow();
    const [pending] = getPendingEvents(sid);
    expect(pending.payloadJson).toMatchObject(field.payload(2));
    await Promise.all([flushPendingEvents(sid), flushPendingEvents(sid)]);
    expect(bodies).toEqual([pending.payloadJson, pending.payloadJson]);
    expect(getPendingEvents(sid)).toEqual([]);
  });
});

describe("session sync race conditions", () => {
  test("a PUT acknowledged after its echo leaves newer cached questions alone", async () => {
    const sid = "sess-late-ack";
    const [theirs] = list({ id: "radius", key: 2, data: {} });
    let acknowledge!: () => void;
    mockFetch.mockImplementation(
      () =>
        new Promise(
          (resolve) => (acknowledge = () => resolve({ ok: true, json: async () => ({}) })),
        ),
    );
    const event = enqueueEvent(
      edit(sid, "questions.replace", {
        replacementId: "r-ours",
        questions: [{ clientUuid: "q-ours", ordinal: 0, payloadJson: radius[0] }],
      }),
    );
    const sent = sendPendingEvent(event);
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
    // The echo marks ours synced, then another player's replace is cached
    // at a later sequence, all before our PUT's response arrives.
    markEventSynced(sid, event.localId);
    setCachedSession(snapshot(sid, { questions: [theirs], lastSequence: 2 }));
    acknowledge();
    await sent;
    expect(getCachedSession(sid)).toMatchObject({ questions: [theirs], lastSequence: 2 });
  });

  test("rapid question saves serialize and end in the latest list, sent and kept", async () => {
    const sid = "sess-q-race";
    const puts: Array<{ questions: Array<{ payloadJson: { id: string } }> }> = [];
    mockFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      puts.push(JSON.parse(init.body as string));
      return { ok: true, json: async () => ({}) };
    });
    await Promise.all([1, 2, 3].map((v) => saveQuestionsToServer(sid, list({ id: `q${v}` }))));
    // The first save goes out with q1; the two after it coalesce into q3.
    expect(puts.at(-1)!.questions[0].payloadJson.id).toBe("q3");
    expect(getCachedSession(sid)?.questions[0].id).toBe("q3");
  });

  test("create/delete same stroke serializes: DELETE awaits in-flight CREATE and keeps tombstone", async () => {
    const order: string[] = [];
    const created = Promise.withResolvers<void>();
    mockFetch.mockImplementation(async (_url: string, init: RequestInit) => {
      order.push(init.method!);
      if (init.method === "POST") {
        await created.promise;
        order.push("POST done");
      }
      return { ok: true, json: async () => ({}) };
    });
    const saved = saveStrokeToServer("sess-stroke-race", stroke("race-1"));
    const deleted = deleteStrokeFromServer("sess-stroke-race", "race-1");
    expect(order).toEqual(["POST"]);
    expect(isStrokeTombstoned("race-1")).toBe(true);
    created.resolve();
    await Promise.all([saved, deleted]);
    expect(order).toEqual(["POST", "POST done", "DELETE"]);
  });

  test("only a queued hider edit holds back the stream's update, for its own session only", () => {
    // Flushing with no save waiting in the debounce sends and queues nothing.
    flushHiderSave("session-a", { latitude: 1, longitude: 2 });
    flushPlanningModeSave("session-a", true);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(getPendingEvents("session-a")).toEqual([]);
    expect(hasPendingHiderSave("session-a")).toBe(false);
    expect(hasPendingPlanningModeSave("session-a")).toBe(false);
    enqueueEvent(edit("session-a", "hider.update", { hiderLat: 1, hiderLng: 2 }));
    expect(hasPendingHiderSave("session-a")).toBe(true);
    expect(hasPendingHiderSave("session-b")).toBe(false);
  });
});
