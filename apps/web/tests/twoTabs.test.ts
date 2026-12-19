// Two tabs (or windows) of one account on one session. They share
// localStorage (the queue and the kept copy), fetch and the event streams,
// as tabs of one browser profile do; each has its own module graph. The fake
// server checks baseSequence like the API. Each scenario must end with both
// tabs' questions on the server, or with the tab that can't save showing
// that another tab edits the session (see tabLock) and nothing of its edit
// queued. From the 2026-11-03 release audit (SYNC-01, SYNC-03).
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  FakeEventSource,
  memoryStorage,
  quietConsole,
  stubPage,
  tick,
} from "./helpers/browserFakes";
import { q, snapshot } from "./helpers/sessionFixtures";

// Each tab imports its modules again, under a document with no DOM.
vi.mock("react-toastify", () => ({ toast: { error: vi.fn(), dismiss: vi.fn() } }));

const SID = "s1";
const store = new Map<string, string>();

// Web Locks as the tabs of one browser share them: a request that steals
// takes the lock from its holder, whose request then rejects (with
// `deferred`, only once deliver() is called: the holder's tab may be busy).
class FakeLocks {
  held = new Map<string, (err: unknown) => void>();
  deferred = false;
  undelivered: Array<() => void> = [];
  deliver() {
    for (const notify of this.undelivered.splice(0)) notify();
  }
  request(name: string, options: { steal?: boolean }, callback: () => unknown) {
    return new Promise((resolve, reject) => {
      const holder = this.held.get(name);
      if (holder && !options.steal) throw new Error("only steal is faked");
      const stolen = () => holder?.(new DOMException("The lock was stolen", "AbortError"));
      if (this.deferred) this.undelivered.push(stolen);
      else stolen();
      this.held.set(name, reject);
      void Promise.resolve(callback()).then((value) => {
        if (this.held.get(name) === reject) this.held.delete(name);
        resolve(value);
      });
    });
  }
}

const json = (value: unknown, status = 200) => Response.json(value, { status });
// What the fake server holds and has sent.
type Ev = { type: string; sequence: number; clientUuid: string; [field: string]: unknown };
type Put = { replacementId: string; baseSequence: number; questions: unknown[] };
let server: {
  seq: number;
  questions: unknown[];
  events: Ev[];
  online: boolean;
  mode: string;
  outbox: Array<[FakeEventSource, string]>;
};
function broadcast(ev: Ev) {
  server.events.push(ev);
  // Streams in connection order, like the API's set of connections.
  for (const es of FakeEventSource.all)
    if (es.readyState !== 2) server.outbox.push([es, JSON.stringify(ev)]);
}
function deliver() {
  for (const [es, data] of server.outbox.splice(0)) es.push(data);
}
function putQuestions(body: Put) {
  const dup = server.events.find((e) => e.clientUuid === `questions-replace-${body.replacementId}`);
  if (dup) return json({ sequence: dup.sequence, duplicate: true });
  if (
    body.baseSequence > server.seq ||
    server.events.some((e) => e.type === "questions.replace" && e.sequence > body.baseSequence)
  )
    return json({ error: "Conflict", message: "changed", code: "QUESTIONS_CHANGED" }, 409);
  server.questions = body.questions;
  server.seq++;
  broadcast({
    id: `e${server.seq}`,
    sessionId: SID,
    userId: "me",
    sequence: server.seq,
    type: "questions.replace",
    payloadJson: { replacementId: body.replacementId, questions: body.questions },
    clientUuid: `questions-replace-${body.replacementId}`,
    clientCreatedAt: new Date().toISOString(),
    serverReceivedAt: new Date().toISOString(),
  });
  if (server.mode === "sse-first") deliver();
  return json({ sequence: server.seq });
}
async function fakeFetch(url: string, init?: RequestInit): Promise<Response> {
  if (!server.online) throw new TypeError("Failed to fetch");
  const u = new URL(url);
  const route = `${init?.method ?? "GET"} ${u.pathname.replace(`/sessions/${SID}`, "")}`;
  switch (route) {
    case "PUT /questions":
      return putQuestions(JSON.parse(init!.body as string));
    case "GET /questions":
      return json({ questions: server.questions, sequence: server.seq });
    case "GET /strokes":
      return json({ strokes: [] });
    case "GET /events": {
      const after = Number(u.searchParams.get("after") ?? 0);
      return json({ events: server.events.filter((e) => e.sequence > after), nextAfter: null });
    }
    case "GET /events/cursor":
      return json({ sequence: server.seq });
    case "GET ":
      return json({ id: SID, name: "Session", gameId: "g", gameRevisionId: "r", role: "member" });
  }
  return json({ error: `not handled ${route}` }, 500);
}

const tabs: any[] = [];
// A tab opening the session, as SessionManager loads it: it takes the
// session over, sends what's queued, shows the server's state with the
// edits still queued on top (offline: the kept copy), then streams. Started
// offline, it shows the kept copy right away, and doesn't stream.
async function openTab(name: string, { offlineStart = false } = {}) {
  vi.resetModules();
  const [active, queue, state, sync, sse, ctx, tabLock] = await Promise.all([
    import("@/lib/activeSession"),
    import("@/lib/eventQueue"),
    import("@/lib/sessionState"),
    import("@/lib/syncManager"),
    import("@/lib/sseManager"),
    import("@/lib/context"),
    import("@/lib/tabLock"),
  ]);
  active.verifiedUserId.set("me");
  active.activeSessionId.set(SID);
  const t: any = {
    ...{ name, active, queue, state, sync, sse, ctx, takenOver: false },
    board: () => ctx.questions.get().map((x) => x.key),
    // Shows that another tab edits the session, and saves nothing.
    readOnly: () => active.editingInOtherTab.get() && active.isSessionReadOnly(SID),
  };
  tabs.push(t);
  tabLock.editSessionHere(SID, () => (t.takenOver = true));
  const paintKept = () => {
    queue.boardPaintedFromSnapshot(SID);
    return queue.applyUnsyncedEvents(SID, queue.getCachedSession(SID)!).questions;
  };
  if (offlineStart) {
    ctx.questions.set(paintKept());
    return t;
  }
  sync.startSyncManager();
  await sync.flushPendingEvents(SID).catch(() => {});
  try {
    ctx.questions.set(
      queue.applyUnsyncedEvents(SID, await state.loadSessionContent(SID, "me")).questions,
    );
  } catch {
    ctx.questions.set(paintKept());
  }
  FakeEventSource.tab = name;
  sse.startSSE(SID);
  t.es = FakeEventSource.last;
  t.es.open();
  await tick(100);
  return t;
}
// The player adds a question on this tab's board.
async function add(t: any, key: number) {
  const list = [...t.ctx.questions.get(), q(key, { radius: key, lat: 0, lng: 0 })];
  t.ctx.questions.set(list);
  await t.state.saveQuestionsToServer(SID, list).catch(() => {});
  await tick(100);
}
// The player adds a question, its save still waiting in the debounce.
function debounced(t: any, key: number) {
  t.ctx.questions.set([...t.ctx.questions.get(), q(key, { radius: key, lat: 0, lng: 0 })]);
  t.state.saveQuestionsDebounced(SID, t.ctx.questions.get());
}
async function settle() {
  await vi.advanceTimersByTimeAsync(60_000);
  deliver();
  await tick(100);
}
const serverKeys = () => server.questions.map((x: any) => x.payloadJson.key);
const queuedKeys = (t: any) =>
  t.queue
    .getPendingEvents(SID)
    .map((e: any) => e.payloadJson.questions.map((x: any) => x.payloadJson.key));
async function online() {
  server.online = true;
  window.dispatchEvent(new Event("online"));
  await settle();
}

// Both edits on the server, or the tab that made one shows it can't save
// and queued none of it.
function expectNothingLost(a: any, b: any) {
  const keys = serverKeys();
  if (keys.includes(1) && keys.includes(2)) return;
  const lost = keys.includes(1) ? b : a;
  expect(lost.readOnly(), `${lost.name} saved nothing but isn't read-only`).toBe(true);
  expect(lost.takenOver).toBe(true);
  expect(queuedKeys(lost).flat()).not.toContain(lost.name === "A" ? 1 : 2);
}

beforeEach(() => {
  store.clear();
  server = { seq: 0, questions: [], events: [], online: true, mode: "sse-first", outbox: [] };
  FakeEventSource.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("localStorage", memoryStorage(store));
  vi.stubGlobal("sessionStorage", { ...memoryStorage(), getItem: () => null, setItem() {} });
  stubPage({ locks: new FakeLocks() });
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  quietConsole();
  store.set(
    `taibled-cache-${SID}`,
    JSON.stringify(
      snapshot(SID, { userId: "me", serverQuestions: { sequence: 0, questions: [] } }),
    ),
  );
});
afterEach(() => {
  for (const t of tabs.splice(0)) {
    t.sse.stopSSE();
    t.sync.stopSyncManager();
    t.state.cancelPendingQuestionSave();
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

// The audit's scenarios, unchanged: both tabs open, then A adds Q1 and B adds
// Q2 on what its board shows.
test.each(
  ["sse-first", "ack-first"].flatMap((mode) => [
    [mode, "A"],
    [mode, "B"],
  ]),
)("online, %s, %s opened first: A adds Q1, then B adds Q2", async (mode, firstOpened) => {
  server.mode = mode;
  const first = await openTab(firstOpened);
  const second = await openTab(firstOpened === "A" ? "B" : "A");
  const [a, b] = first.name === "A" ? [first, second] : [second, first];
  for (const [t, key] of [
    [a, 1],
    [b, 2],
  ]) {
    await add(t, key);
    if (mode === "ack-first") {
      deliver();
      await tick(100);
    }
  }
  await settle();
  expectNothingLost(a, b);
  // Only the tab opened last edits.
  expect([first.readOnly(), second.readOnly()]).toEqual([true, false]);
});

test("offline, both tabs open: A adds Q1, B adds Q2, then they reconnect", async () => {
  const [a, b] = [await openTab("A"), await openTab("B")];
  server.online = false;
  await add(a, 1);
  await add(b, 2);
  await online();
  expectNothingLost(a, b);
});

test("B's stream paused (backgrounded): A adds Q1, B edits before its stream delivers", async () => {
  const [a, b] = [await openTab("A"), await openTab("B")];
  b.es.paused = true;
  await add(a, 1);
  await add(b, 2);
  b.es.paused = false;
  for (const d of b.es.held.splice(0)) b.es.push(d);
  await settle();
  expectNothingLost(a, b);
});

test("B's stream dropped (backgrounded): A adds Q1, B reconnects, replays, then edits", async () => {
  const [a, b] = [await openTab("A"), await openTab("B")];
  b.es.readyState = 2;
  await add(a, 1);
  FakeEventSource.tab = "B";
  b.es.fail();
  await vi.advanceTimersByTimeAsync(31_000);
  await tick(100);
  FakeEventSource.all.findLast((es) => es.tab === "B")!.open();
  await tick(100);
  await vi.advanceTimersByTimeAsync(1000);
  await tick(100);
  await add(b, 2);
  await settle();
  expectNothingLost(a, b);
});

// What players do: edit in one tab, then open the session in another.

test.each([false, true])(
  "A adds Q1 (offline: %s), then B opens the session, from the kept copy offline, and adds Q2",
  async (offline) => {
    const a = await openTab("A");
    server.online = !offline;
    await add(a, 1);
    const b = await openTab("B");
    expect(b.board()).toEqual([1]);
    await add(b, 2);
    if (offline) {
      expect(queuedKeys(b)).toEqual([[1, 2]]);
      await online();
    } else await settle();
    expect(serverKeys()).toEqual([1, 2]);
    expect(a.readOnly()).toBe(true);
  },
);

test("A's edit still in its debounce when B opens is queued, and B's board has it", async () => {
  const a = await openTab("A");
  debounced(a, 1);
  const b = await openTab("B");
  await vi.advanceTimersByTimeAsync(1000);
  deliver();
  await tick(100);
  // A sent it on being taken over; B shows it once it lands.
  expect(serverKeys()).toEqual([1]);
  expect(b.board()).toEqual([1]);
  await add(b, 2);
  await settle();
  expect(serverKeys()).toEqual([1, 2]);
});

test("offline: A's edit still in its debounce is queued as A's window loses focus, before B opens", async () => {
  const a = await openTab("A");
  const stopFlushing = a.state.flushSavesOnPageExit();
  server.online = false;
  (navigator.locks as unknown as FakeLocks).deferred = true;
  debounced(a, 1);
  // The player goes to another window and opens the session there; A
  // hears of it only after B shows its board.
  window.dispatchEvent(new Event("blur"));
  const b = await openTab("B", { offlineStart: true });
  (navigator.locks as unknown as FakeLocks).deliver();
  await tick(100);
  expect(a.readOnly()).toBe(true);
  expect(b.board()).toEqual([1]);
  await add(b, 2);
  expect(queuedKeys(b)).toEqual([[1, 2]]);
  stopFlushing();
});

test("Use here: a read-only tab opened again takes the session back", async () => {
  const [a, b] = [await openTab("A"), await openTab("B")];
  await add(b, 2);
  expect(a.readOnly()).toBe(true);
  // Use here reloads the page: a new module graph for A.
  a.sse.stopSSE();
  const again = await openTab("A");
  expect(again.board()).toEqual([2]);
  expect(b.readOnly()).toBe(true);
  await add(again, 1);
  await add(b, 3);
  await settle();
  expect(serverKeys()).toEqual([2, 1]);
  expect(queuedKeys(b)).toEqual([]);
});

test("without Web Locks (Safari before 15.4) both tabs stay editable, as before", async () => {
  vi.stubGlobal("navigator", { onLine: true });
  const [a, b] = [await openTab("A"), await openTab("B")];
  expect([a.readOnly(), b.readOnly()]).toEqual([false, false]);
});
