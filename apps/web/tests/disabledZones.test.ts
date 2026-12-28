import type { GameSessionSummary } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyZonesDelta,
  diffZoneIds,
  disabledStations,
  disableZones,
  forgetLegacyDisabledZones,
  legacyDisabledZones,
  onDisabledZonesEdit,
  sameZoneIds,
  setDisabledStations,
  setZoneDisabled,
  toggleDisabledZone,
  type ZonesDelta,
} from "@/lib/disabledZones";
import {
  discardSessionData,
  getCachedSession,
  getPendingEvents,
  setCachedSession,
} from "@/lib/eventQueue";
import {
  activeSessionId,
  activeSessionRole,
  offlineUserId,
  verifiedUserId,
} from "@/lib/activeSession";
import {
  applyDisabledZonesEvent,
  becomeSpectator,
  cancelPendingDisabledZonesSave,
  flushDisabledZonesSave,
  flushSessionSaves,
  loadSessionContent,
  saveDisabledZonesDelta,
  setDisabledZonesBase,
} from "@/lib/sessionState";
import { flushPendingEvents } from "@/lib/syncManager";

let store: Map<string, string>;
let requests: RequestInit[];
// The player's edits, as heard by onDisabledZonesEdit.
let edits: ZonesDelta[];
let stopEdits: () => void;

const delta = (disableZoneIds: string[], enableZoneIds: string[] = []): ZonesDelta => ({
  disableZoneIds,
  enableZoneIds,
});
const sorted = (ids: readonly string[]) => [...ids].sort();
const board = () => sorted(disabledStations.get());
// A PATCH's zone change, without the change's ID.
const changeOf = (request: RequestInit): ZonesDelta => {
  const { disableZoneIds, enableZoneIds } = JSON.parse(request.body as string);
  return { disableZoneIds, enableZoneIds };
};
const uuidOf = (request: RequestInit) => JSON.parse(request.body as string).zonesClientUuid;
/** Answers each request with `reply`, the first one only when `once`. */
const serve = (reply: (options: RequestInit) => Response | Promise<Response>, once = false) =>
  vi
    .mocked(fetch)
    [once ? "mockImplementationOnce" : "mockImplementation"](async (_url, options) => {
      requests.push(options!);
      return reply(options!);
    });
const offline = () => {
  throw new TypeError("offline");
};
/** A server for session loads, with `session` as its details. */
const serveLoads = (session: Partial<GameSessionSummary>, cursor = 0) =>
  vi.fn(async (url: string, options?: RequestInit) => {
    if (options?.method === "PATCH") requests.push(options);
    if (url.endsWith("/events/cursor")) return Response.json({ sequence: cursor });
    if (url.endsWith("/questions")) return Response.json({ questions: [] });
    if (url.endsWith("/strokes")) return Response.json({ strokes: [] });
    return Response.json(session);
  });

beforeEach(() => {
  store = new Map();
  requests = [];
  edits = [];
  stopEdits = onDisabledZonesEdit((d) => edits.push(d));
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, options?: RequestInit) => {
      if (options) requests.push(options);
      return Response.json({});
    }),
  );
  disabledStations.set([]);
});

afterEach(() => {
  stopEdits();
  cancelPendingDisabledZonesSave();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("compares, diffs and applies zone lists as sets", () => {
  expect(sameZoneIds(["a", "b"], ["b", "a"])).toBe(true);
  expect(sameZoneIds(["a"], ["a", "b"])).toBe(false);
  expect(sameZoneIds([], [])).toBe(true);
  expect(diffZoneIds(["a", "b"], ["b", "c"])).toEqual(delta(["c"], ["a"]));
  expect(diffZoneIds(["a"], ["a"])).toEqual(delta([]));
  expect(sorted(applyZonesDelta(["a", "b"], delta(["c", "a"], ["b", "x"])))).toEqual(["a", "c"]);
});

describe("the player's edits", () => {
  it("are reported as the change to what the board showed", () => {
    disabledStations.set(["a", "b"]);
    setDisabledStations(["b", "c"]);
    setDisabledStations(["c", "b"]);
    expect(edits).toEqual([delta(["c"], ["a"])]);
  });

  it("toggle a zone against the current list, not one read earlier", () => {
    // The sidebar rendered with ["a"]; another player's "b" then landed
    // before the toggle ran.
    disabledStations.set(["a", "b"]);
    toggleDisabledZone("c");
    expect(board()).toEqual(["a", "b", "c"]);
    toggleDisabledZone("a");
    expect(disabledStations.get()).toEqual(["b", "c"]);
    expect(edits).toEqual([delta(["c"]), delta([], ["a"])]);
  });

  it("don't undo a concurrent identical change", () => {
    // Player clicked to disable "a", then another player's disable of "a"
    // landed before the click handler applied it.
    disabledStations.set(["a"]);
    setZoneDisabled("a", true);
    expect(disabledStations.get()).toEqual(["a"]);
    expect(edits).toEqual([]);
    // Explicit disable / enable still applies when state differs.
    setZoneDisabled("b", true);
    setZoneDisabled("a", false);
    expect(disabledStations.get()).toEqual(["b"]);
    expect(edits).toEqual([delta(["b"]), delta([], ["a"])]);
  });

  it("keep the zones already disabled on Disable All", () => {
    // "x" was disabled, then the questions ruled it out, so it isn't listed
    // any more.
    disabledStations.set(["x", "a"]);
    disableZones(["a", "b", "c"]);
    expect(board()).toEqual(["a", "b", "c", "x"]);
    expect(edits).toEqual([delta(["b", "c"])]);
  });
});

describe("saving disabled zones", () => {
  const SID = "zones-save";
  beforeEach(() => setDisabledZonesBase(SID, []));

  it("merges edits made within the debounce into one delta", async () => {
    vi.useFakeTimers();
    saveDisabledZonesDelta(SID, delta(["a"]));
    saveDisabledZonesDelta(SID, delta(["b"]));
    saveDisabledZonesDelta(SID, delta([], ["a", "z"]));
    expect(getPendingEvents(SID)).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("PATCH");
    // Enabling "z", which isn't disabled, is no change.
    expect(changeOf(requests[0])).toEqual(delta(["b"]));
    expect(uuidOf(requests[0])).toMatch(/^zones-disabled-[0-9a-f-]+$/);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  it("saves nothing for a zone toggled back and forth", async () => {
    vi.useFakeTimers();
    saveDisabledZonesDelta(SID, delta(["a"]));
    saveDisabledZonesDelta(SID, delta([], ["a"]));
    await vi.advanceTimersByTimeAsync(1000);
    expect(requests).toEqual([]);
  });

  it("keeps an enable when another player disabled the zone meanwhile", async () => {
    vi.useFakeTimers();
    saveDisabledZonesDelta(SID, delta(["a"]));
    applyDisabledZonesEvent(SID, ["a"], "zones-disabled-theirs");
    saveDisabledZonesDelta(SID, delta([], ["a"]));
    expect(disabledStations.get()).toEqual([]);
    await vi.advanceTimersByTimeAsync(300);
    expect(requests.map(changeOf)).toEqual([delta([], ["a"])]);
  });

  it("sends each queued delta, in order", async () => {
    const first = Promise.withResolvers<Response>();
    serve(() => first.promise, true);
    saveDisabledZonesDelta(SID, delta(["a"]));
    const sendingFirst = flushDisabledZonesSave(SID);
    saveDisabledZonesDelta(SID, delta(["b"]));
    const sendingSecond = flushDisabledZonesSave(SID);
    // Both stay queued: neither replaces the other.
    expect(getPendingEvents(SID)).toHaveLength(2);
    expect(requests).toHaveLength(1);
    first.resolve(Response.json({}));
    await Promise.all([sendingFirst, sendingSecond]);
    expect(requests.map(changeOf)).toEqual([delta(["a"]), delta(["b"])]);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  it("never sends a delta ahead of an earlier one that failed", async () => {
    // A server applying changes in the order they arrive.
    let server: string[] = [];
    const statuses = [503];
    serve((options) => {
      const status = statuses.shift() ?? 200;
      if (status === 200) server = applyZonesDelta(server, changeOf(options));
      return Response.json({}, { status });
    });
    saveDisabledZonesDelta(SID, delta(["a"]));
    await expect(flushDisabledZonesSave(SID)).rejects.toThrow();
    expect(disabledStations.get()).toEqual(["a"]);

    saveDisabledZonesDelta(SID, delta([], ["a"]));
    await flushDisabledZonesSave(SID);
    expect(requests.map(changeOf)).toEqual([delta(["a"]), delta(["a"]), delta([], ["a"])]);
    expect(server).toEqual([]);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  it("waits behind an earlier delta that keeps failing", async () => {
    serve(() => Response.json({}, { status: 503 }));
    saveDisabledZonesDelta(SID, delta(["a"]));
    await expect(flushDisabledZonesSave(SID)).rejects.toThrow();
    saveDisabledZonesDelta(SID, delta(["b"]));
    await flushDisabledZonesSave(SID);
    expect(requests.map(changeOf)).toEqual([delta(["a"]), delta(["a"])]);
    expect(getPendingEvents(SID).map((e) => e.payloadJson)).toEqual([delta(["a"]), delta(["b"])]);
  });

  it("rejects instead of throwing when storage is full", async () => {
    vi.stubGlobal("localStorage", {
      getItem: () => null,
      setItem: () => {
        throw new DOMException("full", "QuotaExceededError");
      },
      removeItem: () => {},
    });
    saveDisabledZonesDelta(SID, delta(["a"]));
    let flushing: Promise<void> | undefined;
    expect(() => (flushing = flushDisabledZonesSave(SID))).not.toThrow();
    await expect(flushing).rejects.toThrow();
    expect(() => flushSessionSaves(SID)).not.toThrow();
  });

  it("resends the same delta, with the same ID, after a lost reply", async () => {
    serve(() => {
      throw new TypeError("connection lost after commit");
    }, true);
    saveDisabledZonesDelta(SID, delta(["a"]));
    await expect(flushDisabledZonesSave(SID)).rejects.toThrow();
    await flushPendingEvents(SID);
    expect(requests.map(changeOf)).toEqual([delta(["a"]), delta(["a"])]);
    // So the server applies it once.
    expect(uuidOf(requests[0])).toBe(uuidOf(requests[1]));
    expect(getPendingEvents(SID)).toEqual([]);
  });

  it("sends with keepalive only within the browser's budget", async () => {
    saveDisabledZonesDelta(SID, delta(["a"]));
    await flushDisabledZonesSave(SID, true);
    const many = Array.from({ length: 2000 }, (_, i) => `zone-${"x".repeat(40)}-${i}`);
    saveDisabledZonesDelta(SID, delta(many));
    await flushDisabledZonesSave(SID, true);
    expect(requests.map((r) => r.keepalive)).toEqual([true, false]);
  });

  it("drops a refused delta from the board", async () => {
    serve(() => Response.json({}, { status: 400 }), true);
    setDisabledZonesBase(SID, ["a"]);
    saveDisabledZonesDelta(SID, delta(["b"]));
    expect(board()).toEqual(["a", "b"]);
    await expect(flushDisabledZonesSave(SID)).rejects.toThrow();
    expect(getPendingEvents(SID)).toEqual([]);
    expect(disabledStations.get()).toEqual(["a"]);
  });
});

it("queues a change made offline for the account played as, sent once /me verifies it", async () => {
  const SID = "zones-offline";
  offlineUserId.set("u1");
  try {
    setDisabledZonesBase(SID, ["a"]);
    saveDisabledZonesDelta(SID, delta(["b"], ["a"]));
    // Offline the page may close any time: the change is queued now.
    await expect(flushDisabledZonesSave(SID, true)).rejects.toThrow();
    expect(requests).toEqual([]);
    expect(store.has(`taibled-pending-${SID}~u1`)).toBe(true);
    expect(store.has(`taibled-pending-${SID}`)).toBe(false);
    expect(disabledStations.get()).toEqual(["b"]);

    // A reload, still offline: the board shows it from the queue.
    disabledStations.set([]);
    setDisabledZonesBase(SID, ["a"]);
    expect(disabledStations.get()).toEqual(["b"]);

    // Another account on this browser neither sees nor sends it.
    offlineUserId.set(null);
    verifiedUserId.set("u2");
    setDisabledZonesBase(SID, ["a"]);
    expect(disabledStations.get()).toEqual(["a"]);
    await flushPendingEvents(SID);
    expect(requests).toEqual([]);

    // /me verifies the account it was made by.
    verifiedUserId.set("u1");
    await flushPendingEvents(SID);
    expect(requests.map(changeOf)).toEqual([delta(["b"], ["a"])]);
    expect(getPendingEvents(SID)).toEqual([]);
  } finally {
    offlineUserId.set(null);
    verifiedUserId.set(null);
  }
});

describe("the board", () => {
  const SID = "zones-board";

  it("shows unsaved deltas on top of the server's list after a reload", async () => {
    serve(offline);
    setDisabledZonesBase(SID, ["a", "b"]);
    saveDisabledZonesDelta(SID, delta(["c"], ["a"]));
    await expect(flushDisabledZonesSave(SID)).rejects.toThrow();
    // A reload: only what's queued in storage is left.
    disabledStations.set([]);
    setDisabledZonesBase(SID, ["a", "b", "d"]);
    expect(board()).toEqual(["b", "c", "d"]);
  });

  it("never shows another session's base, and is cleared with the active session", () => {
    setDisabledZonesBase("other", ["x"]);
    setDisabledZonesBase(SID, []);
    expect(disabledStations.get()).toEqual([]);

    activeSessionId.set(SID);
    setDisabledZonesBase(SID, ["a"]);
    activeSessionId.set("");
    expect(disabledStations.get()).toEqual([]);
    // The base went too.
    saveDisabledZonesDelta(SID, delta(["b"]));
    expect(disabledStations.get()).toEqual([]);
  });

  // An API from before zones synced answers a save without the list.
  describe("as our own change is saved, answered without the list", () => {
    let reply: PromiseWithResolvers<Response>;
    let sending: Promise<void>;
    let clientUuid: string;

    beforeEach(() => {
      reply = Promise.withResolvers<Response>();
      // Each request its own reply: one is read only once.
      serve(async () => (await reply.promise).clone());
      setDisabledZonesBase(SID, []);
      saveDisabledZonesDelta(SID, delta(["a"]));
      sending = flushDisabledZonesSave(SID);
      clientUuid = getPendingEvents(SID)[0].clientUuid;
      expect(disabledStations.get()).toEqual(["a"]);
    });

    it("follows the server once its echo came first", async () => {
      applyDisabledZonesEvent(SID, ["a"], clientUuid);
      expect(getPendingEvents(SID)).toEqual([]);
      applyDisabledZonesEvent(SID, [], "zones-disabled-theirs");
      expect(disabledStations.get()).toEqual([]);
      reply.resolve(Response.json({}));
      await sending;
      expect(disabledStations.get()).toEqual([]);
    });

    it("keeps it shown from the reply until its echo, then follows the server", async () => {
      reply.resolve(Response.json({}));
      await sending;
      expect(getPendingEvents(SID)).toEqual([]);
      expect(disabledStations.get()).toEqual(["a"]);
      // Another player's change, made before ours.
      applyDisabledZonesEvent(SID, ["b"], "zones-disabled-earlier");
      expect(board()).toEqual(["a", "b"]);
      applyDisabledZonesEvent(SID, ["a", "b"], clientUuid);
      applyDisabledZonesEvent(SID, ["b"], "zones-disabled-later");
      expect(disabledStations.get()).toEqual(["b"]);
    });

    it("keeps a later change's enable until its own echo", async () => {
      reply.resolve(Response.json({}));
      await sending;
      saveDisabledZonesDelta(SID, delta([], ["a"]));
      await flushDisabledZonesSave(SID);
      expect(disabledStations.get()).toEqual([]);
      // An unrelated change committed before both, then ours and the
      // enable's echoes, then a later change.
      for (const [ids, uuid, shown] of [
        [["b"], "zones-disabled-earlier", ["b"]],
        [["a", "b"], clientUuid, ["b"]],
        [["b"], uuidOf(requests[1]), ["b"]],
        [[], "zones-disabled-later", []],
      ] as const) {
        applyDisabledZonesEvent(SID, [...ids], uuid);
        expect(disabledStations.get()).toEqual(shown);
      }
    });
  });
});

// Loads, events and the replies to our saves each bring the server's whole
// list with the event sequence it is as of, in any order.
describe("the newest list the server sent", () => {
  const SID = "zones-sequence";
  // A PATCH's reply: the session as saved.
  const saved = (ids: string[], sequence: number) =>
    Response.json({ disabledZoneIds: ids, disabledZonesSequence: sequence });
  // What this browser keeps of the session.
  const keep = (ids: string[], sequence: number) =>
    setCachedSession({
      sessionId: SID,
      strokes: [],
      questions: [],
      disabledZoneIds: ids,
      disabledZonesSequence: sequence,
      lastSyncedAt: 0,
      lastSequence: sequence,
    });
  const keptZones = () => {
    const kept = getCachedSession(SID);
    return [kept?.disabledZoneIds, kept?.disabledZonesSequence];
  };
  let reply: PromiseWithResolvers<Response>;
  let sending: Promise<void>;
  let clientUuid: string;

  // The board was on another session before: nothing is known of this one.
  beforeEach(() => setDisabledZonesBase("another", []));
  // We disable "a" on an empty board; the save is on its way.
  const disableA = () => {
    reply = Promise.withResolvers<Response>();
    serve(() => reply.promise);
    keep([], 0);
    setDisabledZonesBase(SID, [], 0);
    saveDisabledZonesDelta(SID, delta(["a"]));
    sending = flushDisabledZonesSave(SID);
    clientUuid = getPendingEvents(SID)[0].clientUuid;
  };

  it("is the board's from our save's reply on, whatever older comes after", async () => {
    disableA();
    // Another player's "b" was saved just before ours.
    reply.resolve(saved(["a", "b"], 2));
    await sending;
    expect(getPendingEvents(SID)).toEqual([]);
    expect(board()).toEqual(["a", "b"]);
    // The stream gets there later: nothing flickers back.
    const shown = disabledStations.get();
    applyDisabledZonesEvent(SID, ["b"], "zones-disabled-theirs", 1);
    applyDisabledZonesEvent(SID, ["a", "b"], clientUuid, 2);
    expect(disabledStations.get()).toBe(shown);
    applyDisabledZonesEvent(SID, ["b"], "zones-disabled-later", 3);
    expect(disabledStations.get()).toEqual(["b"]);
  });

  it("follows a later change when our reply comes after a load that had ours", async () => {
    disableA();
    // Saved as event 1, the reply slow. The session loads meanwhile: its
    // list has ours, and its stream starts after event 1.
    setDisabledZonesBase(SID, ["a"], 1);
    reply.resolve(saved(["a"], 1));
    await sending;
    expect(getPendingEvents(SID)).toEqual([]);
    expect(disabledStations.get()).toEqual(["a"]);
    // Another player enables it again: our echo never came, and never will.
    applyDisabledZonesEvent(SID, [], "zones-disabled-theirs", 2);
    expect(disabledStations.get()).toEqual([]);
  });

  it("is asked for again when the reply to our save is cut off", async () => {
    disableA();
    // Saved as event 1. The session loads meanwhile, as above.
    setDisabledZonesBase(SID, ["a"], 1);
    const cutOff = new ReadableStream({
      start: (controller) => controller.error(new TypeError("terminated")),
    });
    reply.resolve(new Response(cutOff, { headers: { "Content-Type": "application/json" } }));
    await expect(sending).rejects.toThrow("terminated");
    // Still queued under its ID, not taken for saved by an API from before:
    // nothing of ours would then follow the list.
    expect(getPendingEvents(SID).map((event) => event.clientUuid)).toEqual([clientUuid]);
    // Another player enables it again, then the resend is answered.
    applyDisabledZonesEvent(SID, [], "zones-disabled-theirs", 2);
    serve(() => saved([], 2));
    await flushPendingEvents(SID);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(disabledStations.get()).toEqual([]);
  });

  it("stays when the reply to our save is older", async () => {
    disableA();
    // Our echo, then another player's enable, both before the reply.
    applyDisabledZonesEvent(SID, ["a"], clientUuid, 1);
    applyDisabledZonesEvent(SID, [], "zones-disabled-theirs", 2);
    reply.resolve(saved(["a"], 1));
    await sending;
    expect(disabledStations.get()).toEqual([]);
  });

  it("stays when a session load read an older one", async () => {
    disableA();
    reply.resolve(saved(["a"], 1));
    await sending;
    // The load read the session before our save landed.
    setDisabledZonesBase(SID, [], 0);
    expect(disabledStations.get()).toEqual(["a"]);
    // The one a later load reads replaces it.
    setDisabledZonesBase(SID, ["b"], 4);
    expect(disabledStations.get()).toEqual(["b"]);
  });

  it("has a resent change as the server has it now", async () => {
    disableA();
    // Applied the first time (the reply was lost); another player enabled
    // "a" and disabled "b" since.
    reply.resolve(saved(["b"], 3));
    await sending;
    expect(disabledStations.get()).toEqual(["b"]);
  });

  it("is kept before our save's echo, for a reload without the server", async () => {
    disableA();
    reply.resolve(saved(["a"], 1));
    await sending;
    expect(getPendingEvents(SID)).toEqual([]);
    expect(keptZones()).toEqual([["a"], 1]);
    // A reload offline: only what's in storage is left.
    disabledStations.set([]);
    setDisabledZonesBase("another", []);
    const kept = getCachedSession(SID)!;
    setDisabledZonesBase(SID, kept.disabledZoneIds!, kept.disabledZonesSequence);
    expect(disabledStations.get()).toEqual(["a"]);
  });

  it("is kept for a session left before its save was answered", async () => {
    disableA();
    // Another session is on the board by the time the reply comes.
    setDisabledZonesBase("another", ["x"], 7);
    reply.resolve(saved(["a"], 1));
    await sending;
    expect(disabledStations.get()).toEqual(["x"]);
    expect(keptZones()).toEqual([["a"], 1]);
  });

  it("is not replaced in what's kept by an older reply or an older load", async () => {
    disableA();
    // The stream is ahead: another player's change is kept already.
    keep(["b"], 5);
    reply.resolve(saved(["a"], 1));
    await sending;
    expect(keptZones()).toEqual([["b"], 5]);
    // A load that read the session before that change.
    const session = { id: SID, gameId: "game", gameRevisionId: "rev", name: "Session" };
    vi.stubGlobal(
      "fetch",
      serveLoads({ ...session, disabledZoneIds: ["a"], disabledZonesSequence: 4 }, 4),
    );
    await loadSessionContent(SID, "user");
    expect(keptZones()).toEqual([["b"], 5]);
  });

  it("isn't shown to another account that signed in before the reply", async () => {
    verifiedUserId.set("u1");
    activeSessionId.set(SID);
    try {
      disableA();
      // Signing out clears the board; another account signs in.
      activeSessionId.set("");
      verifiedUserId.set("u2");
      reply.resolve(saved(["a"], 1));
      await sending;
      expect(disabledStations.get()).toEqual([]);
      // The first account's change stays queued for it: sent again when
      // it's back, and recognised.
      expect(getPendingEvents(SID)).toEqual([]);
      verifiedUserId.set("u1");
      expect(getPendingEvents(SID)).toHaveLength(1);
    } finally {
      activeSessionId.set("");
      verifiedUserId.set(null);
    }
  });
});

describe("a read-only board", () => {
  const SID = "zones-read-only";

  beforeEach(() => {
    activeSessionId.set(SID);
    activeSessionRole.set(null);
    setDisabledZonesBase(SID, ["a"]);
  });

  afterEach(() => {
    activeSessionRole.set(null);
    activeSessionId.set("");
  });

  it("keeps showing the session's zones when a spectator taps one, yet follows other players", async () => {
    activeSessionRole.set("viewer");
    toggleDisabledZone("b");
    disableZones(["c"]);
    setDisabledStations([]);
    expect(disabledStations.get()).toEqual(["a"]);
    expect(edits).toEqual([]);
    // Nor is a change saved that reached the save some other way.
    saveDisabledZonesDelta(SID, delta(["b"]));
    await flushDisabledZonesSave(SID);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(requests).toEqual([]);
    expect(disabledStations.get()).toEqual(["a"]);

    applyDisabledZonesEvent(SID, ["a", "b"], "zones-disabled-theirs");
    expect(board()).toEqual(["a", "b"]);
  });

  it("drops a player's unsent changes once they only spectate", async () => {
    // One queued (its send fails), one still in the debounce.
    serve(offline, true);
    saveDisabledZonesDelta(SID, delta(["b"]));
    await flushDisabledZonesSave(SID).catch(() => {});
    saveDisabledZonesDelta(SID, delta(["c"]));
    expect(board()).toEqual(["a", "b", "c"]);
    expect(getPendingEvents(SID)).toHaveLength(1);

    becomeSpectator(SID);
    expect(getPendingEvents(SID)).toEqual([]);
    expect(disabledStations.get()).toEqual(["a"]);
    await flushDisabledZonesSave(SID);
    expect(requests).toHaveLength(1);
  });
});

describe("disabled zones kept on the device before they synced", () => {
  const legacy = (entries: unknown) =>
    store.set("disabledZones", typeof entries === "string" ? entries : JSON.stringify(entries));

  it("reads a session's valid IDs, keeping other sessions' until the key is empty", () => {
    legacy({ one: ["a", "", 5, null, "x".repeat(1001), "x".repeat(1000), "a"], two: ["b"] });
    expect(legacyDisabledZones("one")).toEqual(["a", "x".repeat(1000)]);
    forgetLegacyDisabledZones("one");
    expect(JSON.parse(store.get("disabledZones")!)).toEqual({ two: ["b"] });
    expect(legacyDisabledZones("one")).toEqual([]);
    forgetLegacyDisabledZones("two");
    expect(store.has("disabledZones")).toBe(false);
  });

  it("reads nothing from a corrupt entry, and drops it", () => {
    legacy("{");
    expect(legacyDisabledZones("one")).toEqual([]);
    forgetLegacyDisabledZones("one");
    expect(store.has("disabledZones")).toBe(false);
    legacy({ one: "a" });
    expect(legacyDisabledZones("one")).toEqual([]);
  });

  it("drops a discarded session's entry", () => {
    legacy({ one: ["a"] });
    discardSessionData("one");
    expect(store.has("disabledZones")).toBe(false);
  });

  describe("on session load", () => {
    let session: Partial<GameSessionSummary>;
    const patches = () => requests.map((r) => JSON.parse(r.body as string));

    beforeEach(() => {
      // What a load needs to read the details as a session; the server
      // applies each change it is sent.
      session = { id: "one", gameId: "game", gameRevisionId: "rev", name: "One" };
      session.disabledZoneIds = [];
      const server = serveLoads(session);
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, options?: RequestInit) => {
          if (options?.method === "PATCH" && session.disabledZoneIds)
            session.disabledZoneIds = applyZonesDelta(session.disabledZoneIds, changeOf(options));
          return server(url, options);
        }),
      );
    });

    it("adds them to the session's own, whatever it has", async () => {
      session.disabledZoneIds = ["c", "a"];
      legacy({ one: ["a", "b", ""] });
      const loaded = await loadSessionContent("one", "user");
      // Queued durably before the device's copy is gone, without what the
      // session already has.
      expect(getPendingEvents("one")).toMatchObject([
        { type: "zones.disabled", payloadJson: delta(["b"]) },
      ]);
      expect(store.has("disabledZones")).toBe(false);
      setDisabledZonesBase("one", loaded.session.disabledZoneIds);
      expect(board()).toEqual(["a", "b", "c"]);
      await vi.waitFor(() => expect(patches()).toMatchObject([delta(["b"])]));
    });

    // The board first opened on this build without the server: it shows
    // the device's list, which a load adds to the session later.
    describe("after a zone of theirs was enabled without the server", () => {
      const stored = () => JSON.parse(store.get("disabledZones") ?? "{}");

      beforeEach(async () => {
        legacy({ one: ["a", "b"] });
        setDisabledZonesBase("one", legacyDisabledZones("one"));
        vi.mocked(fetch).mockImplementationOnce(async () => offline());
        saveDisabledZonesDelta("one", delta([], ["a"]));
        await flushDisabledZonesSave("one").catch(() => {});
        expect(disabledStations.get()).toEqual(["b"]);
      });

      it("adds the rest, not the zone enabled since", async () => {
        expect(stored()).toEqual({ one: ["b"] });
        // A reload, still without the server, shows the same.
        setDisabledZonesBase("one", legacyDisabledZones("one"));
        expect(disabledStations.get()).toEqual(["b"]);
        // Back online, the load sends the enable, then adds the list.
        await flushPendingEvents("one");
        await loadSessionContent("one", "user");
        await flushPendingEvents("one");
        expect(session.disabledZoneIds).toEqual(["b"]);
        expect(patches()).toMatchObject([delta([], ["a"]), delta(["b"])]);
        expect(store.has("disabledZones")).toBe(false);
      });

      it("adds nothing once every zone of theirs was enabled", async () => {
        saveDisabledZonesDelta("one", delta([], ["b"]));
        await flushDisabledZonesSave("one");
        expect(store.has("disabledZones")).toBe(false);
        await loadSessionContent("one", "user");
        await flushPendingEvents("one");
        expect(session.disabledZoneIds).toEqual([]);
      });

      it("still adds a zone enabled and disabled again before it was saved", async () => {
        vi.useFakeTimers();
        saveDisabledZonesDelta("one", delta([], ["b"]));
        saveDisabledZonesDelta("one", delta(["b"]));
        await vi.advanceTimersByTimeAsync(1000);
        expect(stored()).toEqual({ one: ["b"] });
      });
    });

    it.each([
      ["sends nothing when the session has them all", { disabledZoneIds: ["a"] }, false],
      ["keeps a spectator's on the device, unsent", { role: "viewer" as const }, true],
      [
        "keeps them while the server doesn't sync disabled zones",
        { disabledZoneIds: undefined },
        true,
      ],
    ])("%s", async (_, details, kept) => {
      Object.assign(session, details);
      legacy({ one: ["a"] });
      await loadSessionContent("one", "user");
      expect(getPendingEvents("one")).toEqual([]);
      expect(requests).toEqual([]);
      expect(store.has("disabledZones")).toBe(kept);
    });
  });
});
