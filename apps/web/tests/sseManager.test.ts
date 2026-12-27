import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  FakeEventSource,
  hangs,
  memoryStorage,
  quietConsole,
  status,
  tick,
} from "./helpers/browserFakes";
import { edit, q, serverEvent, snapshot, stroke, wire } from "./helpers/sessionFixtures";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", memoryStorage(store));
vi.stubGlobal("EventSource", FakeEventSource);
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);

import { strokes } from "@/annotations/hooks/useAnnotationStore";
import { activeSessionData, activeSessionId } from "@/lib/activeSession";
import { disabledStations, questions, syncStatus } from "@/lib/context";
import { onDisabledZonesEdit } from "@/lib/disabledZones";
import {
  cacheDisabledZones,
  enqueueEvent,
  getCachedSession,
  getPendingEvents,
  markEventFailed,
  setCachedSession,
} from "@/lib/eventQueue";
import { isQuestionSaveSuppressed } from "@/lib/questionSaveSuppress";
import {
  cancelPendingDisabledZonesSave,
  cancelPendingQuestionSave,
  saveDisabledZonesDelta,
  saveQuestionsDebounced,
  setDisabledZonesBase,
} from "@/lib/sessionState";
import { startSSE, stopSSE } from "@/lib/sseManager";
import { onQuestionsSaved, refreshSyncCounts, sendPendingEvent } from "@/lib/syncManager";

import { forbidden, notTheSession, sessionNotFound } from "./apiResponses";

const SID = "sse-test-session";
const es = () => FakeEventSource.last!;
// Each event a sequence after the last, unless given one.
let seq = 0;
const ev = (type: string, payloadJson: unknown, overrides = {}) =>
  serverEvent(SID, type, payloadJson, { sequence: ++seq, ...overrides });
const send = (type: string, payloadJson: unknown, overrides = {}) =>
  es().send(ev(type, payloadJson, overrides));
const drawn = (uuid: string, sequence = 1) => ev("stroke.create", stroke(uuid), { sequence });
const strokeIds = () => strokes.get().map((s) => s.properties.clientUuid);
const replayPage = (events: unknown[] = []) => Response.json({ events, nextAfter: null });
const answerAll = (answer: () => Response) => mockFetch.mockImplementation(async () => answer());
const keep = (overrides = {}) => setCachedSession(snapshot(SID, overrides));
const ours = q(1);
const theirs = q(2);
const queueList = (replacementId: string, list = [ours]) =>
  enqueueEvent(
    edit(
      SID,
      "questions.replace",
      { replacementId, questions: wire(list, `q-${replacementId}`) },
      `questions-replace-${replacementId}`,
    ),
  );
const listEvent = (replacementId: string, list: unknown[], sequence: number, overrides = {}) =>
  ev(
    "questions.replace",
    { replacementId, questions: wire(list, replacementId) },
    { sequence, ...overrides },
  );

beforeEach(() => {
  seq = 0;
  store.clear();
  FakeEventSource.all = [];
  mockFetch.mockReset();
  strokes.set([]);
  questions.set([]);
  disabledStations.set([]);
  syncStatus.set("synced");
  quietConsole();
});
afterEach(() => {
  stopSSE();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("the stream", () => {
  test("opens with credentials, replaces the previous one, and is live while open", () => {
    expect(() => stopSSE()).not.toThrow();
    startSSE(SID);
    const first = es();
    expect(first).toMatchObject({
      url: `http://localhost:3001/sessions/${SID}/stream`,
      withCredentials: true,
    });
    startSSE("other-session");
    expect(first.close).toHaveBeenCalledOnce();
    expect(es()).not.toBe(first);
    const second = es();
    for (const end of [() => second.fail(), stopSSE]) {
      second.open();
      expect(syncStatus.get()).toBe("live");
      end();
      expect(syncStatus.get()).toBe("synced");
    }
    expect(second.close).toHaveBeenCalledOnce();
    // An error leaves a status other than live alone.
    syncStatus.set("offline");
    startSSE(SID);
    es().fail();
    expect(syncStatus.get()).toBe("offline");
  });

  test("onopen delivers edits that failed while disconnected", async () => {
    markEventFailed(
      SID,
      enqueueEvent(edit(SID, "hider.update", { hiderLat: 1, hiderLng: 2 })).localId,
    );
    mockFetch.mockImplementation(async (url: string) =>
      url.includes("/events?") ? replayPage() : status(200),
    );
    startSSE(SID);
    es().open();
    await vi.waitFor(() => expect(getPendingEvents(SID)).toEqual([]));
    expect(mockFetch).toHaveBeenCalledWith(
      `http://localhost:3001/sessions/${SID}`,
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  test("stays live after a save while the stream is open, not after it drops", async () => {
    answerAll(replayPage);
    startSSE(SID);
    es().open();
    await tick(20);
    for (const [then, expected] of [
      [() => {}, "live"],
      [() => es().fail(), "synced"],
    ] as Array<[() => void, string]>) {
      then();
      syncStatus.set("syncing");
      refreshSyncCounts(SID);
      expect(syncStatus.get()).toBe(expected);
    }
  });

  test("offers the game's new revision, and stops once the session is on it", () => {
    activeSessionData.set({
      id: SID,
      gameRevisionId: "rev-1",
      currentRevision: 1,
      hasNewerRevision: false,
    } as Parameters<typeof activeSessionData.set>[0]);
    startSSE(SID);
    const revision = (gameRevisionId: string, revision: number) =>
      es().send({ type: "game.revision-changed", payloadJson: { gameRevisionId, revision } });
    revision("rev-2", 2);
    expect(activeSessionData.get()).toMatchObject({ currentRevision: 2, hasNewerRevision: true });
    revision("rev-1", 1);
    expect(activeSessionData.get()).toMatchObject({ currentRevision: 1, hasNewerRevision: false });
    activeSessionData.set(null);
  });
});

describe("events", () => {
  test("strokes are added once each, and erased when present", () => {
    strokes.set([stroke("existing"), stroke("del-me")]);
    startSSE(SID);
    for (const id of ["new-one", "existing", "new-one"]) send("stroke.create", stroke(id));
    send("stroke.delete", { clientUuid: "del-me" });
    send("stroke.delete", { clientUuid: "absent" });
    expect(strokeIds()).toEqual(["existing", "new-one"]);
  });

  test("another player's question list replaces the board", () => {
    startSSE(SID);
    send("questions.replace", {
      questions: wire([q(1, { lat: 0, lng: 0, radius: 50, within: true })]),
    });
    expect(questions.get()).toEqual([q(1, { lat: 0, lng: 0, radius: 50, within: true })]);
  });

  test("settles a question held for a decision once another player's list agrees with ours", () => {
    const mine = q(1, { label: "mine" });
    const held = (key: number, mineAt: unknown) => ({
      key,
      kind: "both-changed",
      mine: mineAt,
      theirs: q(key, { label: "theirs" }),
      base: q(key),
      baseSequence: 0,
      theirsSequence: 0,
      detectedAt: 1,
    });
    store.set(
      `taibled-conflicts-${SID}`,
      JSON.stringify([held(1, mine), held(2, q(2, { label: "mine 2" }))]),
    );
    startSSE(SID);
    send("questions.replace", { questions: wire([mine, q(2, { label: "newer" })]) });
    // q(1) agrees now; q(2) changed again, and is asked about anew.
    expect(JSON.parse(store.get(`taibled-conflicts-${SID}`)!)).toMatchObject([
      { key: 2, theirs: { data: { label: "newer" } }, theirsSequence: 1, changedAgain: true },
    ]);
  });

  test("a replay page of several replaces cannot swallow the next local edit", async () => {
    answerAll(() => replayPage([listEvent("r-1", [q(1)], 1), listEvent("r-2", [q(2)], 2)]));
    startSSE(SID);
    es().open();
    await vi.waitFor(() => expect(questions.get()).toEqual([q(2)]));
    // Both sets render once; neither may be saved back, and nothing may
    // be left over to suppress the player's next edit.
    expect(isQuestionSaveSuppressed(questions.get())).toBe(true);
    expect(isQuestionSaveSuppressed([...questions.get()])).toBe(false);
  });

  describe("the echo of our own list", () => {
    const echo = (local: ReturnType<typeof queueList>) =>
      send("questions.replace", local.payloadJson, { clientUuid: local.clientUuid, sequence: 1 });

    test("says our list was saved, and another player's list right after it shows", () => {
      questions.set([ours]);
      const local = queueList("r-ours");
      const saved: unknown[] = [];
      const stop = onQuestionsSaved((s) => saved.push(s));
      startSSE(SID);
      // The echo of our PUT arrives before the PUT's response: the History refreshes on it...
      echo(local);
      stop();
      expect(saved).toMatchObject([{ sessionId: SID, sequence: 1, saved: [ours] }]);
      // ...and another player's replace lands right after it.
      es().send(listEvent("r-theirs", [theirs], 2));
      expect(questions.get()).toEqual([theirs]);
      expect(getPendingEvents(SID)).toEqual([]);
    });

    test("isn't applied over a newer local edit", () => {
      const local = queueList("r-ours");
      // The player edits again before the echo of the first save arrives.
      questions.set([ours, theirs]);
      startSSE(SID);
      echo(local);
      expect(questions.get()).toEqual([ours, theirs]);
      expect(getPendingEvents(SID)).toEqual([]);
    });
  });

  test.each([
    ["waits in the debounce", () => saveQuestionsDebounced(SID, [ours])],
    ["is queued", () => queueList("r-local", [])],
  ])("another player's list is skipped while our own edit %s", (_, ownEdit) => {
    questions.set([ours]);
    ownEdit();
    startSSE(SID);
    es().send(listEvent("r-theirs", [theirs], 1));
    expect(questions.get()).toEqual([ours]);
    cancelPendingQuestionSave(SID);
  });
});

describe("zones.disabled", () => {
  // Sequences 1, 2, 3... as they come.
  const zones = (ids: string[], overrides = {}) =>
    send("zones.disabled", { disabledZoneIds: ids }, overrides);
  const queueDelta = (disableZoneIds: string[], enableZoneIds: string[] = []) =>
    enqueueEvent(edit(SID, "zones.disabled", { disableZoneIds, enableZoneIds }));
  const shown = () => [...disabledStations.get()].sort();
  const keepZones = (overrides = {}) => keep({ disabledZoneIds: [], ...overrides });

  beforeEach(() => {
    cancelPendingDisabledZonesSave();
    setDisabledZonesBase(SID, []);
  });
  afterEach(() => cancelPendingDisabledZonesSave());

  test("applies another player's zones without saving them, and ignores a malformed list", () => {
    const edits = vi.fn();
    const stop = onDisabledZonesEdit(edits);
    startSSE(SID);
    zones(["a", "b"]);
    send("zones.disabled", { disabledZoneIds: null });
    stop();
    expect(disabledStations.get()).toEqual(["a", "b"]);
    expect(edits).not.toHaveBeenCalled();
    expect(getPendingEvents(SID)).toEqual([]);
  });

  test("shows another player's zones while our own save is on its way; our echo changes nothing", () => {
    keepZones();
    queueDelta(["mine"]);
    setDisabledZonesBase(SID, []);
    expect(disabledStations.get()).toEqual(["mine"]);
    startSSE(SID);
    // Committed before ours: it doesn't have our zone yet.
    zones(["theirs"]);
    expect(shown()).toEqual(["mine", "theirs"]);
    // The kept copy has the server's list, not our unsaved change.
    expect(getCachedSession(SID)).toMatchObject({
      disabledZoneIds: ["theirs"],
      disabledZonesSequence: 1,
    });
    const before = disabledStations.get();
    zones(["mine", "theirs"]);
    expect(disabledStations.get()).toBe(before);
    // Our save is still queued, unchanged: nothing was reverted.
    expect(getPendingEvents(SID)).toMatchObject([
      { payloadJson: { disableZoneIds: ["mine"], enableZoneIds: [] } },
    ]);
  });

  test.each([
    [
      "keeps an edit still waiting in the debounce on top",
      [],
      () => {
        saveDisabledZonesDelta(SID, { disableZoneIds: ["mine"], enableZoneIds: [] });
      },
      ["theirs"],
      ["mine", "theirs"],
    ],
    [
      "keeps a zone we enabled hidden from an update that still has it",
      ["a", "b"],
      () => queueDelta([], ["a"]),
      ["a", "b", "c"],
      ["b", "c"],
    ],
    [
      "shows another player enabling a zone, with our disable kept",
      ["a", "c"],
      () => queueDelta(["b"]),
      ["c"],
      ["b", "c"],
    ],
  ])("%s", (_, base, ownEdit, incoming, expected) => {
    setDisabledZonesBase(SID, base);
    ownEdit();
    setDisabledZonesBase(SID, base);
    startSSE(SID);
    zones(incoming);
    expect(shown()).toEqual(expected);
  });

  test("our own echo takes our change out of the queue; then the board follows others", () => {
    const own = queueDelta(["a"]);
    startSSE(SID);
    zones(["a"], { clientUuid: own.clientUuid });
    expect(getPendingEvents(SID)).toEqual([]);
    zones([]);
    expect(disabledStations.get()).toEqual([]);
  });

  test("skips a list older than the one the board is made from", () => {
    // The reply to a save of ours brought the list as of event 2 before the stream got there.
    setDisabledZonesBase(SID, ["mine", "theirs"], 2);
    startSSE(SID);
    zones(["theirs"]);
    expect(disabledStations.get()).toEqual(["mine", "theirs"]);
    zones(["mine", "theirs"]);
    zones(["mine"]);
    expect(disabledStations.get()).toEqual(["mine"]);
  });

  test("leaves a later list another tab's save put in the copy kept here", () => {
    keepZones({ disabledZonesSequence: 0 });
    setDisabledZonesBase(SID, [], 0);
    startSSE(SID);
    // The tab this one took the session over from: its save was on its way, and is answered now.
    cacheDisabledZones(SID, ["theirs"], 2);
    // Something else changes before the stream brings that list here.
    send("planning.toggle", { enabled: true });
    expect(getCachedSession(SID)).toMatchObject({
      disabledZoneIds: ["theirs"],
      disabledZonesSequence: 2,
      lastSequence: 1,
    });
    zones(["theirs"]);
    zones([]);
    expect(getCachedSession(SID)).toMatchObject({ disabledZoneIds: [], disabledZonesSequence: 3 });
  });
});

describe("gap fill", () => {
  test("replays from the kept sequence on each open, holding live events until it's done", async () => {
    keep({ lastSequence: 10 });
    const replay = Promise.withResolvers<void>();
    mockFetch.mockImplementation(async () => {
      await replay.promise;
      return replayPage([drawn("gap", 11)]);
    });
    startSSE(SID);
    es().open();
    es().fail();
    es().open();
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0][0]).toContain(`/sessions/${SID}/events?after=10`);
    // While gap fill is in flight, a live event is held, not yet applied.
    es().send(drawn("live", 12));
    expect(strokes.get()).toEqual([]);
    replay.resolve();
    await tick(20);
    expect(strokeIds()).toEqual(["gap", "live"]);
  });

  test("a long one asks for more at a time and shows only each page's last question list", async () => {
    const list = (questions: unknown[], sequence: number) =>
      ev("questions.replace", { questions: wire(questions as never) }, { sequence });
    const pages: Record<string, unknown> = {
      "after=0&limit=50": {
        events: [list([ours], 1), drawn("s", 2), list([ours, theirs], 3)],
        nextAfter: 3,
      },
      "after=3&limit=250": { events: [list([ours], 4), list([theirs], 5)], nextAfter: null },
    };
    mockFetch.mockImplementation(async (url: string) => Response.json(pages[url.split("?")[1]]));
    keep();
    const shown: unknown[] = [];
    const stop = questions.listen((list) => shown.push(list.map(({ key }) => key)));
    startSSE(SID);
    es().open();
    await vi.waitFor(() => expect(getCachedSession(SID)?.lastSequence).toBe(5));
    stop();
    expect(shown).toEqual([[1, 2], [2]]);
    expect(strokeIds()).toEqual(["s"]);
    expect(getCachedSession(SID)?.questions).toEqual([theirs]);
  });

  test("a gap fill for A ending after a switch to B doesn't touch B", async () => {
    for (const sid of ["session-a", "session-b"]) setCachedSession(snapshot(sid));
    const late = Promise.withResolvers<void>();
    mockFetch.mockImplementation(async (url: string) => {
      if (!url.includes("session-a")) return replayPage();
      await late.promise;
      return replayPage([serverEvent("session-a", "stroke.create", stroke("from-a"))]);
    });
    startSSE("session-a");
    es().open();
    startSSE("session-b");
    es().open();
    late.resolve();
    await tick(20);
    expect(strokes.get()).toEqual([]);
    expect(getCachedSession("session-b")?.strokes).toEqual([]);
  });

  test("an old replay cannot roll back newer live state, nor a late create bring back an erased stroke", () => {
    keep({ lastSequence: 9 });
    startSSE(SID);
    es().send(drawn("newer-live", 10));
    es().send(drawn("older-replay", 4));
    expect(strokeIds()).toEqual(["newer-live"]);
    send("stroke.delete", { clientUuid: "newer-live" }, { sequence: 11 });
    send("stroke.delete", { clientUuid: "erased" }, { sequence: 12 });
    es().send(drawn("erased", 13));
    expect(strokes.get()).toEqual([]);
  });

  test("a live event that skips one is held while the gap is filled", async () => {
    keep({ lastSequence: 5 });
    mockFetch.mockImplementation(async (url: string) =>
      replayPage(url.includes("/events?after=5") ? [drawn("intermediate-6", 6)] : []),
    );
    startSSE(SID);
    es().send(drawn("jumped-7", 7));
    await tick(20);
    expect(strokeIds()).toEqual(["intermediate-6", "jumped-7"]);
  });

  test("an obsolete replay cannot drain live events before the latest reconnect catches up", async () => {
    const [first, second] = [Promise.withResolvers(), Promise.withResolvers()];
    mockFetch.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    startSSE(SID);
    es().open();
    es().send(drawn("second", 2));
    es().open();
    first.resolve(replayPage());
    await tick(20);
    expect(strokes.get()).toEqual([]);
    second.resolve(replayPage([drawn("first", 1)]));
    await tick(20);
    expect(strokeIds()).toEqual(["first", "second"]);
  });

  test("a failed replay does not apply a jumped live event before retry succeeds", async () => {
    vi.useFakeTimers();
    mockFetch
      .mockResolvedValueOnce(status(503))
      .mockResolvedValueOnce(replayPage([drawn("first", 1)]));
    startSSE(SID);
    es().open();
    es().send(drawn("second", 2));
    await tick(20);
    expect(strokes.get()).toEqual([]);
    expect(syncStatus.get()).toBe("offline");
    await vi.advanceTimersByTimeAsync(3000);
    expect(strokeIds()).toEqual(["first", "second"]);
  });
});

describe("stream and replay recovery", () => {
  beforeEach(() => vi.useFakeTimers());
  async function expectFetches(ms: number, n: number) {
    await vi.advanceTimersByTimeAsync(ms);
    expect(mockFetch).toHaveBeenCalledTimes(n);
  }

  test("reopens a stream that closed for good, backing off until one opens", async () => {
    answerAll(replayPage);
    startSSE(SID);
    const first = es();
    first.open();
    await vi.advanceTimersByTimeAsync(0);
    first.fail(true);
    await vi.advanceTimersByTimeAsync(2999);
    expect(es()).toBe(first);
    await vi.advanceTimersByTimeAsync(1);
    const second = es();
    expect(second).not.toBe(first);
    expect(mockFetch).toHaveBeenCalledWith(
      `http://localhost:3001/sessions/${SID}/events/cursor`,
      expect.objectContaining({ credentials: "include" }),
    );
    // Still failing: wait twice as long.
    second.fail(true);
    await vi.advanceTimersByTimeAsync(5999);
    expect(es()).toBe(second);
    await vi.advanceTimersByTimeAsync(1);
    const third = es();
    expect(third).not.toBe(second);
    // A stream that opens resets the backoff.
    third.open();
    expect(syncStatus.get()).toBe("live");
    third.fail(true);
    await vi.advanceTimersByTimeAsync(3000);
    expect(es()).not.toBe(third);
  });

  test("keeps backing off without opening a stream while the server is down", async () => {
    answerAll(() => status(502));
    startSSE(SID);
    const stream = es();
    stream.fail(true);
    // 3 + 6 + 12 + 24 seconds, then every 30.
    await expectFetches(45_000, 4);
    await expectFetches(29_999, 4);
    await expectFetches(1, 5);
    expect(es()).toBe(stream);
  });

  test.each([
    [404, "a closed stream", sessionNotFound, 3000],
    [403, "a closed stream", forbidden, 3000],
    [404, "gap fill", sessionNotFound, 0],
    [403, "gap fill", forbidden, 0],
  ])("stops and reports the session when it answers %i to %s", async (code, _, answer, wait) => {
    const onUnavailable = vi.fn();
    answerAll(answer);
    startSSE(SID, onUnavailable);
    const stream = es();
    if (wait) stream.fail(true);
    else stream.open();
    await vi.advanceTimersByTimeAsync(wait);
    expect(onUnavailable).toHaveBeenCalledExactlyOnceWith(code);
    expect(stream.close).toHaveBeenCalled();
    expect(es()).toBe(stream);
    expect(syncStatus.get()).not.toBe("live");
    await expectFetches(120_000, 1);
  });

  test.each(notTheSession)(
    "keeps reconnecting a closed stream, and replaying, after %s",
    async (_, answer) => {
      const onUnavailable = vi.fn();
      answerAll(answer);
      startSSE(SID, onUnavailable);
      const stream = es();
      stream.fail(true);
      // 3 + 6 seconds.
      await expectFetches(9000, 2);
      expect(stream.close).not.toHaveBeenCalled();
      answerAll(replayPage);
      await vi.advanceTimersByTimeAsync(12_000);
      expect(es()).not.toBe(stream);

      mockFetch.mockReset();
      answerAll(answer);
      es().open();
      await expectFetches(0, 1);
      expect(syncStatus.get()).toBe("offline");
      await expectFetches(3000, 2);
      answerAll(replayPage);
      await vi.advanceTimersByTimeAsync(6000);
      expect(syncStatus.get()).toBe("live");
      expect(onUnavailable).not.toHaveBeenCalled();
    },
  );

  // Mobile data that died without a reset: the request never answers.
  test("gives up on a replay page that never comes, and replays again", async () => {
    mockFetch.mockImplementationOnce(hangs).mockImplementation(async () => replayPage());
    startSSE(SID);
    es().open();
    await expectFetches(44_999, 1);
    // Aborted at 45 seconds; replayed again 3 seconds later.
    await expectFetches(3_001, 2);
    expect(syncStatus.get()).toBe("live");
  });

  test("gives up on a reconnect check that never answers, and checks again", async () => {
    mockFetch.mockImplementationOnce(hangs).mockImplementation(async () => replayPage());
    startSSE(SID);
    const stream = es();
    stream.fail(true);
    // Checked after 3 seconds, given up after 45 more, then 6 later.
    await expectFetches(3_000 + 44_999, 1);
    await expectFetches(1 + 6_000, 2);
    expect(es()).not.toBe(stream);
  });

  test("backs off between failed gap fills and resets once one completes", async () => {
    answerAll(() => status(503));
    startSSE(SID);
    es().open();
    // Retries after 3, 6 and 12 seconds.
    for (const [ms, n] of [
      [0, 1],
      [3000, 2],
      [5999, 2],
      [1, 3],
    ])
      await expectFetches(ms, n);
    answerAll(replayPage);
    await expectFetches(12_000, 4);
    expect(syncStatus.get()).toBe("live");
    // The next failure starts from the shortest delay again.
    answerAll(() => status(503));
    es().open();
    await expectFetches(0, 5);
    await expectFetches(3000, 6);
  });
});

// A save of ours answered at a sequence the stream has gone past: the board
// catches up by reading the server's list (see runCatchUp in sseManager).
// From the 2026-11-03 release audit (SYNC-02, SYNC-06).
describe("catching up after our own save", () => {
  const CID = "catch-up-session";
  // Our list [Q1] landed at 1, its answer lost; another player's [Q1, Q2] at 2.
  // A reload started the stream from 2, with ours still queued.
  function lostAnswer() {
    setCachedSession(
      snapshot(CID, {
        questions: [q(1)],
        serverQuestions: { sequence: 0, questions: [] },
        lastSequence: 2,
      }),
    );
    questions.set([q(1)]);
    return enqueueEvent(
      edit(
        CID,
        "questions.replace",
        { replacementId: "lost", base: { sequence: 0, questions: [] }, questions: wire([q(1)]) },
        "questions-replace-lost",
      ),
    );
  }
  // The retry is answered as the duplicate it is; the read answers `first()`, then the list.
  async function retry(
    first: (url: string, init?: RequestInit) => Promise<Response> = async () => serverList(),
  ) {
    let reads = 0;
    mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === "PUT") return Response.json({ sequence: 1, duplicate: true });
      return ++reads > 1 ? serverList() : first(url, init);
    });
    const event = lostAnswer();
    startSSE(CID);
    await sendPendingEvent(event);
    return () => reads;
  }
  const serverList = () => Response.json({ sequence: 2, questions: wire([q(1), q(2)]) });

  beforeEach(() => {
    activeSessionId.set(CID);
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
  });
  afterEach(() => {
    activeSessionId.set("");
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
  });

  test("keeps the board it shows with its base, for a reload before the next event", async () => {
    await retry();
    await tick();
    expect(questions.get()).toEqual([q(1), q(2)]);
    expect(getCachedSession(CID)).toMatchObject({
      serverQuestions: { sequence: 2, questions: [q(1), q(2)] },
      questions: [q(1), q(2)],
    });
  });

  test("gives up on a read that never answers, and reads again", async () => {
    vi.useFakeTimers();
    const reads = await retry(hangs);
    await vi.advanceTimersByTimeAsync(44_999);
    expect(reads()).toBe(1);
    expect(questions.get()).toEqual([q(1)]);
    // Aborted at 45 seconds; read again 3 seconds later.
    await vi.advanceTimersByTimeAsync(3_001);
    expect(reads()).toBe(2);
    expect(questions.get()).toEqual([q(1), q(2)]);
  });

  test("reads again after a proxy's 403", async () => {
    vi.useFakeTimers();
    const reads = await retry(
      async () =>
        new Response("<html>Access denied</html>", {
          status: 403,
          headers: { "content-type": "text/html" },
        }),
    );
    await vi.advanceTimersByTimeAsync(3_000);
    expect(reads()).toBe(2);
    expect(questions.get()).toEqual([q(1), q(2)]);
  });
});
