import type { GameDefinition } from "@searchlight/shared";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { setActiveGameDefinition } from "@/game-definition/store";
import { activeSessionId, offlineUserId, verifiedUserId } from "@/lib/activeSession";
import { gameDefinitionReady, questions } from "@/lib/context";
import {
  applyUnsyncedEvents,
  boardPaintedFromSnapshot,
  discardSessionData,
  getCachedSession,
  getPendingEvents,
  questionsBase,
  setBoardBase,
  setCachedSession,
} from "@/lib/eventQueue";
import {
  isConflictVersionSupported,
  lookUpConflictAuthors,
  type QuestionConflict,
  questionConflictArrivals,
  questionConflicts,
  reconcileQuestionConflicts,
  recordQuestionConflicts,
  resolveAllQuestionConflicts,
  resolveQuestionConflict,
  setQuestionDecisionsPossible,
  showMergedSave,
  trackBoardQuestions,
} from "@/lib/questionConflicts";
import { isQuestionSaveSuppressed, suppressQuestionSave } from "@/lib/questionSaveSuppress";
import {
  cancelPendingQuestionSave,
  flushQuestionSave,
  hasScheduledQuestionSave,
  loadSessionContent,
  saveQuestionsDebounced,
  saveQuestionsToServer,
} from "@/lib/sessionState";
import { startSSE, stopSSE } from "@/lib/sseManager";
import {
  flushPendingEvents,
  onQuestionsSaved,
  type QuestionsSaved,
  startSyncManager,
  stopSyncManager,
} from "@/lib/syncManager";
import type { Questions } from "@/maps/schema";

// The browser globals these stub, the API's answers, and a fake server.

type Q = Questions[number];
const SID = "conflicts-session";
const store = new Map<string, string>();
const mockFetch = vi.fn();

// The server's event stream, opened by the tests that need it.
class MockEventSource {
  static last: MockEventSource | null = null;
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  readyState = 0;
  close = vi.fn();
  constructor() {
    MockEventSource.last = this;
  }
  static CLOSED = 2;
}

vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  get length() {
    return store.size;
  },
  key: (i: number) => [...store.keys()][i] ?? null,
});
vi.stubGlobal("fetch", mockFetch);
vi.stubGlobal("window", new EventTarget());
vi.stubGlobal("EventSource", MockEventSource);
vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));

const q = (key: number, label = String(key), extra: Record<string, unknown> = {}) =>
  ({ id: "radius", key, data: { label, ...extra } }) as unknown as Q;
const wire = (list: Questions) =>
  list.map((payloadJson, ordinal) => ({ clientUuid: `server-${ordinal}`, ordinal, payloadJson }));
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const conflict409 = () => json(409, { code: "QUESTIONS_CHANGED" });
const offline = () => new TypeError("Failed to fetch");
const putBodies = () =>
  mockFetch.mock.calls
    .filter(([, init]) => init?.method === "PUT")
    .map(([, init]) => JSON.parse(init.body as string));
// A queued or sent save of the question list, as these tests read it.
type Save = {
  questions: Array<{ payloadJson: Q }>;
  own?: Q[];
  base: { sequence: number };
  merged: { local: Q[]; base: { sequence: number } };
};
const payloadOf = (event: { payloadJson: unknown }) => event.payloadJson as Save;
const sent = (put: unknown) => (put as Save).questions.map((x) => x.payloadJson);
const labels = (list: readonly unknown[]) =>
  (list as Q[]).map((x) => `${x.key}:${(x.data as { label?: string }).label}`);

// The session as cached: its board and the server's list, both `list`.
function cache(list: Questions, sequence: number, userId = "u1") {
  setCachedSession({
    sessionId: SID,
    userId,
    strokes: [],
    questions: list,
    serverQuestions: { sequence, questions: list },
    lastSyncedAt: 1,
    lastSequence: sequence,
  });
}

// Puts `fn` in front of the fetch mock as it is; `inner` is that.
function around(
  fn: (url: string, init: RequestInit | undefined, inner: () => Promise<Response>) => unknown,
) {
  const inner = mockFetch.getMockImplementation()!;
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) =>
    fn(String(url), init, () => inner(url, init)),
  );
}

// Storage refuses what `full` says.
function fullStorage(full: (key: string, value: string) => boolean) {
  const setItem = localStorage.setItem.bind(localStorage);
  vi.spyOn(localStorage, "setItem").mockImplementation((key: string, value: string) => {
    if (full(key, value)) throw new DOMException("full", "QuotaExceededError");
    setItem(key, value);
  });
}

// The stream, from `after`, brings a list of ours saved at `sequence`.
function echo(after: number, sequence: number, list: Questions, clientUuid: string) {
  setCachedSession({ ...getCachedSession(SID)!, lastSequence: after });
  startSSE(SID);
  MockEventSource.last!.onmessage!({
    data: JSON.stringify({
      id: "echo",
      sequence,
      sessionId: SID,
      userId: "u1",
      type: "questions.replace",
      payloadJson: { questions: wire(list) },
      clientUuid,
      clientCreatedAt: "2026-01-01T00:00:00.000Z",
      serverReceivedAt: "2026-01-01T00:00:00.000Z",
    }),
  } as MessageEvent);
}

const servers: Array<{ release(): void }> = [];
// Releases whatever a test left on its way.
const releaseServers = () => servers.splice(0).forEach((server) => server.release());

// A server that refuses a stale base and knows the saves it has by their
// replacementId. `hold` keeps PUTs unanswered until released; `lose` loses
// the answer of a PUT that lands.
function fakeServer(seq: number, list: Questions, committed = new Map<string, number>()) {
  const server = {
    seq,
    list,
    committed,
    hold: false,
    lose: false,
    held: [] as Array<() => void>,
    changes: [] as Array<{
      sequence: number;
      userId: string;
      displayName: string;
      list: Questions;
    }>,
    // Another player saves a list.
    other(next: Questions, userId = "u2", displayName = "Alex") {
      server.seq += 1;
      server.list = next;
      server.changes.push({ sequence: server.seq, userId, displayName, list: next });
    },
    // `n` PUTs are held up on their way.
    arrived: (n = 1) => vi.waitFor(() => expect(server.held).toHaveLength(n)),
    release() {
      server.hold = false;
      server.held.splice(0).forEach((release) => release());
    },
  };
  mockFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (String(url).includes("/questions/changes")) {
      const params = new URL(String(url)).searchParams;
      const after = Number(params.get("after"));
      const until = params.has("until") ? Number(params.get("until")) : Infinity;
      const keys = params.get("keys")!.split(",").map(Number);
      return json(200, {
        changes: server.changes
          .filter((c) => c.sequence > after && c.sequence <= until)
          .map((c) => ({
            sequence: c.sequence,
            userId: c.userId,
            displayName: c.displayName,
            questions: c.list.filter((x) => keys.includes(x.key)),
          })),
      });
    }
    if (init?.method !== "PUT")
      return json(200, { questions: wire(server.list), sequence: server.seq });
    const body = JSON.parse(init.body as string);
    if (server.committed.has(body.replacementId)) {
      return json(200, { sequence: server.committed.get(body.replacementId), duplicate: true });
    }
    if (body.baseSequence < server.seq) return conflict409();
    // Held up on its way: it lands when released.
    if (server.hold) {
      await new Promise<void>((resolve) => server.held.push(resolve));
      if (body.baseSequence < server.seq) return conflict409();
    }
    server.seq += 1;
    server.list = sent(body);
    server.committed.set(body.replacementId, server.seq);
    server.changes.push({
      sequence: server.seq,
      userId: "u1",
      displayName: "Me",
      list: server.list,
    });
    if (server.lose) throw offline();
    return json(200, { sequence: server.seq });
  });
  servers.push(server);
  return server;
}
type FakeServer = ReturnType<typeof fakeServer>;

const keysIn = (list: readonly Q[]) => list.map((x) => x.key);
// The server's answers, in turn.
const answers = (...list: Array<Response | Error>) =>
  list.forEach((a) =>
    a instanceof Error ? mockFetch.mockRejectedValueOnce(a) : mockFetch.mockResolvedValueOnce(a),
  );
// Our save made on 4 meets theirs at 7, read and merged.
const merging = (theirs: Questions, ...then: Array<Response | Error>) =>
  answers(conflict409(), json(200, { questions: wire(theirs), sequence: 7 }), ...then);
// Offline from now on.
const goOffline = () => {
  mockFetch.mockReset();
  mockFetch.mockRejectedValue(offline());
};
const saveOffline = (list: Questions) => saveQuestionsToServer(SID, list).catch(() => {});
const changeLookups = () =>
  mockFetch.mock.calls.filter(([url]) => String(url).includes("/questions/changes"));
const held = () => questionConflicts.get();
const stored = (owner = "u1"): QuestionConflict[] =>
  JSON.parse(store.get(`taibled-conflicts-${SID}~${owner}`) ?? "[]");
const mineAndTheirs = () => stored().map((c) => labels([c.mine, c.theirs]));
const conflictsFull = () => fullStorage((key) => key.startsWith("taibled-conflicts-"));
const isList = (path: string, init?: RequestInit) =>
  path.endsWith("/questions") && init?.method !== "PUT";

function snapshot(list: Questions, sequence: number, userId = "u1") {
  cache(list, sequence, userId);
  questions.set(suppressQuestionSave([...list]));
  trackBoardQuestions(SID, list, false);
}

// The session at 4 with `list`, on its board and the server, and then
// another player's list, when given.
function start(list: Questions, theirs?: Questions, ...by: [] | [string, string]) {
  snapshot(list, 4);
  const server = fakeServer(4, list);
  if (theirs) server.other(theirs, ...by);
  return server;
}

// What SessionManager does when a merged save is answered: show it.
function showMergedSaves() {
  return onQuestionsSaved((saved) => {
    if (!saved.mergedWith || saved.sessionId !== activeSessionId.get()) return;
    showMergedSave(saved, { saveScheduled: hasScheduledQuestionSave(saved.sessionId) });
  });
}

// SessionManager's save effect, for the tests that follow the board as the
// app does: a set not suppressed is the player's edit, saved after the
// debounce (saveNow fires it at once).
function followBoard() {
  let stop: () => void;
  beforeEach(() => {
    stop = questions.listen((list) => {
      const edited = !isQuestionSaveSuppressed(list);
      trackBoardQuestions(SID, list, edited);
      if (edited) saveQuestionsDebounced(SID, list as Questions);
    });
  });
  afterEach(() => stop());
}
const saveNow = () => flushQuestionSave(SID).catch(() => {});
// The merged save of [1:mine, 2] on its way, they having saved `theirs`.
async function onItsWay(theirs: Questions, ours = [q(1, "mine"), q(2)]) {
  const server = start([q(1), q(2)], theirs);
  server.hold = true;
  questions.set(ours);
  return { server, first: saveNow() };
}
// Released, the board's save fires, and the queue goes out.
async function settle(server: { release(): void }, ...saving: Promise<unknown>[]) {
  server.release();
  await Promise.all(saving);
  await saveNow();
  await flushPendingEvents(SID);
}

// What SessionManager's save effect does with a board the player edited.
async function edit(list: Questions) {
  questions.set(list);
  trackBoardQuestions(SID, list, true);
  await saveQuestionsToServer(SID, list).catch(() => {});
}

// The board set by a decision is saved like any edit (SessionManager).
async function saveBoard() {
  trackBoardQuestions(SID, questions.get(), true);
  await saveQuestionsToServer(SID, questions.get()).catch(() => {});
}

// Our save of `list` lands, its answer lost.
async function lost(server: FakeServer, list: Questions) {
  server.lose = true;
  await saveQuestionsToServer(SID, list).catch(() => {});
  server.lose = false;
}

// The page reopened: the board painted from the snapshot, queued lists and all.
function reopen(painted = true) {
  questions.set(suppressQuestionSave(applyUnsyncedEvents(SID, getCachedSession(SID)!).questions));
  if (painted) boardPaintedFromSnapshot(SID);
  trackBoardQuestions(SID, questions.get(), false);
}

// The other player changed 1 at 5; we changed it too: held.
async function holdOne() {
  const server = start([q(1), q(2)], [q(1, "theirs"), q(2)]);
  await edit([q(1, "mine"), q(2)]);
  expect(held()).toHaveLength(1);
  return server;
}

const layer = (name: string) => ({
  name,
  enabledFor: ["matching", "measuring", "tentacle"],
  data: {
    type: "FeatureCollection",
    features: [10, 10.1].map((lng, i) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [lng, 50] },
      properties: { name: `${name} ${i}` },
    })),
  },
});
const game = (...layers: string[]) =>
  ({
    id: "conflicts",
    name: "Conflicts",
    serverId: "home-games",
    map: { center: [10, 50], playArea: { type: "FeatureCollection", features: [] } },
    hidingZones: {
      radius: 500,
      unit: "meters",
      features: { type: "FeatureCollection", features: [] },
    },
    radars: [500, 1000],
    features: layers.map(layer),
  }) as unknown as GameDefinition;
function playing(definition: GameDefinition) {
  setActiveGameDefinition(definition);
  gameDefinitionReady.set(true);
}

let stopShowing: () => void;

beforeEach(() => {
  store.clear();
  mockFetch.mockReset();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
  verifiedUserId.set("u1");
  offlineUserId.set(null);
  activeSessionId.set(SID);
  setQuestionDecisionsPossible(true);
  startSyncManager();
  stopShowing = showMergedSaves();
});

afterEach(async () => {
  // Nothing may stay on its way into the next test.
  releaseServers();
  cancelPendingQuestionSave();
  await flushPendingEvents(SID).catch(() => {});
  stopSSE();
  stopShowing();
  stopSyncManager();
  activeSessionId.set("");
  verifiedUserId.set(null);
  questions.set([]);
  gameDefinitionReady.set(false);
  setActiveGameDefinition(null);
  vi.restoreAllMocks();
});

describe("a question both sides changed", () => {
  test("is held before the merged list is sent, which has their version", async () => {
    const server = start([q(1), q(2)], [q(1, "theirs"), q(2)]);
    // The merged save never answers.
    server.hold = true;
    const arrivals = questionConflictArrivals.get();
    void saveQuestionsToServer(SID, [q(1, "mine"), q(2)]);
    await server.arrived();
    expect(labels(sent(putBodies().at(-1)))).toEqual(["1:theirs", "2:2"]);
    // Stored, and queued with the merged list, before that PUT.
    expect(stored()[0]).toMatchObject({
      key: 1,
      kind: "both-changed",
      mine: q(1, "mine"),
      theirs: q(1, "theirs"),
      base: q(1),
      mineAfterKey: null,
      theirsAfterKey: null,
      baseSequence: 4,
      theirsSequence: 5,
    });
    expect(labels(sent(getPendingEvents(SID)[0].payloadJson))).toEqual(["1:theirs", "2:2"]);
    expect(held()).toHaveLength(1);
    expect(questionConflictArrivals.get()).toBe(arrivals + 1);
    // Held conflicts aren't edits in the queue.
    expect(getPendingEvents(SID)).toHaveLength(1);
  });

  test("is held when the page goes away, without looking anything up", async () => {
    const server = start([q(1)], [q(1, "theirs")]);
    saveQuestionsDebounced(SID, [q(1, "mine")]);
    await flushQuestionSave(SID, true);
    expect(stored()).toHaveLength(1);
    expect(labels(server.list)).toEqual(["1:theirs"]);
    expect(changeLookups()).toHaveLength(0);
    const keepalive = mockFetch.mock.calls
      .filter(([, init]) => init?.method === "PUT")
      .map(([, init]) => init.keepalive);
    expect(keepalive).toEqual([true, true]);
  });

  test("isn't held when both made the same change, or only one side changed it", async () => {
    // Same answer on both; their edit to 2, our fold of 2; our edit to
    // 3, their fold of 3.
    const server = start(
      [q(1), q(2), q(3, "3", { collapsed: false })],
      [q(1, "same"), q(2, "theirs"), q(3, "3", { collapsed: true })],
    );
    await edit([q(1, "same"), q(2, "2", { collapsed: true }), q(3, "mine", { collapsed: false })]);
    expect(stored()).toEqual([]);
    expect(server.list).toEqual([
      q(1, "same"),
      q(2, "theirs", { collapsed: true }),
      q(3, "mine", { collapsed: true }),
    ]);
  });

  test("they removed and we edited: held, removed until decided", async () => {
    const server = start([q(1), q(2)], [q(2)]);
    await edit([q(1, "mine"), q(2)]);
    expect(labels(server.list)).toEqual(["2:2"]);
    expect(held()[0]).toMatchObject({
      kind: "they-deleted",
      mine: q(1, "mine"),
      theirs: null,
      mineAfterKey: null,
    });
    expect(held()[0]).not.toHaveProperty("theirsAfterKey");
  });

  test("we removed and they edited: held, kept until decided", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    await edit([q(1)]);
    expect(labels(server.list)).toEqual(["1:1", "2:theirs"]);
    expect(held()[0]).toMatchObject({
      kind: "we-deleted",
      mine: null,
      theirs: q(2, "theirs"),
      theirsAfterKey: 1,
    });
  });

  test("names who changed it, and an older API names nobody", async () => {
    start([q(1)], [q(1, "theirs")], "u3", "Alex");
    await edit([q(1, "mine")]);
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toEqual({ userId: "u3", displayName: "Alex", self: false });
    expect(String(changeLookups()[0][0])).toContain(
      `/sessions/${SID}/questions/changes?after=4&until=5&keys=1`,
    );

    // Ours, on another device.
    store.clear();
    start([q(1)], [q(1, "theirs")], "u1", "Me");
    await edit([q(1, "mine")]);
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toMatchObject({ userId: "u1", self: true });

    // No lookup on the server: unknown for good.
    store.clear();
    start([q(1)], [q(1, "theirs")]);
    around((url, _init, inner) => (url.includes("/changes") ? json(404, {}) : inner()));
    await edit([q(1, "mine")]);
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toBeNull();
  });

  test("is looked up again after a network error", async () => {
    start([q(1)], [q(1, "theirs")]);
    const inner = mockFetch.getMockImplementation()!;
    around((url, _init, inner) => {
      if (url.includes("/changes")) throw offline();
      return inner();
    });
    await edit([q(1, "mine")]);
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toBeUndefined();
    mockFetch.mockImplementation(inner);
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toMatchObject({ userId: "u2", displayName: "Alex" });
  });
});

describe("deciding", () => {
  test("keep mine, once the merged list is shown", async () => {
    const server = await holdOne();
    // The merged list shows: theirs.
    expect(labels(questions.get())).toEqual(["1:theirs", "2:2"]);
    resolveQuestionConflict(SID, 1, "mine");
    expect(held()).toEqual([]);
    expect(labels(questions.get())).toEqual(["1:mine", "2:2"]);
    await saveBoard();
    expect(labels(server.list)).toEqual(["1:mine", "2:2"]);
    expect(stored()).toEqual([]);
  });

  test("keep theirs changes nothing on the server", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    await edit([q(1), q(2, "mine")]);
    const seq = server.seq;
    const before = questions.get();
    resolveQuestionConflict(SID, 2, "theirs");
    expect(held()).toEqual([]);
    // Already shown: nothing to save.
    expect(questions.get()).toBe(before);
    expect(server.seq).toBe(seq);
  });

  for (const choice of ["mine", "theirs"] as const) {
    test(`keep ${choice} while the merged save is still unanswered`, async () => {
      const server = start([q(1), q(2)], [q(1, "theirs"), q(2)]);
      server.hold = true;
      questions.set([q(1, "mine"), q(2)]);
      const first = saveQuestionsToServer(SID, questions.get());
      await server.arrived();
      // The board still shows ours as first made.
      const board = questions.get();
      resolveQuestionConflict(SID, 1, choice);
      // Kept, it's set again so it's saved: the queued list has theirs.
      if (choice === "mine") expect(questions.get()).not.toBe(board);
      expect(labels(questions.get())).toEqual([`1:${choice}`, "2:2"]);
      const second = saveBoard();
      server.release();
      await Promise.all([first, second]);
      expect(labels(server.list)).toEqual([`1:${choice}`, "2:2"]);
      // And the board, once the merged list is shown, still has it.
      expect(labels(questions.get())).toEqual([`1:${choice}`, "2:2"]);
      if (choice === "mine") expect(stored()).toEqual([]);
    });
  }

  test("keep mine after a reload, the merged save's answer lost", async () => {
    const server = start([q(1), q(2)], [q(1, "theirs"), q(2)]);
    server.lose = true;
    await edit([q(1, "mine"), q(2)]);
    server.lose = false;
    // Reopened: the board shows the queued (merged) list, on its base.
    reopen();
    expect(labels(questions.get())).toEqual(["1:theirs", "2:2"]);
    expect(held()).toHaveLength(1);
    resolveQuestionConflict(SID, 1, "mine");
    await saveBoard();
    await flushPendingEvents(SID);
    expect(labels(server.list)).toEqual(["1:mine", "2:2"]);
  });

  test("asks again if theirs changed again before the decision landed", async () => {
    const server = await holdOne();
    resolveQuestionConflict(SID, 1, "mine");
    const arrivals = questionConflictArrivals.get();
    // They change it again before our decision is saved.
    server.other([q(1, "theirs again"), q(2)]);
    await saveBoard();
    expect(labels(server.list)).toEqual(["1:theirs again", "2:2"]);
    expect(held()).toHaveLength(1);
    expect(held()[0]).toMatchObject({ mine: q(1, "mine"), theirs: q(1, "theirs again") });
    expect(questionConflictArrivals.get()).toBe(arrivals + 1);
  });

  test("puts a question removed on one side back where it was", async () => {
    const server = start([q(1), q(2), q(3)], [q(1), q(3)]);
    await edit([q(1), q(2, "mine"), q(3)]);
    expect(labels(questions.get())).toEqual(["1:1", "3:3"]);
    resolveQuestionConflict(SID, 2, "mine");
    expect(labels(questions.get())).toEqual(["1:1", "2:mine", "3:3"]);
    await saveBoard();
    expect(labels(server.list)).toEqual(["1:1", "2:mine", "3:3"]);
  });

  test("all at once", async () => {
    const server = start([q(1), q(2), q(3)], [q(1, "theirs"), q(3, "theirs")]);
    await edit([q(1, "mine"), q(2, "mine"), q(3)]);
    // q(3): only they changed it.
    expect(held().map((c) => [c.key, c.kind])).toEqual([
      [1, "both-changed"],
      [2, "they-deleted"],
    ]);
    resolveAllQuestionConflicts(SID, "mine");
    expect(held()).toEqual([]);
    await saveBoard();
    expect(labels(server.list)).toEqual(["1:mine", "2:mine", "3:theirs"]);
  });

  test("keeps how the card is shown here", async () => {
    start([q(1)], [q(1, "theirs")]);
    await edit([q(1, "mine")]);
    // Folded meanwhile.
    await edit([q(1, "theirs", { collapsed: true })]);
    expect(held()).toHaveLength(1);
    resolveQuestionConflict(SID, 1, "mine");
    expect(questions.get()).toEqual([q(1, "mine", { collapsed: true })]);
  });

  test("doesn't touch a later change of theirs to the same version", async () => {
    const server = await holdOne();
    resolveQuestionConflict(SID, 1, "mine");
    await saveBoard();
    expect(labels(server.list)).toEqual(["1:mine", "2:2"]);
    // Later they set it back to theirs while we edit another question.
    server.other([q(1, "theirs"), q(2)]);
    await edit([q(1, "mine"), q(2, "edited")]);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:theirs", "2:edited"]);
    expect(labels(questions.get())).toEqual(["1:theirs", "2:edited"]);
  });
});

test("conflicts that can't be stored save ours, as before", async () => {
  const server = start([q(1)], [q(1, "theirs")]);
  conflictsFull();
  await edit([q(1, "mine")]);
  expect(labels(server.list)).toEqual(["1:mine"]);
  expect(held()).toEqual([]);
});

describe("a held conflict", () => {
  test("goes once the server has ours", async () => {
    await holdOne();
    reconcileQuestionConflicts(SID, [q(1, "mine"), q(2)], 99);
    expect(held()).toEqual([]);
  });

  test("is updated when theirs changes again", async () => {
    await holdOne();
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).not.toBeUndefined();
    reconcileQuestionConflicts(SID, [q(2), q(1, "newer")], 99);
    expect(held()[0]).toMatchObject({
      kind: "both-changed",
      theirs: q(1, "newer"),
      theirsSequence: 99,
      theirsAfterKey: 2,
      changedAgain: true,
    });
    expect(held()[0].author).toBeUndefined();
    reconcileQuestionConflicts(SID, [q(2)], 100);
    expect(held()[0]).toMatchObject({ kind: "they-deleted", theirs: null });
  });

  test("isn't touched by a list no newer than theirs", async () => {
    await holdOne();
    const before = held();
    reconcileQuestionConflicts(SID, [q(1, "mine"), q(2)], before[0].theirsSequence);
    expect(held()).toEqual(before);
  });

  test("is decided by the player's edit of it, not by a fold or an edit of another question", async () => {
    await holdOne();
    await edit([q(1, "theirs"), q(2, "edited")]);
    expect(held()).toHaveLength(1);
    await edit([q(1, "theirs", { collapsed: true }), q(2, "edited")]);
    expect(held()).toHaveLength(1);
    await edit([q(1, "edited"), q(2, "edited")]);
    expect(held()).toEqual([]);
  });

  test("belongs to the account and session it was held for", async () => {
    await holdOne();
    verifiedUserId.set("u2");
    expect(held()).toEqual([]);
    verifiedUserId.set("u1");
    expect(held()).toHaveLength(1);
    activeSessionId.set("another");
    expect(held()).toEqual([]);
    activeSessionId.set(SID);
    expect(held()).toHaveLength(1);
    // Loaded again, not new.
    const arrivals = questionConflictArrivals.get();
    verifiedUserId.set(null);
    verifiedUserId.set("u1");
    expect(questionConflictArrivals.get()).toBe(arrivals);
  });

  test("goes with the session's data", async () => {
    await holdOne();
    store.set(`taibled-conflicts-${SID}~u2`, store.get(`taibled-conflicts-${SID}~u1`)!);
    discardSessionData(SID);
    expect(held()).toEqual([]);
    expect(store.has(`taibled-conflicts-${SID}~u2`)).toBe(true);
    discardSessionData(SID, { allAccounts: true });
    expect([...store.keys()].filter((k) => k.startsWith("taibled-conflicts-"))).toEqual([]);
  });
});

describe("a question kind or version the game doesn't have", () => {
  const matching = (type: string, label?: string) =>
    ({ id: "matching", key: 5, data: { type, ...(label ? { label } : {}) } }) as unknown as Q;
  const museum = (label: string) => matching("matching-museum", label);

  test("a revision without the kind: not asked about, kept for a revision that has it", async () => {
    start([q(1), museum("base")], [q(1, "theirs"), museum("theirs")]);
    await edit([q(1, "mine"), museum("mine")]);
    expect(held().map((c) => c.key)).toEqual([1, 5]);
    playing(game("Airport"));
    expect(held().map((c) => c.key)).toEqual([1]);
    // Deciding all decides only what's asked.
    resolveAllQuestionConflicts(SID, "mine");
    expect(held()).toEqual([]);
    expect(stored().map((c) => c.key)).toEqual([5]);
    setActiveGameDefinition(game("Airport", "Museum"));
    expect(held().map((c) => c.key)).toEqual([5]);
  });

  test("a version the game doesn't support can't be kept, which would remove the question for everyone", async () => {
    const server = start([q(1), matching("matching-airport")], [q(1), matching("matching-zoo")]);
    await edit([q(1), matching("matching-museum")]);
    // The revision now played has no museums.
    playing(game("Airport", "Zoo"));
    const [conflict] = held();
    expect(isConflictVersionSupported(conflict, "mine")).toBe(false);
    expect(isConflictVersionSupported(conflict, "theirs")).toBe(true);
    resolveQuestionConflict(SID, 5, "mine");
    resolveAllQuestionConflicts(SID, "mine");
    expect(held()).toHaveLength(1);
    expect(server.list).toEqual([q(1), matching("matching-zoo")]);
    resolveQuestionConflict(SID, 5, "theirs");
    expect(held()).toEqual([]);
  });
});

// Two players editing the same session online, each save answered (or its
// answer held up, or lost). Nothing either does is lost or comes back, and
// nobody is asked anything: they never change the same question.
describe("two players editing online", () => {
  const keysOf = (list: readonly Q[]) => list.map((x) => x.key).sort((a, b) => a - b);

  test("editing and adding different questions, saves answered", async () => {
    const server = start([q(1), q(2), q(3)]);
    for (let round = 0; round < 4; round++) {
      // They edit question 2 and add one; we edit question 1 and add one.
      const set = (list: Questions, key: number, label: string) =>
        list.map((x) => (x.key === key ? q(key, label) : x));
      server.other([...set(server.list, 2, `theirs ${round}`), q(100 + round)]);
      await edit([...set(questions.get(), 1, `mine ${round}`), q(10 + round)]);
    }
    expect(stored()).toEqual([]);
    expect(keysOf(server.list)).toEqual([1, 2, 3, 10, 11, 12, 13, 100, 101, 102, 103]);
    expect(labels(server.list.filter((x) => x.key <= 2))).toEqual(["1:mine 3", "2:theirs 3"]);
    expect(keysOf(questions.get())).toEqual(keysOf(server.list));
  });

  test("removing different questions: they stay removed", async () => {
    const server = start([q(1), q(2), q(3), q(4)], [q(1), q(3, "theirs"), q(4)]);
    await edit([q(2), q(3), q(4)]);
    expect(keysOf(server.list)).toEqual([3, 4]);
    expect(stored()).toEqual([]);
  });

  test("editing while a merged save is on its way", async () => {
    // The case f097d6953 broke: their added question was removed.
    const server = start([q(1)], [q(1), q(3)]);
    server.hold = true;
    questions.set([q(1), q(2)]);
    const first = saveQuestionsToServer(SID, [q(1), q(2)]);
    await server.arrived();
    // The board still shows [1, 2]; we add 4 and edit 1.
    const second = edit([q(1, "mine"), q(2), q(4)]);
    server.release();
    await Promise.all([first, second]);
    await flushPendingEvents(SID);
    expect(keysOf(server.list)).toEqual([1, 2, 3, 4]);
    expect(labels(server.list.filter((x) => x.key === 1))).toEqual(["1:mine"]);
    expect(stored()).toEqual([]);
  });

  for (const landed of [true, false]) {
    test(`editing the same question again after a merged save's answer was lost (it ${landed ? "landed" : "didn't land"})`, async () => {
      const server = start([q(1), q(2)], [q(1), q(2, "theirs"), q(3)]);
      if (landed) server.lose = true;
      else
        mockFetch
          .mockImplementationOnce(async () => json(409, { code: "QUESTIONS_CHANGED" }))
          .mockImplementationOnce(async () =>
            json(200, { questions: wire(server.list), sequence: server.seq }),
          )
          .mockImplementationOnce(async () => {
            throw offline();
          });
      await edit([q(1, "mine"), q(2)]);
      server.lose = false;
      // The board still shows ours as first made; we edit q(1) again.
      await edit([q(1, "mine again"), q(2)]);
      await flushPendingEvents(SID);
      expect(stored()).toEqual([]);
      expect(labels(server.list)).toEqual(["1:mine again", "2:theirs", "3:3"]);
    });
  }

  test("editing the same question again after a reload, the merged save landed but its answer lost", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    server.lose = true;
    await edit([q(1, "mine"), q(2)]);
    server.lose = false;
    reopen();
    await edit([q(1, "mine again"), q(2, "theirs")]);
    await flushPendingEvents(SID);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:mine again", "2:theirs"]);
  });
});

// Each of these lost or overwrote something before it was fixed.
describe("following the board as the app does", () => {
  followBoard();

  test("keep theirs while the merged save is on its way, answered before the board's save is queued: their added question stays", async () => {
    const { server, first } = await onItsWay([q(1, "theirs"), q(2), q(3, "added")]);
    await server.arrived();
    resolveQuestionConflict(SID, 1, "theirs");
    expect(hasScheduledQuestionSave(SID)).toBe(true);
    await settle(server, first);
    expect(labels(server.list)).toEqual(["1:theirs", "2:2", "3:added"]);
    expect(labels(questions.get())).toEqual(labels(server.list));
  });

  test("an edit taken back before it's queued, while a merged save is on its way: their added question stays", async () => {
    const { server, first } = await onItsWay([q(1), q(2), q(3, "added")], [q(1), q(2), q(4)]);
    await server.arrived();
    questions.set([q(1, "typo"), q(2), q(4)]);
    questions.set([q(1), q(2), q(4)]);
    await settle(server, first);
    expect(labels(server.list)).toEqual(["1:1", "2:2", "4:4", "3:added"]);
  });

  test("a held question edited before the board shows theirs, answered before the edit is queued: asked about, theirs kept until then", async () => {
    const { server, first } = await onItsWay([q(1, "theirs"), q(2)]);
    await server.arrived();
    expect(stored()).toHaveLength(1);
    // The board still shows mine; the player edits it again.
    questions.set([q(1, "mine again"), q(2)]);
    expect(stored()).toEqual([]);
    await settle(server, first);
    expect(labels(server.list)).toEqual(["1:theirs", "2:2"]);
    expect(labels(questions.get())).toEqual(["1:theirs", "2:2"]);
    expect(mineAndTheirs()).toEqual([["1:mine again", "1:theirs"]]);
    resolveQuestionConflict(SID, 1, "mine");
    await saveNow();
    expect(labels(server.list)).toEqual(["1:mine again", "2:2"]);
  });

  test("a held question edited before the board shows theirs, the edit queued first: asked about once, with the edit", async () => {
    const { server, first } = await onItsWay([q(1, "theirs"), q(2)]);
    await server.arrived();
    questions.set([q(1, "mine again"), q(2)]);
    await settle(server, first, saveNow());
    expect(labels(server.list)).toEqual(["1:theirs", "2:2"]);
    expect(labels(questions.get())).toEqual(["1:theirs", "2:2"]);
    expect(mineAndTheirs()).toEqual([["1:mine again", "1:theirs"]]);
  });

  test("a question edited while its list is being merged: held with the edit as mine, so keep mine keeps the edit", async () => {
    const { server, first } = await onItsWay([q(1, "theirs"), q(2)]);
    // Typed on before the save is refused, read and merged.
    questions.set([q(1, "mine again"), q(2)]);
    await server.arrived();
    expect(stored().map((c) => labels([c.mine]))).toEqual([["1:mine again"]]);
    await settle(server, first);
    expect(labels(server.list)).toEqual(["1:theirs", "2:2"]);
    expect(stored().map((c) => labels([c.mine]))).toEqual([["1:mine again"]]);
    resolveQuestionConflict(SID, 1, "mine");
    await saveNow();
    expect(labels(server.list)).toEqual(["1:mine again", "2:2"]);
  });

  test("our merged save, its answer lost and its echo come back on the stream: editing it again asks nothing", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    server.lose = true;
    questions.set([q(1, "mine"), q(2)]);
    await saveNow();
    server.lose = false;
    const [queued] = getPendingEvents(SID);
    // The stream had got as far as the other player's list (skipped:
    // ours was queued).
    echo(server.seq - 1, server.seq, server.list, queued.clientUuid);
    expect(getPendingEvents(SID)).toEqual([]);
    // Shown as its answer would have shown it.
    expect(labels(questions.get())).toEqual(["1:mine", "2:theirs"]);
    questions.set([q(1, "mine again"), q(2, "theirs")]);
    await saveNow();
    await flushPendingEvents(SID);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:mine again", "2:theirs"]);
  });
});

describe("versions of ours that may be on the server", () => {
  test("are forgotten once a later save of ours is answered, so another's change to one is asked about", async () => {
    const server = start([q(1)]);
    let puts = 0;
    const gates: Array<() => void> = [];
    around(async (_url, init, inner) => {
      if (init?.method === "PUT") {
        puts += 1;
        // Our first two lists are held up on their way.
        if (puts <= 2) await new Promise<void>((r) => gates.push(r));
        // Just before our third: another player sets question 1 to "a".
        if (puts === 3) server.other([q(1, "a")]);
      }
      return inner();
    });
    questions.set([q(1, "a")]);
    const s1 = saveQuestionsToServer(SID, [q(1, "a")]);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const s2 = saveQuestionsToServer(SID, [q(1, "b")]);
    gates[0]();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    const s3 = saveQuestionsToServer(SID, [q(1, "c")]);
    gates[1]();
    await Promise.all([s1, s2, s3].map((p) => p.catch(() => {})));
    await flushPendingEvents(SID);
    // Base "b"@6, ours "c", theirs "a"@7 (another player's).
    expect(mineAndTheirs()).toEqual([["1:c", "1:a"]]);
  });

  test("are only those of lists that were sent", async () => {
    start([q(1)]);
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    around(async (_url, init, inner) => {
      if (init?.method === "PUT") await gate;
      return inner();
    });
    // "a" is on its way; "b" waits behind it and is replaced by "c"
    // before it is ever sent.
    const sending = saveQuestionsToServer(SID, [q(1, "a")]);
    await vi.waitFor(() => expect(mockFetch).toHaveBeenCalled());
    const waiting = saveQuestionsToServer(SID, [q(1, "b")]);
    const last = saveQuestionsToServer(SID, [q(1, "c")]);
    expect(labels(payloadOf(getPendingEvents(SID).at(-1)!).own ?? [])).toEqual(["1:a"]);
    open();
    await Promise.all([sending, waiting, last].map((p) => p.catch(() => {})));
  });

  test("removing our own edit after its merged save's answer was lost: it stays removed", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    server.lose = true;
    await edit([q(1, "mine"), q(2)]);
    server.lose = false;
    await edit([q(2)]);
    await flushPendingEvents(SID);
    expect(labels(server.list)).toEqual(["2:theirs"]);
    expect(stored()).toEqual([]);
  });

  test("aren't looked up in the server's history while the page is hidden", async () => {
    const server = start([q(1)]);
    await lost(server, [q(1), q(3, "added")]);
    server.other([q(1)]);
    (document as { visibilityState: string }).visibilityState = "hidden";
    try {
      await saveQuestionsToServer(SID, [q(1, "mine"), q(3, "added")]).catch(() => {});
    } finally {
      (document as { visibilityState: string }).visibilityState = "visible";
    }
    expect(changeLookups()).toHaveLength(0);
  });

  test("are left out when the queue has no room for them, and the edit is queued", async () => {
    snapshot([q(1)], 4);
    mockFetch.mockRejectedValue(offline());
    await saveQuestionsToServer(SID, [q(1, "a")]).catch(() => {});
    fullStorage((key, value) => key.startsWith("taibled-pending-") && value.includes('"own"'));
    await saveQuestionsToServer(SID, [q(1, "b")]).catch(() => {});
    const queued = getPendingEvents(SID);
    expect(queued).toHaveLength(1);
    expect(labels(sent(queued[0].payloadJson))).toEqual(["1:b"]);
    expect(queued[0].payloadJson).not.toHaveProperty("own");
  });

  test("leave out a version too large to keep", async () => {
    snapshot([q(1)], 4);
    mockFetch.mockRejectedValue(offline());
    await saveQuestionsToServer(SID, [q(1, "x".repeat(70 * 1024)), q(2, "small")]).catch(() => {});
    await saveQuestionsToServer(SID, [q(1, "b"), q(2, "smaller")]).catch(() => {});
    expect(labels(payloadOf(getPendingEvents(SID)[0]).own ?? [])).toEqual(["2:small"]);
  });
});

describe("deciding is refused", () => {
  test("while the board's edits can't be saved (a session loading, say), and the conflict stays", async () => {
    await holdOne();
    setQuestionDecisionsPossible(false);
    const board = questions.get();
    resolveQuestionConflict(SID, 1, "mine");
    resolveAllQuestionConflicts(SID, "theirs");
    expect(questions.get()).toBe(board);
    expect(held()).toHaveLength(1);
    setQuestionDecisionsPossible(true);
    resolveQuestionConflict(SID, 1, "mine");
    expect(held()).toEqual([]);
    expect(labels(questions.get())).toEqual(["1:mine", "2:2"]);
  });

  test("when storage can't take it: nothing is decided", async () => {
    start([q(1), q(2)], [q(1, "theirs"), q(2, "theirs")]);
    await edit([q(1, "mine"), q(2, "mine")]);
    expect(held()).toHaveLength(2);
    const board = questions.get();
    conflictsFull();
    resolveQuestionConflict(SID, 1, "mine");
    expect(held()).toHaveLength(2);
    expect(questions.get()).toBe(board);
  });
});

test("deciding in another tab shows here, and deciding the same here does nothing", async () => {
  await holdOne();
  const key = `taibled-conflicts-${SID}~u1`;
  const kept = store.get(key)!;
  const storageEvent = () => window.dispatchEvent(Object.assign(new Event("storage"), { key }));
  store.delete(key);
  storageEvent();
  expect(held()).toEqual([]);

  // Without the event: deciding finds it gone and shows that.
  store.set(key, kept);
  storageEvent();
  expect(held()).toHaveLength(1);
  store.delete(key);
  const board = questions.get();
  resolveQuestionConflict(SID, 1, "mine");
  expect(held()).toEqual([]);
  expect(questions.get()).toBe(board);
});

describe("looking up who changed it", () => {
  test("again after a lookup that read them before they changed", async () => {
    const server = start([q(1)], [q(1, "theirs")], "u2", "Alex");
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    around(async (url, _init, inner) => {
      if (url.includes("/changes")) await gate;
      return inner();
    });
    // Holding it starts a lookup, held up on its way.
    await edit([q(1, "mine")]);
    expect(changeLookups()).toHaveLength(1);
    // Meanwhile Sam changes it again.
    server.other([q(1, "newer")], "u3", "Sam");
    reconcileQuestionConflicts(SID, server.list, server.seq);
    const again = lookUpConflictAuthors(SID);
    open();
    await again;
    expect(held()[0]).toMatchObject({ theirs: q(1, "newer"), author: { displayName: "Sam" } });
  });

  test("is tried again after a server error, and given up on for a refused request", async () => {
    start([q(1)], [q(1, "theirs")]);
    let status = 503;
    around((url, _init, inner) => (url.includes("/changes") ? json(status, {}) : inner()));
    await edit([q(1, "mine")]);
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toBeUndefined();
    status = 400;
    await lookUpConflictAuthors(SID);
    expect(held()[0].author).toBeNull();
  });

  test("is the other player, for a conflict a list made from our merged save finds", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")], "u2", "Alex");
    // Its answer isn't shown (a session loading, say).
    stopShowing();
    server.hold = true;
    const first = saveQuestionsToServer(SID, [q(1, "mine"), q(2)]);
    await server.arrived();
    // Edited without having seen theirs, queued behind it.
    const second = saveQuestionsToServer(SID, [q(1, "mine"), q(2, "mine")]);
    server.release();
    await Promise.all([first, second].map((p) => p.catch(() => {})));
    await lookUpConflictAuthors(SID);
    expect(stored().map((c) => [c.key, c.author?.displayName])).toEqual([[2, "Alex"]]);
    stopShowing = showMergedSaves();
  });
});

test("conflicts held for a session before the player gets to it open the window once they do, in this page", async () => {
  activeSessionId.set("another");
  start([q(1)], [q(1, "theirs")]);
  mockFetch.mockClear();
  // The flush of a session being opened, before it's the active one.
  await saveQuestionsToServer(SID, [q(1, "mine")]).catch(() => {});
  expect(stored()).toHaveLength(1);
  const arrivals = questionConflictArrivals.get();
  activeSessionId.set(SID);
  expect(questionConflictArrivals.get()).toBe(arrivals + 1);
  expect(held()).toHaveLength(1);
  // Not again on coming back.
  activeSessionId.set("another");
  activeSessionId.set(SID);
  expect(questionConflictArrivals.get()).toBe(arrivals + 1);
});

// Round two: each of these asked about, lost or brought back something
// before it was fixed.
describe("decisions and our own saves", () => {
  followBoard();

  test("keep mine while the merged save is on its way, another question it carried edited since: nothing asked, both kept", async () => {
    const { server, first } = await onItsWay([q(1, "theirs"), q(2)], [q(1, "mine"), q(2, "mine")]);
    await server.arrived();
    questions.set([q(1, "mine"), q(2, "mine2")]);
    resolveQuestionConflict(SID, 1, "mine");
    await settle(server, first, saveNow());
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:mine", "2:mine2"]);
  });

  test("keep mine on a merged list already shown, the next save on its way: nothing asked", async () => {
    const server = start([q(1), q(2)], [q(1, "theirs"), q(2)]);
    questions.set([q(1, "mine", { collapsed: true }), q(2)]);
    await saveNow();
    await flushPendingEvents(SID);
    server.hold = true;
    questions.set([questions.get()[0], q(2, "x")]);
    const first = saveNow();
    await server.arrived();
    resolveQuestionConflict(SID, 1, "mine");
    questions.set([questions.get()[0], q(2, "xy")]);
    const second = saveNow();
    server.release();
    await Promise.all([first, second]);
    await saveNow();
    await flushPendingEvents(SID);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:mine", "2:xy"]);
  });

  test("an edit taken back to what it was while the merged save is on its way: theirs stands, nothing asked", async () => {
    const { server, first } = await onItsWay([q(1, "theirs"), q(2)]);
    await server.arrived();
    questions.set([q(1), q(2)]);
    await settle(server, first);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:theirs", "2:2"]);
    expect(labels(questions.get())).toEqual(["1:theirs", "2:2"]);
  });

  // A question we added, its save's answer lost, then [ours, theirs].
  for (const [what, ours, theirs, after] of [
    ["removed: stays removed", [q(1)], null, ["1:1"]],
    [
      "edited by the other player: their edit stands",
      [q(1, "mine"), q(3, "added")],
      [q(1), q(3, "theirs")],
      ["1:mine", "3:theirs"],
    ],
    [
      "removed by the other player: stays removed (the server's history tells)",
      [q(1, "mine"), q(3, "added")],
      [q(1)],
      ["1:mine"],
    ],
  ] as Array<[string, Questions, Questions | null, string[]]>) {
    test(`a question we added, its save's answer lost, then ${what}`, async () => {
      const server = start([q(1)]);
      server.lose = true;
      questions.set([q(1), q(3, "added")]);
      await saveNow();
      server.lose = false;
      if (theirs) server.other(theirs);
      questions.set(ours);
      await saveNow();
      await flushPendingEvents(SID);
      expect(labels(server.list)).toEqual(after);
      if (theirs) expect(stored()).toEqual([]);
    });
  }

  test("a question we added whose save never landed stays, when the server's history doesn't have it", async () => {
    const server = start([q(1)]);
    let failPut = true;
    around((_url, init, inner) => {
      if (init?.method === "PUT" && failPut) {
        failPut = false;
        throw offline();
      }
      return inner();
    });
    questions.set([q(1), q(3, "added")]);
    await saveNow();
    server.other([q(1, "theirs")]);
    await flushPendingEvents(SID);
    expect(labels(server.list)).toEqual(["1:theirs", "3:added"]);
  });

  test("a late echo of a save of ours already answered doesn't take the board back", async () => {
    const server = start([q(1)]);
    questions.set([q(1, "a")]);
    await saveNow();
    const late = server.changes.at(-1)!;
    const [first] = putBodies();
    questions.set([q(1, "b")]);
    await saveNow();
    expect(labels(server.list)).toEqual(["1:b"]);
    echo(late.sequence - 1, late.sequence, late.list, `questions-replace-${first.replacementId}`);
    expect(labels(questions.get())).toEqual(["1:b"]);
    expect(getCachedSession(SID)?.serverQuestions?.sequence).toBe(server.seq);
  });

  test("keeping a question they removed, then editing it while an older list of ours is on its way: nothing asked again", async () => {
    const { server, first } = await onItsWay([q(2)], [q(1), q(2, "mine")]);
    await server.arrived();
    // Edited without having seen their removal, queued behind it.
    questions.set([q(1, "edited"), q(2, "mine")]);
    const second = saveNow();
    server.held.splice(0).forEach((r) => r());
    await first;
    // Asked about; the older list is on its way meanwhile.
    expect(held().map((c) => c.kind)).toEqual(["they-deleted"]);
    await server.arrived();
    resolveQuestionConflict(SID, 1, "mine");
    questions.set([q(1, "edited again"), ...questions.get().slice(1)]);
    server.release();
    await second;
    await saveNow();
    await flushPendingEvents(SID);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(expect.arrayContaining(["1:edited again", "2:mine"]));
  });
});

// Round three: reloads, a load running while saves land, and storage.
describe("a session loading", () => {
  test("shows a save of ours that lands while its list is on its way, not the list from before", async () => {
    snapshot([q(1), q(3)], 4);
    const server = fakeServer(4, [q(1), q(3, "c0.1")]);
    // The requests a load makes besides the question list; the list is
    // read before our retry lands, and answered after.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    around(async (url, init, inner) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/strokes")) return json(200, { strokes: [] });
      if (path.endsWith("/events/cursor")) return json(200, { sequence: server.seq });
      if (path === `/sessions/${SID}`)
        return json(200, { id: SID, gameId: "g", gameRevisionId: "r", name: "s" });
      if (first && isList(path, init)) {
        first = false;
        const res = await inner();
        await held;
        return res;
      }
      return inner();
    });
    const loading = loadSessionContent(SID, "u1");
    await vi.waitFor(() => expect(first).toBe(false));
    await saveQuestionsToServer(SID, [q(1), q(3, "c0.2")]);
    expect(server.seq).toBe(5);
    release();
    const loaded = await loading;
    expect(labels(loaded.questions)).toEqual(["1:1", "3:c0.2"]);
    expect(loaded.questionsSequence).toBe(5);
  });

  test("a merged list painted on a reopened board, answered while it loads: the board moves on from the saved list", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    await lost(server, [q(1, "mine"), q(2)]);
    // Reopened: painted from the snapshot, the queued merged list, on its base.
    stopShowing();
    reopen();
    // Its answer comes while the session loads (not shown over it).
    await flushPendingEvents(SID);
    expect(getCachedSession(SID)?.serverQuestions?.sequence).toBe(server.seq);
    stopShowing = showMergedSaves();
    // The load fails; the player edits on.
    await edit([q(1, "mine again"), q(2, "theirs")]);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:mine again", "2:theirs"]);
  });

  test("a merged save answered meanwhile leaves a snapshot whose board and base agree, so a reopened board's next edit asks nothing", async () => {
    const server = start([q(1), q(2)], [q(1), q(2, "theirs")]);
    // Its answer isn't shown: a load is running.
    stopShowing();
    await saveQuestionsToServer(SID, [q(1, "mine"), q(2)]);
    // The page is reopened from the snapshot; they edit again.
    reopen(false);
    stopShowing = showMergedSaves();
    server.other([q(1, "mine"), q(2, "theirs again")]);
    await edit([q(1, "mine again"), ...questions.get().slice(1)]);
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:mine again", "2:theirs again"]);
  });

  test("a merged list painted on a reopened board, merged again in the new page: its answer moves the board on, and removing our edit asks nothing", async () => {
    const server = start([q(1), q(2), q(3)], [q(1), q(2), q(3, "theirs")]);
    // Merged on its way, and the merged list never got there.
    const inner = mockFetch.getMockImplementation()!;
    let puts = 0;
    around((_url, init, inner) => {
      if (init?.method === "PUT" && ++puts === 2) throw offline();
      return inner();
    });
    await saveQuestionsToServer(SID, [q(1), q(2, "mine"), q(3)]).catch(() => {});
    mockFetch.mockImplementation(inner);
    // Reopened: painted from the snapshot; another change comes in
    // before the queued list goes out again, so it is merged again.
    reopen();
    server.other([q(1, "theirs"), q(2, "mine"), q(3, "theirs")]);
    // Answered while the session loads (not shown over the board).
    stopShowing();
    await flushPendingEvents(SID);
    stopShowing = showMergedSaves();
    expect(getCachedSession(SID)?.serverQuestions?.questions).toEqual(
      expect.arrayContaining([q(2, "mine"), q(3, "theirs")]),
    );
    // The load fails: the player removes the question they edited.
    await edit(questions.get().filter((x) => x.key !== 2));
    expect(stored()).toEqual([]);
    expect(labels(server.list)).toEqual(["1:theirs", "3:theirs"]);
  });
});

describe("the server's history of a question we added", () => {
  test("not answered in time: the save goes on without it, our addition kept as before", async () => {
    const server = start([q(1)]);
    await lost(server, [q(1), q(3, "added")]);
    server.other([q(1)]);
    around((url, init, inner) => {
      if (!url.includes("/questions/changes")) return inner();
      // Never answers; only the timeout ends it.
      return new Promise<Response>((_resolve, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new DOMException("aborted", "AbortError")),
        ),
      );
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const saving = saveQuestionsToServer(SID, [q(1, "mine"), q(3, "added")]).catch(() => {});
      await vi.advanceTimersByTimeAsync(0);
      expect(changeLookups()).toHaveLength(1);
      expect(labels(server.list)).toEqual(["1:1"]);
      await vi.advanceTimersByTimeAsync(5_000);
      await saving;
    } finally {
      vi.useRealTimers();
    }
    // Without its history, whether it had landed can't be told.
    expect(labels(server.list)).toEqual(["1:mine", "3:added"]);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  test("is read from the first base the list was made from, so a later merge round still finds our save", async () => {
    const server = start([q(1)]);
    await lost(server, [q(1), q(3, "added")]);
    // They remove it.
    server.other([q(1)]);
    let lookups = 0;
    let reads = 0;
    around(async (url, init, inner) => {
      const path = new URL(url).pathname;
      // The first lookup gets no answer; the first read of the list
      // says it is a save older than it is.
      if (path.endsWith("/questions/changes") && ++lookups === 1) throw offline();
      if (isList(path, init) && ++reads === 1) {
        const body = await (await inner()).json();
        return json(200, { ...body, sequence: body.sequence - 1 });
      }
      return inner();
    });
    await saveQuestionsToServer(SID, [q(1, "mine"), q(3, "added")]).catch(() => {});
    await flushPendingEvents(SID);
    expect(labels(server.list)).toEqual(["1:mine"]);
  });
});

describe("a save answered at a sequence the stream has gone past", () => {
  // Our save lands at 5, its answer lost; another player's list at 6. A
  // load started the stream from the cursor (6); ours is still queued.
  async function passedOver() {
    const server = start([q(1)]);
    questions.set([q(1, "mine")]);
    await lost(server, [q(1, "mine")]);
    server.other([q(1, "mine"), q(2, "theirs")]);
    setCachedSession({ ...getCachedSession(SID)!, lastSequence: 6 });
    startSSE(SID);
  }

  test("tries again when reading the list fails, and the board's base is what it shows meanwhile", async () => {
    await passedOver();
    let reads = 0;
    around((url, init, inner) => {
      if (isList(new URL(url).pathname, init) && ++reads === 1) throw offline();
      return inner();
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await flushPendingEvents(SID);
      await vi.advanceTimersByTimeAsync(0);
      expect(reads).toBe(1);
      expect(labels(questions.get())).toEqual(["1:mine"]);
      // An edit now would merge with what the server has.
      expect(getCachedSession(SID)?.serverQuestions).toMatchObject({
        sequence: 5,
        questions: [q(1, "mine")],
      });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(reads).toBe(2);
      expect(labels(questions.get())).toEqual(["1:mine", "2:theirs"]);
      expect(getCachedSession(SID)?.serverQuestions?.sequence).toBe(6);
    } finally {
      vi.useRealTimers();
    }
  });

  test("catches the board up with what the stream passed over", async () => {
    await passedOver();
    await flushPendingEvents(SID);
    await vi.waitFor(() => expect(labels(questions.get())).toEqual(["1:mine", "2:theirs"]));
    expect(getCachedSession(SID)?.serverQuestions?.sequence).toBe(6);
  });
});

describe("a decision over a question restored meanwhile", () => {
  // Restore's copy of `of`, under `key`: it says what it was restored from.
  const copyOf = (of: Q, key: number, data: Record<string, unknown> = {}) =>
    ({ ...of, key, data: { ...of.data, restoredFrom: [of.key], ...data } }) as Q;
  const original = q(0.2, "same", { within: true });
  const answered = q(0.2, "same", { within: false });

  // [what, base, theirs, ours, held, choice, saved]
  for (const [what, base, theirs, ours, kind, choice, saved] of [
    // Deleted, then restored as a copy, while we answered it offline:
    // one version of it shapes the zone, not two.
    [
      "keeping our edit of it drops the copy as it was restored",
      [q(0.1), original],
      [q(0.1), copyOf(original, 0.9)],
      [q(0.1), answered],
      { key: 0.2, kind: "they-deleted" },
      "mine",
      [q(0.1), answered],
    ],
    [
      "keeps a copy edited since, beside it",
      [q(0.1), original],
      [q(0.1), copyOf(original, 0.9, { lat: 51 })],
      [q(0.1), answered],
      { key: 0.2, kind: "they-deleted" },
      "mine",
      [q(0.1), answered, copyOf(original, 0.9, { lat: 51 })],
    ],
    // Two copies of one question: restored twice at once.
    [
      "leaves another copy of the same question alone",
      [q(0.1), copyOf(original, 0.8), copyOf(original, 0.9)],
      [q(0.1), copyOf(original, 0.8, { within: false }), copyOf(original, 0.9)],
      [q(0.1), copyOf(original, 0.8, { label: "renamed" }), copyOf(original, 0.9)],
      { key: 0.8, kind: "both-changed" },
      "mine",
      [q(0.1), copyOf(original, 0.8, { label: "renamed" }), copyOf(original, 0.9)],
    ],
    // A copy of it, alike, below a curse: another question by now.
    [
      "keeps a copy that was on the board beside it already",
      [original, q(0.5, "curse"), copyOf(original, 0.9)],
      [answered, q(0.5, "curse"), copyOf(original, 0.9)],
      [q(0.5, "curse"), copyOf(original, 0.9)],
      { key: 0.2, kind: "we-deleted" },
      "theirs",
      [answered, q(0.5, "curse"), copyOf(original, 0.9)],
    ],
    // We deleted it and Undo put it back as a copy, before our save's
    // answer said a teammate had answered it.
    [
      "keeping their edit of one we deleted drops our Undo's copy",
      [q(0.1), original],
      [q(0.1), answered],
      [q(0.1), copyOf(original, 0.9)],
      { key: 0.2, kind: "we-deleted" },
      "theirs",
      [q(0.1), answered],
    ],
  ] as Array<
    [
      string,
      Questions,
      Questions,
      Questions,
      { key: number; kind: string },
      "mine" | "theirs",
      Questions,
    ]
  >) {
    test(what, async () => {
      const server = start(base, theirs);
      await edit(ours);
      expect(held()).toMatchObject([kind]);
      resolveQuestionConflict(SID, kind.key, choice);
      await saveBoard();
      expect(server.list).toEqual(saved);
    });
  }

  test("keeps to the copies there when it was first held", () => {
    snapshot([q(0.1), original], 4);
    const hold = (theirs: Q, sequence: number, base: Q[]) =>
      recordQuestionConflicts(
        SID,
        [{ key: 0.2, kind: "we-deleted", mine: null, theirs, base: original, theirsAfterKey: 0.1 }],
        { baseSequence: 4, theirsSequence: sequence, madeFrom: { sequence: 4, questions: base } },
      );
    hold(answered, 5, [q(0.1), original]);
    // Asked about anew from a base that has our Undo's copy since.
    hold(q(0.2, "same", { within: false, radius: 9 }), 6, [
      q(0.1),
      original,
      copyOf(original, 0.9),
    ]);
    expect(stored()).toHaveLength(1);
    expect(stored()[0].baseCopies ?? []).toEqual([]);
  });
});

// Saving question lists, as the sync manager does on its own: nothing
// shows a merged save here.
describe("saving question lists", () => {
  beforeEach(() => stopShowing());
  afterEach(() => (stopShowing = () => {}));

  describe("saving a question list made on an old base", () => {
    test("merges with what another device saved meanwhile, keeping both", async () => {
      // The snapshot had no questions at sequence 4; offline we add one.
      cache([], 4);
      const saved: QuestionsSaved[] = [];
      const stop = onQuestionsSaved((s) => saved.push(s));
      merging([q(2)], json(200, { sequence: 8 }));
      await saveQuestionsToServer(SID, [q(1)]);
      stop();

      const [first, second] = putBodies();
      expect(first.baseSequence).toBe(4);
      expect(sent(first)).toEqual([q(1)]);
      expect(second.baseSequence).toBe(7);
      expect(second.replacementId).toBe(first.replacementId);
      expect(sent(second)).toEqual([q(1), q(2)]);
      // Theirs keeps its id.
      expect(second.questions[1].clientUuid).toBe("server-0");
      expect(getPendingEvents(SID)).toEqual([]);
      // The board still shows only ours: its base is ours, as of the list
      // merged with, until the merged list is shown (SessionManager).
      // (Its versions go back to 4, for telling who changed one.)
      expect(getCachedSession(SID)?.serverQuestions).toEqual({
        sequence: 7,
        questions: [q(1)],
        since: 4,
      });
      expect(saved).toHaveLength(1);
      expect(saved[0].saved).toEqual([q(1), q(2)]);
      expect(saved[0].mergedWith?.sequence).toBe(7);
    });

    test("saves as before, over the server's list, when nothing changed there", async () => {
      cache([q(1)], 4);
      answers(json(200, { sequence: 5 }));
      await saveQuestionsToServer(SID, [q(1), q(2)]);
      expect(putBodies()).toHaveLength(1);
      expect(questionsBase(SID)).toEqual({ sequence: 5, questions: [q(1), q(2)] });
    });

    test("sends no base when this browser knows none, as builds from before did", async () => {
      answers(new Response(null, { status: 204 }));
      await saveQuestionsToServer(SID, [q(1)]);
      expect(putBodies()[0]).not.toHaveProperty("baseSequence");
      expect(getPendingEvents(SID)).toEqual([]);
    });

    test("keeps the edit queued while the server keeps changing, to merge later", async () => {
      cache([], 4);
      mockFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
        init?.method === "PUT" ? conflict409() : json(200, { questions: [], sequence: 9 }),
      );
      await expect(saveQuestionsToServer(SID, [q(1)])).rejects.toThrow();
      expect(getPendingEvents(SID)).toHaveLength(1);
      expect(getPendingEvents(SID)[0].status).toBe("failed");
    });

    test("queues offline edits as one list, sent once, made from the same base", async () => {
      cache([], 4);
      goOffline();
      for (const list of [[1], [1, 2], [1, 2, 3], [2, 3]])
        await saveOffline(list.map((key) => q(key)));
      const queued = getPendingEvents(SID);
      expect(queued).toHaveLength(1);
      expect(payloadOf(queued[0]).base.sequence).toBe(4);
      expect(queued[0].payloadJson).not.toHaveProperty("prior");

      mockFetch.mockReset();
      answers(json(200, { sequence: 5 }));
      await flushPendingEvents(SID);
      expect(putBodies()).toHaveLength(1);
      expect(getPendingEvents(SID)).toEqual([]);
    });
  });

  test("an edit made while the last save is on its way follows on from that save, so nothing it removed comes back", async () => {
    cache([], 4);
    let answerFirst!: (res: Response) => void;
    mockFetch
      .mockReturnValueOnce(new Promise<Response>((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce(json(200, { sequence: 6 }));
    const first = saveQuestionsToServer(SID, [q(1)]);
    // Added and then removed again before the first save is answered.
    const second = saveQuestionsToServer(SID, [q(2)]);
    answerFirst(json(200, { sequence: 5 }));
    await Promise.all([first, second]);
    expect(putBodies()).toHaveLength(2);
    expect(putBodies()[1].baseSequence).toBe(5);
    expect(sent(putBodies()[1])).toEqual([q(2)]);
  });

  test("a merged save whose answer was lost is retried as merged, so the other side's questions stay", async () => {
    cache([], 4);
    const saved: QuestionsSaved[] = [];
    const stop = onQuestionsSaved((s) => saved.push(s));
    // Another device added q(2) at 7. Our save: 409, read, merged save
    // commits at 8 but its answer is lost.
    merging([q(2)], offline());
    await saveOffline([q(1)]);
    const payload = payloadOf(getPendingEvents(SID)[0]);
    expect(sent(payload)).toEqual([q(1), q(2)]);
    expect(payload.base.sequence).toBe(7);
    expect(payload.merged.local).toEqual([q(1)]);
    expect(payload.merged.base.sequence).toBe(4);

    // The retry: the server knows it, and answers its sequence.
    answers(json(200, { sequence: 8, duplicate: true }));
    await flushPendingEvents(SID);
    expect(putBodies().at(-1).replacementId).toBe(putBodies()[0].replacementId);
    expect(sent(putBodies().at(-1))).toEqual([q(1), q(2)]);
    // Still read as a merge, so the board shows q(2).
    expect(saved.at(-1)?.mergedWith?.sequence).toBe(7);
    expect(saved.at(-1)?.saved).toEqual([q(1), q(2)]);
    stop();

    // The board, now showing both, is saved with an edit: q(2) stays.
    setBoardBase(SID, { sequence: 8, questions: [q(1), q(2)] });
    answers(json(200, { sequence: 9 }));
    await saveQuestionsToServer(SID, [q(1), q(2), q(3)]);
    expect(putBodies().at(-1).baseSequence).toBe(8);
    expect(keysIn(sent(putBodies().at(-1)))).toEqual([1, 2, 3]);
  });

  describe("a board reopened offline after a merged save's answer was lost", () => {
    const [A, Q1, B2] = [q(1), q(2), q(3)];
    // Then they removed B2 at 9; `landed`: the merged save had committed at 8.
    function laterServer(list: Questions, landed?: string) {
      mockFetch.mockReset();
      mockFetch.mockImplementation(async (_u: string, init?: RequestInit) => {
        if (init?.method !== "PUT") return json(200, { questions: wire(list), sequence: 9 });
        const body = JSON.parse(init.body as string);
        if (body.replacementId === landed) return json(200, { sequence: 8, duplicate: true });
        return body.baseSequence < 9 ? conflict409() : json(200, { sequence: 10 });
      });
    }

    test("is made from the list it was merged with, so a removal of ours stays removed if that save landed", async () => {
      cache([A], 4);
      merging([A, B2], offline());
      await saveOffline([A, Q1]);
      const merged = putBodies()[0].replacementId;
      // Reopened offline: the board shows the queued (merged) list.
      expect(applyUnsyncedEvents(SID, getCachedSession(SID)!).questions).toEqual([A, Q1, B2]);
      boardPaintedFromSnapshot(SID);
      expect(questionsBase(SID)?.sequence).toBe(7);
      // Offline we remove Q1.
      goOffline();
      await saveOffline([A, B2]);
      laterServer([A, Q1], merged);
      await flushPendingEvents(SID);
      expect(sent(putBodies().at(-1))).toEqual([A]);
    });

    test("keeps our offline edits if that merged save never landed", async () => {
      cache([A], 4);
      merging([A, B2], offline());
      await saveOffline([A, Q1]);
      boardPaintedFromSnapshot(SID);
      // Offline we change A and keep Q1.
      const A2 = q(1, "A edited");
      goOffline();
      await saveOffline([A2, Q1, B2]);
      // Nothing of ours landed.
      laterServer([A]);
      await flushPendingEvents(SID);
      expect(sent(putBodies().at(-1))).toEqual([A2, Q1]);
    });
  });

  test("a merged list that can't be queued for want of space is still sent", async () => {
    cache([], 4);
    fullStorage((key, value) => key.startsWith("taibled-pending-") && value.includes('"merged"'));
    merging([q(2)], json(200, { sequence: 8 }));
    await saveQuestionsToServer(SID, [q(1)]);
    expect(sent(putBodies().at(-1))).toEqual([q(1), q(2)]);
    expect(getPendingEvents(SID)).toEqual([]);
  });

  test("editing while a merged save is on its way (online) keeps the question added elsewhere", async () => {
    const [A, Q1, B2, Q3] = [q(1), q(2), q(3), q(4)];
    cache([A], 4);
    // Another device added B2 at 7. The merged save's answer is held
    // until we've edited again.
    const server = fakeServer(7, [A, B2]);
    let release!: () => void;
    let mergedSent!: () => void;
    const mergedPut = new Promise<void>((resolve) => (mergedSent = resolve));
    let n = 0;
    around(async (_url, init, inner) => {
      if (init?.method === "PUT" && ++n === 2) {
        mergedSent();
        await new Promise<void>((resolve) => (release = resolve));
      }
      return inner();
    });
    const first = saveQuestionsToServer(SID, [A, Q1]);
    await mergedPut;
    // The board still shows [A, Q1]; we add Q3.
    const second = saveQuestionsToServer(SID, [A, Q1, Q3]);
    release();
    await Promise.all([first, second]);
    expect(keysIn(server.list)).toEqual(expect.arrayContaining([1, 2, 3, 4]));
  });

  describe("editing after a merged save's answer was lost (no reload)", () => {
    for (const landed of [true, false]) {
      test(`keeps the question added elsewhere (the save ${landed ? "landed" : "didn't land"})`, async () => {
        const [A, Q1, B2, Q3] = [q(1), q(2), q(3), q(4)];
        cache([A], 4);
        merging([A, B2], offline());
        await saveOffline([A, Q1]);
        const merged = putBodies()[0].replacementId;
        // The live board still shows [A, Q1], made from [A] at 4.
        expect(questionsBase(SID)?.sequence).toBe(4);
        goOffline();
        await saveOffline([A, Q1, Q3]);

        mockFetch.mockReset();
        const server = landed
          ? fakeServer(8, [A, Q1, B2], new Map([[merged, 8]]))
          : fakeServer(7, [A, B2]);
        await flushPendingEvents(SID);
        expect(keysIn(server.list)).toEqual(expect.arrayContaining([1, 2, 3, 4]));
        expect(server.list).toHaveLength(4);
      });
    }
  });

  test("the base of a list is what the board showed when it was made, so their later change to their question wins", async () => {
    const edited = (key: number) => q(key, `${key} edited`);
    cache([], 4);
    merging([q(2)], json(200, { sequence: 8 }));
    await saveQuestionsToServer(SID, [q(1)]);
    // The merged list is shown (SessionManager does this).
    setBoardBase(SID, { sequence: 8, questions: [q(1), q(2)] });
    // We edit q(1); meanwhile the other device edited q(2).
    answers(
      conflict409(),
      json(200, { questions: wire([q(1), edited(2)]), sequence: 9 }),
      json(200, { sequence: 10 }),
    );
    await saveQuestionsToServer(SID, [edited(1), q(2)]);
    expect(sent(putBodies().at(-1))).toEqual([edited(1), edited(2)]);
  });

  test("discarding a session takes every account's queue when the session is gone, only ours when we lost access", async () => {
    cache([], 4);
    goOffline();
    await saveOffline([q(1)]);
    verifiedUserId.set("u2");
    await saveOffline([q(2)]);

    discardSessionData(SID);
    expect(getPendingEvents(SID)).toEqual([]);
    verifiedUserId.set("u1");
    expect(getPendingEvents(SID)).toHaveLength(1);

    discardSessionData(SID, { allAccounts: true });
    expect([...store.keys()].filter((k) => k.startsWith("taibled-pending-"))).toEqual([]);
  });

  describe("queued edits", () => {
    test("belong to the account that made them", async () => {
      cache([], 4);
      goOffline();
      await saveOffline([q(1)]);
      expect(getPendingEvents(SID)).toHaveLength(1);

      // Another account on this browser neither sees nor sends them.
      verifiedUserId.set("u2");
      expect(getPendingEvents(SID)).toEqual([]);
      expect(applyUnsyncedEvents(SID, { strokes: [], questions: [] }).questions).toEqual([]);
      mockFetch.mockReset();
      await flushPendingEvents(SID);
      expect(mockFetch).not.toHaveBeenCalled();

      // Played offline, the same account gets them back.
      verifiedUserId.set(null);
      offlineUserId.set("u1");
      expect(getPendingEvents(SID)).toHaveLength(1);
      offlineUserId.set(null);
    });

    test("wait for /me before they're sent, when played offline", async () => {
      cache([], 4);
      verifiedUserId.set(null);
      offlineUserId.set("u1");
      await expect(saveQuestionsToServer(SID, [q(1)])).rejects.toThrow("/me");
      expect(mockFetch).not.toHaveBeenCalled();
      expect(getPendingEvents(SID)).toHaveLength(1);

      // /me verifies u1: the same queue goes out.
      verifiedUserId.set("u1");
      offlineUserId.set(null);
      answers(json(200, { sequence: 5 }));
      await flushPendingEvents(SID);
      expect(putBodies()).toHaveLength(1);
      expect(getPendingEvents(SID)).toEqual([]);
    });

    test("queued by a build from before go to the snapshot's owner only", () => {
      cache([], 4);
      verifiedUserId.set(null);
      const legacy = {
        localId: "legacy",
        sessionId: SID,
        type: "hider.update",
        payloadJson: { hiderLat: 1, hiderLng: 2 },
        clientUuid: "hider-legacy",
        clientCreatedAt: 0,
        status: "pending",
        createdAt: 0,
      };
      store.set(`taibled-pending-${SID}`, JSON.stringify([legacy]));
      verifiedUserId.set("u2");
      expect(getPendingEvents(SID)).toEqual([]);
      verifiedUserId.set("u1");
      expect(getPendingEvents(SID).map((e) => e.localId)).toEqual(["legacy"]);
      expect(store.has(`taibled-pending-${SID}`)).toBe(false);
    });
  });
});
