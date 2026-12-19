import type { GameSessionSummary } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadStrokesFromServer } from "@/annotations/storage/serverStore";
import { verifiedUserId } from "@/lib/activeSession";
import {
  applyPendingEventsToState,
  applyPendingModes,
  applyUnsyncedEvents,
  CACHE_PREFIX,
  discardSessionData,
  enqueueEvent,
  evictOldCachedSessions,
  getCachedSession,
  getPendingEvents,
  markEventFailed,
  markEventSynced,
  type PendingEvent,
  setCachedSession,
} from "@/lib/eventQueue";
import type { Questions } from "@/maps/schema";

import { memoryStorage, quietConsole, stubPage, usedChars } from "./helpers/browserFakes";
import { edit, q, snapshot, stroke, wire } from "./helpers/sessionFixtures";

vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const store = new Map<string, string>();
let capacity = Infinity;
const storage = memoryStorage(store, { quota: () => capacity });
vi.stubGlobal("localStorage", storage);

const SID = "test-session";
const queueStroke = (clientUuid: string, sessionId = SID) =>
  enqueueEvent(edit(sessionId, "stroke.create", stroke(clientUuid), clientUuid));
const pendingUuids = (sid = SID) => getPendingEvents(sid).map((e) => e.clientUuid);
const keptUuids = (sid = SID) => getCachedSession(sid)?.strokes.map((s) => s.properties.clientUuid);
// setItem failing for the queue's key `times` times, then working again.
function queueWritesFail(times: number) {
  let left = times;
  vi.spyOn(storage, "setItem").mockImplementation((k, v) => {
    if (k.startsWith("taibled-pending-") && left-- > 0) throw new Error("QuotaExceeded");
    store.set(k, v);
  });
}

beforeEach(() => {
  vi.stubGlobal("localStorage", storage);
  store.clear();
  capacity = Infinity;
});
afterEach(() => vi.restoreAllMocks());

describe("the queue", () => {
  test("keeps edits in order, pending, until each is marked synced or failed", () => {
    const [a, b, c] = ["a", "b", "c"].map((id) => queueStroke(id));
    expect(a).toMatchObject({ status: "pending", clientUuid: "a", localId: expect.any(String) });
    expect(pendingUuids()).toEqual(["a", "b", "c"]);
    markEventSynced(SID, a.localId);
    markEventSynced(SID, "nonexistent-local-id");
    markEventFailed(SID, c.localId);
    expect(getPendingEvents(SID)).toEqual([b, { ...c, status: "failed" }]);
  });

  test("replays pending and failed edits on the server's state", () => {
    queueStroke("pending");
    markEventFailed(SID, queueStroke("failed").localId);
    const result = applyUnsyncedEvents(SID, { strokes: [stroke("server")], questions: [] });
    expect(result.strokes.map((s) => s.properties.clientUuid)).toEqual([
      "server",
      "pending",
      "failed",
    ]);
  });
});

describe("applyPendingEventsToState", () => {
  const ev = (type: string, payloadJson: unknown) => ({ type, payloadJson }) as PendingEvent;
  const del = (clientUuid: string) => ev("stroke.delete", { clientUuid });
  test.each([
    ["adds a new stroke", [], [ev("stroke.create", stroke("new"))], ["new"]],
    ["skips a stroke it has", ["dup"], [ev("stroke.create", stroke("dup"))], ["dup"]],
    ["removes the matching stroke", ["del-me", "keep-me"], [del("del-me")], ["keep-me"]],
    ["ignores erasing a stroke it hasn't", ["present"], [del("absent")], ["present"]],
    [
      "applies events in order",
      [],
      [ev("stroke.create", stroke("s1")), del("s1"), ev("stroke.create", stroke("s2"))],
      ["s2"],
    ],
  ])("%s", (_, base, events, expected) => {
    const state = { strokes: base.map(stroke), questions: [] };
    const result = applyPendingEventsToState(state, events);
    expect(result.strokes.map((s) => s.properties.clientUuid)).toEqual(expected);
    // The base is left as it was.
    expect(state.strokes.map((s) => s.properties.clientUuid)).toEqual(base);
  });

  test("questions.replace replaces the list, unwrapping wire entries", () => {
    const plain = [{ id: "q1" }, { id: "q2" }];
    const apply = (questions: unknown[]) =>
      applyPendingEventsToState(
        { strokes: [], questions: [{ id: "old" }] as unknown as Questions },
        [ev("questions.replace", { questions })],
      ).questions;
    expect(apply(plain)).toEqual(plain);
    expect(apply(wire(plain))).toEqual(plain);
  });
});

describe("the kept copy", () => {
  test("round-trips, replaces the previous copy, and is null when there is none", () => {
    expect(getCachedSession(SID)).toBeNull();
    setCachedSession(snapshot(SID, { lastSyncedAt: 1, lastSequence: 1 }));
    const kept = snapshot(SID, { strokes: [stroke("s1")], lastSyncedAt: 12345, lastSequence: 42 });
    setCachedSession(kept);
    expect(getCachedSession(SID)).toMatchObject(kept);
  });

  test("recovers a pre-rename snapshot (no lastSequence) and replays its pending queue", () => {
    // As written before the Searchlight rename: seed the deployed keys directly.
    const { lastSequence: _, ...old } = snapshot(SID, { strokes: [stroke("saved-stroke")] });
    const oldCopy = { ...old, lastServerEventAt: "2025-01-01T00:00:00.000Z" };
    store.set("taibled-cache-test-session", JSON.stringify(oldCopy));
    const pending = { ...edit(SID, "stroke.create", stroke("offline-stroke"), "offline-stroke") };
    const queued = [{ ...pending, localId: "pending-create", status: "pending", createdAt: 1 }];
    store.set("taibled-pending-test-session", JSON.stringify(queued));
    const cached = getCachedSession(SID);
    expect(cached?.lastSequence).toBe(0);
    const restored = applyPendingEventsToState(cached!, getPendingEvents(SID));
    expect(restored.strokes.map((s) => s.properties.clientUuid)).toEqual([
      "saved-stroke",
      "offline-stroke",
    ]);
  });

  test("bounded eviction keeps the newest and sessions with unsynced edits", () => {
    queueStroke("pending-preserve", "session-0");
    for (let i = 0; i < 12; i++)
      setCachedSession(snapshot(`session-${i}`, { lastSyncedAt: 1000 + i, lastSequence: i }));
    // Max is 10: the oldest has pending edits, so the next two go instead.
    const kept = [...Array(12).keys()].filter((i) => getCachedSession(`session-${i}`));
    expect(kept).toEqual([0, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(pendingUuids("session-0")).toEqual(["pending-preserve"]);

    store.clear();
    setCachedSession(snapshot("pending-session", { strokes: [stroke("base")], lastSyncedAt: 1 }));
    queueStroke("offline", "pending-session");
    setCachedSession(snapshot("disposable-session", { lastSyncedAt: 2 }));
    evictOldCachedSessions(1);
    expect(keptUuids("pending-session")).toEqual(["base"]);
    expect(pendingUuids("pending-session")).toEqual(["offline"]);
    expect(getCachedSession("disposable-session")).toBeNull();
  });

  test("a full storage drops other sessions' copies to queue an edit, or throws", () => {
    setCachedSession(snapshot("cached-session-1", { lastSyncedAt: 1, lastSequence: 1 }));
    queueWritesFail(1);
    queueStroke("recovered-event");
    expect(getCachedSession("cached-session-1")).toBeNull();
    expect(pendingUuids()).toEqual(["recovered-event"]);
    // Still full: says so rather than claiming the edit is kept.
    vi.spyOn(storage, "setItem").mockImplementation(() => {
      throw new Error("Disk full");
    });
    expect(() => queueStroke("fail-event")).toThrow("Failed to persist pending event to storage");
  });

  test("protects the current session's copy while retrying its first queued edit", () => {
    setCachedSession(snapshot(SID, { strokes: [stroke("base")], lastSyncedAt: 1 }));
    queueWritesFail(1);
    queueStroke("first-offline-edit");
    expect(keptUuids()).toEqual(["base"]);
    expect(pendingUuids()).toEqual(["first-offline-edit"]);
  });

  describe("session details", () => {
    const session = {
      id: SID,
      gameId: "game",
      gameName: "Game",
      serverId: "server",
      name: "Session",
      visibility: "private",
      role: "creator",
      createdAt: "2026-01-01T00:00:00.000Z",
      hiderLat: 47.37,
      hiderLng: 8.54,
      planningModeEnabled: false,
      disabledZoneIds: [],
      gameRevisionId: "rev",
    } as GameSessionSummary;
    const kept = snapshot(SID, { userId: "u1", lastSyncedAt: 1 });
    const mode = (type: string, payloadJson: unknown) =>
      ({ type, payloadJson, status: "pending" }) as PendingEvent;

    test("are kept with it, unless they belong to another session or lack its game", () => {
      setCachedSession({ ...kept, session });
      expect(getCachedSession(SID)?.session).toEqual(session);
      setCachedSession({ ...kept, session: { ...session, id: "other" } });
      expect(getCachedSession(SID)?.session).toBeUndefined();
      const { gameRevisionId: _, ...withoutRevision } = session;
      store.set(`taibled-cache-${SID}`, JSON.stringify({ ...kept, session: withoutRevision }));
      expect(getCachedSession(SID)).toMatchObject({ session: undefined, userId: "u1" });
    });

    test("give the hider and planning mode, with the latest edits not yet synced on top", () => {
      expect(applyPendingModes(session, [])).toEqual({
        hiderMode: { latitude: 47.37, longitude: 8.54 },
        planningModeEnabled: false,
      });
      expect(
        applyPendingModes({ hiderLat: null, hiderLng: null, planningModeEnabled: true }, []),
      ).toEqual({
        hiderMode: false,
        planningModeEnabled: true,
      });
      const edits = [
        mode("hider.update", { hiderLat: 1, hiderLng: 2 }),
        mode("planning.toggle", { planningModeEnabled: true }),
        mode("hider.update", { hiderLat: 3, hiderLng: 4 }),
      ];
      expect(applyPendingModes(session, edits)).toEqual({
        hiderMode: { latitude: 3, longitude: 4 },
        planningModeEnabled: true,
      });
      const cleared = [
        mode("hider.update", { hiderLat: null, hiderLng: null }),
        mode("planning.toggle", null),
      ];
      expect(applyPendingModes(session, cleared).hiderMode).toBe(false);
    });
  });
});

describe("discardSessionData", () => {
  test("drops the queue and copy of a session that can no longer sync", () => {
    queueStroke("x");
    setCachedSession(snapshot(SID, { lastSyncedAt: 1 }));
    queueStroke("y", "other-session");
    discardSessionData(SID);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(getCachedSession(SID)).toBeNull();
    expect(pendingUuids("other-session")).toEqual(["y"]);
  });

  // Leaving drops only the leaver's unsent edits; a deleted session's can
  // never be sent by anyone. Neither touches another session, even one
  // whose id starts with this one's.
  test.each([
    ["leaving drops this account's", {}, ["u1"]],
    ["deleting drops every account's", { allAccounts: true }, ["u1", "u2"]],
  ])("on a device two accounts share, %s edits for that session only", (_, options, accounts) => {
    const sessions = [SID, `${SID}0`, "other-session"];
    const keys = (account: string, sids = sessions) =>
      sids.flatMap((sid) => [
        `taibled-pending-${sid}~${account}`,
        `taibled-conflicts-${sid}~${account}`,
      ]);
    for (const account of ["u1", "u2"]) {
      verifiedUserId.set(account);
      for (const sid of sessions) {
        queueStroke(`${account}-${sid}`, sid);
        store.set(`taibled-conflicts-${sid}~${account}`, "[]");
      }
    }
    verifiedUserId.set("u1");
    discardSessionData(SID, options);
    verifiedUserId.set(null);
    const gone = accounts.flatMap((account) => keys(account, [SID]));
    const all = [...keys("u1"), ...keys("u2")];
    expect(all.filter((k) => !store.has(k))).toEqual(gone);
  });
});

describe("restoring the active session", () => {
  const tabStore = new Map<string, string>();
  const SS_KEY = "taibled-active-session";
  const LS_KEY = "taibled-last-session";
  const summary = {
    id: SID,
    gameId: "test-game",
    gameRevisionId: "test-revision",
  } as GameSessionSummary;
  async function reload() {
    vi.resetModules();
    return import("@/lib/activeSession");
  }
  const denied = () => {
    throw new Error("denied");
  };
  const deny = (name: string) =>
    Object.defineProperty(globalThis, name, { configurable: true, get: denied });

  beforeEach(() => {
    tabStore.clear();
    vi.stubGlobal("sessionStorage", memoryStorage(tabStore));
    vi.stubGlobal("localStorage", storage);
  });
  afterEach(() => vi.unstubAllGlobals());

  test("restores a selected session and its copy after losing tab storage", async () => {
    (await reload()).setActiveSession(summary);
    setCachedSession(snapshot(SID, { strokes: [stroke("saved-stroke")] }));
    tabStore.clear();
    const restored = await reload();
    expect(restored.activeSessionId.get()).toBe(SID);
    expect(keptUuids(restored.activeSessionId.get())).toEqual(["saved-stroke"]);
  });

  test("keeps this tab's session (also after a reload) over another tab's later selection", async () => {
    tabStore.set(SS_KEY, "this-tab");
    store.set(LS_KEY, "other-tab");
    expect((await reload()).activeSessionId.get()).toBe("this-tab");

    tabStore.clear();
    store.set(LS_KEY, SID);
    await reload();
    store.set(LS_KEY, "other-tab");
    expect((await reload()).activeSessionId.get()).toBe(SID);
  });

  test("doesn't restore a cleared session after tab loss or another tab's later selection", async () => {
    const session = await reload();
    session.setActiveSession(summary);
    session.clearActiveSession();
    expect(session.activeSessionId.get()).toBe("");
    expect(session.activeSessionData.get()).toBeNull();
    store.set(LS_KEY, "other-tab");
    const reloaded = await reload();
    expect(reloaded.activeSessionId.get()).toBe("");
    reloaded.setActiveSession(summary);
    reloaded.clearActiveSession();
    tabStore.clear();
    expect((await reload()).activeSessionId.get()).toBe("");
  });

  test("can select and reload within the tab when durable writes are denied", async () => {
    vi.spyOn(storage, "setItem").mockImplementation(denied);
    const session = await reload();
    session.setActiveSession(summary);
    expect(session.activeSessionId.get()).toBe(SID);
    const reloaded = await reload();
    expect(reloaded.activeSessionId.get()).toBe(SID);
    reloaded.clearActiveSession();
    expect((await reload()).activeSessionId.get()).toBe("");
  });

  test("uses durable storage even when access to tab storage is denied", async () => {
    store.set(LS_KEY, SID);
    deny("sessionStorage");
    const session = await reload();
    expect(session.activeSessionId.get()).toBe(SID);
    session.setActiveSession({ ...summary, id: "new-selection" });
    vi.stubGlobal("sessionStorage", memoryStorage(tabStore));
    expect((await reload()).activeSessionId.get()).toBe("new-selection");
  });

  test.each(["getters", "methods"])(
    "keeps selection usable in memory when storage %s throw",
    async (failure) => {
      for (const name of ["sessionStorage", "localStorage"]) {
        if (failure === "getters") deny(name);
        else vi.stubGlobal(name, { getItem: denied, setItem: denied, removeItem: denied });
      }
      const session = await reload();
      expect(session.activeSessionId.get()).toBe("");
      session.setActiveSession(summary);
      expect(session.activeSessionId.get()).toBe(SID);
      expect(session.activeSessionData.get()?.id).toBe(SID);
      session.clearActiveSession();
      expect(session.activeSessionId.get()).toBe("");
      expect(session.activeSessionData.get()).toBeNull();
    },
  );
});

// A queue from a build before queues were per account (prod's format), as
// it moves to its account's queue. From the 2026-11-04 release audit, round 3
// (SYNC3-GPT-1, SYNC3-GPT-2).
describe("an old-format queue", () => {
  const LEGACY = `taibled-pending-${SID}`;
  // A question list as queued: "old" by the build from before (no base), "new" by this one.
  const list = (id: "old" | "new", keys: number[]) => ({
    ...queued(id, "questions.replace", `questions-replace-${id}`, id === "old" ? 1 : 2),
    payloadJson: {
      replacementId: id,
      questions: listed(id, keys),
      ...(id === "new" ? { base: { sequence: 0, questions: [] } } : {}),
    },
  });
  const queued = (localId: string, type: string, clientUuid = localId, at = 1) => ({
    sessionId: SID,
    localId,
    type,
    clientUuid,
    clientCreatedAt: at,
    createdAt: at,
    status: "pending",
  });
  const listed = (prefix: string, keys: number[]) =>
    keys.map((key, ordinal) => ({
      clientUuid: `${prefix}-${key}`,
      ordinal,
      payloadJson: q(key, { radius: key, lat: 0, lng: 0 }),
    }));
  const line = (id: string) => ({
    id,
    type: "Feature",
    geometry: {
      type: "LineString",
      coordinates: [
        [0, 0],
        [1, 1],
      ],
    },
    properties: { clientUuid: id },
  });
  const drawing = (id: string) => ({ ...queued(id, "stroke.create"), payloadJson: line(id) });
  const seed = (legacy: unknown, mine?: unknown) => {
    store.set(LEGACY, JSON.stringify(legacy));
    if (mine) store.set(`${LEGACY}~A`, JSON.stringify(mine));
  };
  const full = (room = 10) => (capacity = usedChars(store) + room);

  // A fresh page (as after a reload) signed in as `user`, with its kept copy.
  async function page(user: string, kept?: object) {
    vi.resetModules();
    const active = await import("@/lib/activeSession");
    active.verifiedUserId.set(user);
    active.activeSessionId.set("");
    const me = {
      queue: await import("@/lib/eventQueue"),
      state: await import("@/lib/sessionState"),
      sync: await import("@/lib/syncManager"),
    };
    if (kept) me.queue.setCachedSession(snapshot(SID, { userId: "A", ...kept }));
    return me;
  }

  beforeEach(() => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    stubPage();
    quietConsole();
  });
  afterEach(() => vi.unstubAllGlobals());

  // Copied, the old list comes first and is replaced by the newer one; with
  // no room to copy it, it mustn't be sent after the newer one instead.
  test.each([false, true])(
    "an older list is never sent after this account's newer one (storage full: %s)",
    async (isFull) => {
      const me = await page("A", { serverQuestions: { sequence: 0, questions: [] } });
      seed([list("old", [1]), drawing("s1")], [list("new", [1, 2])]);
      if (isFull) full();
      let server: number[] = [];
      const sent: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          const body = JSON.parse(init!.body as string);
          if (url.includes("/strokes")) {
            sent.push(`stroke ${body.clientUuid}`);
            return Response.json({ sequence: 2 });
          }
          sent.push(body.replacementId);
          server = body.questions.map((x: { payloadJson: { key: number } }) => x.payloadJson.key);
          return body.baseSequence === undefined
            ? new Response(null, { status: 204 })
            : Response.json({ sequence: 1 });
        }),
      );
      await me.sync.flushPendingEvents(SID);
      await me.sync.flushPendingEvents(SID);
      // The old queue's drawing still goes out.
      expect(sent.sort()).toEqual(["new", "stroke s1"]);
      expect(server).toEqual([1, 2]);
      expect(me.queue.getPendingEvents(SID)).toEqual([]);
    },
    15_000,
  );

  // Dropping the older list may make room for the copy, between a read of
  // the queue and the write that adds to it.
  test("an edit queued with no room to copy keeps the old queue's drawing", async () => {
    const me = await page("A", {});
    seed([list("old", [1, 2, 3, 4, 5, 6, 7, 8]), drawing("s1")], [list("new", [1, 2])]);
    full();
    me.queue.enqueueEvent(edit(SID, "planning.toggle", { planningModeEnabled: true }, "planning"));
    expect(me.queue.getPendingEvents(SID).map((e) => e.localId)).toEqual([
      "s1",
      "new",
      expect.any(String),
    ]);
    expect(store.has(LEGACY)).toBe(false);
  });

  // Or dropping other sessions' copies for room may let it move, between
  // the first try at queuing a question list and the smaller second one.
  test("a question list queued after making room keeps the old queue's drawing", async () => {
    const me = await page("A", { lastSyncedAt: 5 });
    store.set(
      "taibled-cache-other",
      JSON.stringify({ sessionId: "other", lastSyncedAt: 1, pad: "x".repeat(400) }),
    );
    seed([drawing("s1")], [{ ...list("new", [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), sent: true }]);
    full();
    me.queue.enqueueEvent(
      edit(
        SID,
        "questions.replace",
        {
          replacementId: "newer",
          questions: listed("newer", [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]),
          base: { sequence: 0, questions: [] },
        },
        "questions-replace-newer",
      ),
    );
    expect(store.has("taibled-cache-other")).toBe(false);
    expect(me.queue.getPendingEvents(SID).map((e) => e.clientUuid)).toEqual([
      "s1",
      "questions-replace-newer",
    ]);
  });

  // An unreadable one is left where it is, and doesn't stop new edits.
  test("edits still queue beside one that isn't a list (storage full)", async () => {
    const me = await page("A", {});
    store.set(LEGACY, "null");
    full(2_000);
    me.queue.enqueueEvent(edit(SID, "stroke.create", line("s1"), "s1"));
    expect(me.queue.getPendingEvents(SID).map((e) => e.clientUuid)).toEqual(["s1"]);
    expect(store.get(LEGACY)).toBe("null");
  });

  // Another account's load makes the copy its own, so after a reload the
  // queue must already be the copy's first owner's.
  test("another account's queue stays that account's after this one loads the session and reloads", async () => {
    const b = await page("B", { questions: [q(1, { radius: 1, lat: 0, lng: 0 })] });
    seed([list("old", [1])]);
    expect(b.queue.getPendingEvents(SID)).toEqual([]);
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return Response.json({ sequence: 1 });
      if (url.endsWith("/cursor")) return Response.json({ sequence: 0 });
      if (url.endsWith("/strokes")) return Response.json({ strokes: [] });
      if (url.endsWith("/questions")) return Response.json({ questions: [], sequence: 0 });
      return Response.json({
        id: SID,
        name: "Same session",
        gameId: "g",
        gameRevisionId: "r",
        role: "member",
      });
    });
    vi.stubGlobal("fetch", fetch);
    await b.state.loadSessionContent(SID, "B");
    expect(b.queue.getCachedSession(SID)?.userId).toBe("B");

    const reloaded = await page("B");
    expect(reloaded.queue.getPendingEvents(SID)).toEqual([]);
    await reloaded.sync.flushPendingEvents(SID);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toEqual([]);
    // A's edits are A's when A opens the app.
    expect((await page("A")).queue.getPendingEvents(SID).map((e) => e.localId)).toEqual(["old"]);
  }, 15_000);

  test("deleting a session clears every account's queue, the old-format one too", async () => {
    const b = await page("B", {});
    seed([drawing("legacy-drawing")], []);
    store.set(`${LEGACY}~B`, "[]");
    // Deleted from the picker without opening it: nothing of it stays behind.
    b.queue.discardSessionData(SID, { allAccounts: true });
    expect([...store.keys()].filter((k) => k.startsWith(LEGACY))).toEqual([]);
  });
});

describe("malformed strokes", () => {
  const MALFORMED = [
    null,
    3,
    "x",
    {},
    { properties: null },
    { properties: 1 },
    { properties: {} },
    { properties: {}, geometry: null },
    { properties: {}, geometry: { coordinates: null } },
    { properties: {}, geometry: { coordinates: [[8.54]] } },
    { properties: {}, geometry: { coordinates: [["8.54", 47.37]] } },
    { properties: {}, geometry: { coordinates: [null] } },
  ];
  const created = (payloadJson: unknown): PendingEvent => ({
    localId: `local-${Math.random()}`,
    sessionId: SID,
    type: "stroke.create",
    payloadJson,
    clientUuid: `stroke-create-${Math.random()}`,
    clientCreatedAt: 1,
    createdAt: 1,
    status: "pending",
  });

  test("loading strokes from the server skips malformed entries", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          strokes: [
            { clientUuid: "a", payloadJson: stroke("a") },
            ...MALFORMED.map((payloadJson, i) => ({ clientUuid: `bad-${i}`, payloadJson })),
            null,
            { clientUuid: "b", payloadJson: stroke("b") },
          ],
        }),
      ),
    );
    expect(await loadStrokesFromServer(SID)).toEqual([stroke("a"), stroke("b")]);
    expect(warn).toHaveBeenCalledTimes(MALFORMED.length + 1);
  });

  test("replaying pending edits and reading cache skip malformed strokes", () => {
    const events: PendingEvent[] = [
      ...MALFORMED.map(created),
      created(stroke("b")),
      { ...created(null), type: "stroke.delete", payloadJson: { clientUuid: "a" } },
      { ...created(null), type: "stroke.delete", payloadJson: null },
      { ...created(null), type: "stroke.delete", payloadJson: { clientUuid: 3 } },
    ];
    expect(
      applyPendingEventsToState({ strokes: [stroke("a")], questions: [] }, events).strokes,
    ).toEqual([stroke("b")]);

    store.set(
      `${CACHE_PREFIX}${SID}`,
      JSON.stringify({ sessionId: SID, strokes: [stroke("a"), ...MALFORMED], questions: [] }),
    );
    const cached = getCachedSession(SID);
    expect(cached?.strokes).toEqual([stroke("a")]);
    queueStroke("b");
    expect(applyUnsyncedEvents(SID, cached!).strokes).toEqual([stroke("a"), stroke("b")]);

    store.set(
      `${CACHE_PREFIX}${SID}`,
      JSON.stringify({ sessionId: SID, strokes: "bad", questions: [] }),
    );
    expect(getCachedSession(SID)?.strokes).toEqual([]);
  });
});
