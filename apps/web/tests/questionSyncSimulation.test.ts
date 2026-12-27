// Two players editing one session's questions, each on their own device,
// against a fake server that behaves as the API does, with every request,
// answer, lost answer, stream message and debounce timer interleaved at
// random (fixed seeds). Each device is its own module graph (vi.resetModules
// + dynamic import); globals (localStorage, fetch, window, document,
// EventSource, setTimeout) are routed to the calling device through
// AsyncLocalStorage, which follows awaits and the app's own timers.
//
// "owned": each player edits and deletes only their own questions (anyone
// folds or locks any), as in ordinary play: nothing may be lost, come back
// or be asked about. "shared": both edit and delete everything and decide
// what they're asked; every conflict asked must be real, and decisions
// stand. The invariants are checked in checkStep and finalChecks. With
// restores on, players also put deleted questions back from the History, as
// its Restore does; with undo on, they undo their latest delete within the
// toast's seconds, as its Undo does.
import { AsyncLocalStorage } from "node:async_hooks";

import { diffQuestionLists, type QuestionHistoryEntry } from "@searchlight/shared";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { routeNotFoundBody, SESSION_NOT_FOUND_BODY } from "./apiResponses";

const realSetTimeout = globalThis.setTimeout;
const realClearTimeout = globalThis.clearTimeout;
const realSetImmediate = globalThis.setImmediate;

// ───────────────────────── per-client globals ─────────────────────────
type Any = any;
interface Req {
  id: number;
  url: string;
  method: string;
  body?: string;
  state: "sent" | "processed";
  result?: { status: number; body: unknown };
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}
interface Timer {
  id: number;
  deadline: number;
  order: number;
  cb: () => void;
}
interface Client {
  idx: number;
  userId: string;
  store: Map<string, string>;
  win: EventTarget;
  doc: EventTarget & { visibilityState: string };
  g: Any;
  reqs: Req[];
  es: MockES | null;
  streamOpen: boolean;
  streamQueue: string[];
  timers: Timer[];
  now: number;
  // The latest delete, which only can be undone, and when (device clock).
  lastDelete: { pending: Any; at: number; step: number } | null;
}
const als = new AsyncLocalStorage<Client>();
const fallbackStore = new Map<string, string>();
const fallbackWin = new EventTarget();
const fallbackDoc = Object.assign(new EventTarget(), { visibilityState: "visible" });
const cur = () => als.getStore();
const storeOf = () => cur()?.store ?? fallbackStore;

vi.stubGlobal("localStorage", {
  getItem: (k: string) => storeOf().get(k) ?? null,
  setItem: (k: string, v: string) => void storeOf().set(k, String(v)),
  removeItem: (k: string) => void storeOf().delete(k),
  get length() {
    return storeOf().size;
  },
  key: (i: number) => [...storeOf().keys()][i] ?? null,
  clear: () => storeOf().clear(),
});
function routed(pick: () => object) {
  return new Proxy(
    {},
    {
      get(_t, prop) {
        const target = pick() as Any;
        const v = target[prop];
        return typeof v === "function" ? v.bind(target) : v;
      },
      set(_t, prop, value) {
        (pick() as Any)[prop] = value;
        return true;
      },
      has(_t, prop) {
        return prop in pick();
      },
    },
  );
}
vi.stubGlobal(
  "window",
  routed(() => cur()?.win ?? fallbackWin),
);
vi.stubGlobal(
  "document",
  routed(() => cur()?.doc ?? fallbackDoc),
);

class MockES {
  static CLOSED = 2;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readyState = 0;
  client: Client;
  constructor(public url: string) {
    const c = cur();
    if (!c) throw new Error("EventSource outside a client");
    this.client = c;
    c.es = this;
    c.streamOpen = false;
    c.streamQueue = [];
  }
  close() {
    this.readyState = 2;
    if (this.client.es === this) {
      this.client.streamOpen = false;
      this.client.streamQueue = [];
    }
  }
}
vi.stubGlobal("EventSource", MockES);
// Deletes go through deleteQuestionsWithUndo; its toast isn't drawn here.
vi.mock("react-toastify", () => ({ toast: Object.assign(() => "toast", { dismiss: () => {} }) }));
// A request waits here as long as the run makes it, while timers jump far
// ahead: its timeout (REQUEST_TIMEOUT_MS in syncManager) would cut off most
// requests. Timeouts are tested on their own (syncRetry, sseManager).
vi.mock("@/lib/loadDeadline", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/loadDeadline")>()),
  startLoadDeadline: () => ({
    signal: new AbortController().signal,
    race: <T>(work: Promise<T>) => work,
    clear: () => {},
  }),
}));

let timerIds = 1000;
let timerOrder = 0;
const timerOwner = new Map<number, Client>();
vi.stubGlobal("setTimeout", ((cb: () => void, delay = 0, ...args: unknown[]) => {
  const c = cur();
  // Only the app's own timers are the client's: the test runner's (module
  // loading, RPC) run for real. Which is which is told by who called: a
  // timer set from a file under apps/web/src/ is the app's. The routing
  // through AsyncLocalStorage alone can't tell, since vitest's own work
  // can run inside a client's context. (A moved source tree would make
  // every timer real again, and the runs would then stall: see quiesce.)
  if (!c || !/apps\/web\/src\//.test(new Error().stack ?? ""))
    return realSetTimeout(cb as Any, delay, ...args);
  const id = ++timerIds;
  c.timers.push({
    id,
    deadline: c.now + (Number(delay) || 0),
    order: ++timerOrder,
    cb: () => cb(...(args as [])),
  });
  timerOwner.set(id, c);
  return id;
}) as Any);
vi.stubGlobal("clearTimeout", ((id: unknown) => {
  if (typeof id === "number" && timerOwner.has(id)) {
    const c = timerOwner.get(id)!;
    c.timers = c.timers.filter((t) => t.id !== id);
    timerOwner.delete(id);
    return;
  }
  return realClearTimeout(id as Any);
}) as Any);

let reqIds = 0;
const fakeResponse = (status: number, body: unknown) => {
  const res = {
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (body === undefined) throw new SyntaxError("no body");
      return JSON.parse(JSON.stringify(body));
    },
    text: async () => JSON.stringify(body) ?? "",
    clone: () => res,
  };
  return res;
};
vi.stubGlobal("fetch", (url: string, init?: RequestInit) => {
  const c = cur();
  if (!c) return Promise.reject(new Error("fetch outside a client: " + url));
  return new Promise((resolve, reject) => {
    const req: Req = {
      id: ++reqIds,
      url: String(url),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
      state: "sent",
      resolve,
      reject,
    };
    c.reqs.push(req);
    if (req.method === "PUT") run.puts++;
  });
});

// ───────────────────────── fake server ─────────────────────────
interface Server {
  sid: string;
  seq: number;
  list: Array<{ clientUuid: string; ordinal: number; payloadJson: Any }>;
  committed: Map<string, number>;
  events: Any[];
}
let server: Server;
let clients: Client[] = [];

function serve(c: Client, req: Req): { status: number; body: unknown } {
  const u = new URL(req.url);
  const parts = u.pathname.split("/").filter(Boolean); // sessions, sid, ...
  if (parts[0] !== "sessions" || parts[1] !== server.sid)
    return { status: 404, body: SESSION_NOT_FOUND_BODY };
  const rest = parts.slice(2).join("/");
  if (req.method === "GET" && rest === "questions") {
    return { status: 200, body: { questions: server.list, sequence: server.seq } };
  }
  if (req.method === "GET" && rest === "questions/changes") {
    // As the API answers.
    const after = Number(u.searchParams.get("after"));
    const until = u.searchParams.has("until") ? Number(u.searchParams.get("until")) : Infinity;
    const keys = (u.searchParams.get("keys") ?? "").split(",").map(Number);
    const rows = server.events.filter(
      (e) => e.type === "questions.replace" && e.sequence > after && e.sequence <= until,
    );
    const page = rows.slice(0, 500);
    return {
      status: 200,
      body: {
        changes: page.map((e) => ({
          sequence: e.sequence,
          userId: e.userId,
          displayName: e.userId,
          questions: e.payloadJson.questions
            .map((x: Any) => x.payloadJson)
            .filter((q: Any) => keys.includes(q.key)),
        })),
        ...(rows.length > 500 ? { truncated: true } : {}),
      },
    };
  }
  if (req.method === "GET" && rest === "events/cursor") {
    return { status: 200, body: { sequence: server.seq } };
  }
  if (req.method === "GET" && rest === "events") {
    const after = Number(u.searchParams.get("after") ?? 0);
    const limit = Number(u.searchParams.get("limit") ?? 50);
    const rows = server.events.filter((e) => e.sequence > after);
    const page = rows.slice(0, limit);
    const nextAfter = rows.length > limit ? page.at(-1).sequence : null;
    return { status: 200, body: { events: page, nextAfter } };
  }
  if (req.method === "PUT" && rest === "questions") {
    const body = JSON.parse(req.body!);
    const { replacementId, questions: incoming, baseSequence } = body;
    if (server.committed.has(replacementId)) {
      return {
        status: 200,
        body: { sequence: server.committed.get(replacementId), duplicate: true },
      };
    }
    if (baseSequence !== undefined) {
      // Only question replaces in this session: any later event is one.
      if (
        baseSequence > server.seq ||
        server.events.some((e) => e.sequence > baseSequence && e.type === "questions.replace")
      ) {
        return { status: 409, body: { code: "QUESTIONS_CHANGED" } };
      }
    }
    server.seq += 1;
    server.list = JSON.parse(JSON.stringify(incoming));
    server.committed.set(replacementId, server.seq);
    const record = {
      id: `ev-${server.seq}`,
      sessionId: server.sid,
      userId: c.userId,
      sequence: server.seq,
      type: "questions.replace",
      payloadJson: { replacementId, questions: JSON.parse(JSON.stringify(incoming)) },
      clientUuid: `questions-replace-${replacementId}`,
      clientCreatedAt: "2026-01-01T00:00:00.000Z",
      serverReceivedAt: "2026-01-01T00:00:00.000Z",
    };
    server.events.push(record);
    run.commitStep.set(server.seq, run.step);
    run.log.push(
      `    server: seq ${server.seq} ← ${c.userId} [${labelsOf(server.list.map((x) => x.payloadJson))}]`,
    );
    for (const other of clients) {
      if (other.streamOpen) other.streamQueue.push(JSON.stringify(record));
    }
    if (baseSequence === undefined) return { status: 204, body: undefined };
    return { status: 200, body: { sequence: server.seq } };
  }
  return { status: 404, body: routeNotFoundBody(req.method, `${u.pathname}${u.search}`) };
}

// ───────────────────────── helpers ─────────────────────────
const flush = () => new Promise<void>((r) => realSetImmediate(r));
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const keyOf = (q: Any) => q?.key as number;
// A pick is a fraction of the list (random runs) or an index (traces).
const nth = <T>(list: T[], pick: number) =>
  list[Number.isInteger(pick) ? pick : Math.floor(pick * list.length)];
const labelOf = (q: Any) => (q ? (q.data?.label as string) : null);
const labelsOf = (list: Any[]) =>
  list.map((q) => `${q.key}:${q.data.label}${q.data.drag ? "*" : ""}`).join(" ");
const mkQ = (key: number, label: string) => ({ id: "radius", key, data: { label } });

function owner(key: number): number {
  if (key < 1000) return (key - 1) % 2;
  return Math.floor(key / 1000) - 1;
}

function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function loadGraph() {
  vi.resetModules();
  const g: Any = {};
  const names: Record<string, string> = {
    activeSession: "@/lib/activeSession",
    context: "@/lib/context",
    eventQueue: "@/lib/eventQueue",
    suppress: "@/lib/questionSaveSuppress",
    sessionState: "@/lib/sessionState",
    sse: "@/lib/sseManager",
    sync: "@/lib/syncManager",
    merge: "@/lib/questionMerge",
    store: "@/game-definition/store",
    history: "@/lib/questionHistory",
    questionUndo: "@/lib/questionUndo",
    undo: "@/lib/deleteQuestionsWithUndo",
    lines: "@/lib/historyLines",
    conflicts: "@/lib/questionConflicts",
  };
  for (const [name, path] of Object.entries(names)) g[name] = await import(/* @vite-ignore */ path);
  return g;
}

// ───────────────────────── a run ─────────────────────────
type Mode = "owned" | "shared";
type Action =
  | {
      t: "user";
      c: number;
      kind: "add" | "edit" | "drag" | "collapse" | "delete" | "resolve" | "restore" | "undo";
      pick: number;
      choice?: "mine" | "theirs";
    }
  | { t: "timer"; c: number }
  | { t: "arrive"; c: number; pick: number }
  | { t: "respond"; c: number; pick: number; lose: boolean }
  | { t: "fail"; c: number; pick: number }
  | { t: "sse"; c: number }
  | { t: "drop"; c: number }
  | { t: "open"; c: number }
  // Real time passing, in a trace only: lists and deletes are told apart
  // by when they were made (Date.now), which within a millisecond can't.
  | { t: "pause"; c: number; ms: number };

interface HistoryEntry {
  step: number;
  c: number;
  key: number;
  kind: "add" | "edit" | "delete" | "resolve" | "restore" | "undo";
  label: string | null;
  // An undo under the deleted key.
  sameKey?: true;
}

const newRun = () => ({
  puts: 0,
  log: [] as string[],
  history: [] as HistoryEntry[],
  labelAuthor: new Map<string, number>(),
  // Who restored each question and the label it came back with, by its
  // new key: the label was written before, maybe by the other player.
  restoredBy: new Map<number, { c: number; label: string | null }>(),
  // The step at which each server sequence was saved.
  commitStep: new Map<number, number>(),
  // Undos put back under the deleted key: the delete never left the device.
  sameKeyUndos: [] as Array<{ c: number; key: number; from: number; to: number }>,
  // Conflicts as recorded: who, when, which.
  conflictLog: [] as Array<{ step: number; c: number; key: number; kind: string }>,
  addCount: [0, 0],
  labelCount: 0,
  step: 0,
  conflictsSeen: new Map<string, Any>(),
  conflictKeys: new Set<number>(),
  violations: [] as string[],
  losses: 0,
  publishes: 0,
  resolutions: [] as Array<{
    step: number;
    c: number;
    key: number;
    chosen: Any;
    choice: string;
    theirs?: Any;
  }>,
});
let run = newRun();
let sidCounter = 0;
const INITIAL = [1, 2, 3, 4];
// How long a delete's Undo is offered (its toast), on the device clock.
const UNDO_WINDOW_MS = 8000;

// Runs fn as the client; never waits on a promise it returns (a timer's
// async callback may wait on the network, which the driver controls).
async function inClient(c: Client, fn: () => unknown): Promise<void> {
  als.run(c, () => {
    const out = fn() as Any;
    if (out && typeof out.then === "function") out.then(undefined, () => {});
  });
  await flush();
}

async function setup() {
  const sid = `sim-${++sidCounter}`;
  const init = INITIAL.map((k) => mkQ(k, `init-${k}`));
  server = {
    sid,
    seq: 3,
    list: init.map((payloadJson, ordinal) => ({
      clientUuid: `s-${ordinal}`,
      ordinal,
      payloadJson: clone(payloadJson),
    })),
    committed: new Map(),
    events: [],
  };
  run = newRun();
  for (const k of INITIAL) run.labelAuthor.set(`init-${k}`, -1);
  for (const c of clients) {
    // Tear the last run down.
    await inClient(c, () => {
      c.g.sse.stopSSE();
      c.g.sessionState.cancelPendingQuestionSave();
      c.g.activeSession.activeSessionId.set("");
    });
    for (const t of c.timers) timerOwner.delete(t.id);
    c.timers = [];
    c.lastDelete = null;
    c.reqs = [];
    c.es = null;
    c.streamOpen = false;
    c.streamQueue = [];
    c.store.clear();
    await inClient(c, () => {
      const { activeSession, context, eventQueue, conflicts, suppress, sse } = c.g;
      activeSession.verifiedUserId.set(c.userId);
      activeSession.offlineUserId.set(null);
      activeSession.activeSessionId.set(sid);
      conflicts.setQuestionDecisionsPossible(true);
      eventQueue.setCachedSession({
        sessionId: sid,
        userId: c.userId,
        strokes: [],
        questions: clone(init),
        serverQuestions: { sequence: 3, questions: clone(init) },
        lastSyncedAt: 1,
        lastSequence: 3,
      });
      context.questions.set(suppress.suppressQuestionSave(clone(init)));
      sse.startSSE(sid);
    });
  }
  return sid;
}

function conflictsStored(c: Client): Any[] {
  const raw = c.store.get(`taibled-conflicts-${server.sid}~${c.userId}`);
  return raw ? JSON.parse(raw) : [];
}
function unsynced(c: Client): Any[] {
  const raw = c.store.get(`taibled-pending-${server.sid}~${c.userId}`);
  return raw ? (JSON.parse(raw) as Any[]) : [];
}

const note = (c: number, key: number, kind: HistoryEntry["kind"], label: string | null) =>
  run.history.push({ step: run.step, c, key, kind, label });

function newLabel(c: number) {
  const label = `c${c}.${++run.labelCount}`;
  run.labelAuthor.set(label, c);
  return label;
}

function candidates(c: Client, mode: Mode, needOwn: boolean): Any[] {
  const board = c.g.context.questions.get() as Any[];
  return board.filter(
    (q) => typeof q?.key === "number" && (!needOwn || mode === "shared" || owner(q.key) === c.idx),
  );
}

// The server's history as the History route gives it (see
// question-history.ts in the API), newest first.
function historyEntries(): QuestionHistoryEntry[] {
  let prev: unknown[] = INITIAL.map((k) => mkQ(k, `init-${k}`));
  const entries: QuestionHistoryEntry[] = [];
  for (const e of server.events) {
    if (e.type !== "questions.replace") continue;
    const list = e.payloadJson.questions.map((x: Any) => x.payloadJson);
    const diff = diffQuestionLists(prev, list);
    prev = list;
    if (diff.changes.length === 0 && !diff.reordered) continue;
    entries.push({
      sequence: e.sequence,
      userId: e.userId,
      displayName: e.userId,
      at: e.serverReceivedAt,
      changes: diff.changes,
      ...(diff.reordered ? { reordered: true as const } : {}),
      ...(diff.prevOrder ? { order: diff.prevOrder } : {}),
    });
  }
  return entries.reverse();
}

interface RestoreCandidate {
  key: number;
  version: Any;
  order: number[];
  index: number;
}

// What the device's History offers to restore, read from its lines as the
// UI does: deleted questions not back on its board, under their key or as a
// copy (backAs, as restorable() checks), not held for a decision
// (restoreBlocked), and in owned mode its own.
function restoreCandidates(c: Client, mode: Mode): RestoreCandidate[] {
  const board = c.g.context.questions.get() as Any[];
  const lines = c.g.lines.historyLines(historyEntries(), {}) as Any[];
  const out: RestoreCandidate[] = [];
  for (const line of lines) {
    for (const removed of line.removed ?? []) {
      if (
        c.g.questionUndo.backAs(removed, board, removed.order) ||
        (mode === "owned" && owner(removed.key) !== c.idx) ||
        c.g.history.restoreBlocked(removed) !== null
      )
        continue;
      out.push({
        key: removed.key,
        version: removed.question,
        order: line.order ?? [],
        index: removed.index,
      });
    }
  }
  return out.sort((x, y) => x.key - y.key);
}

// Whether that side wrote a question's label: it's its own, or it restored
// the question (by its new key) with that label.
const wrote = (key: number, label: string | null, c: number) => {
  if (label === null) return false;
  if (run.labelAuthor.get(label) === c) return true;
  const restored = run.restoredBy.get(key);
  return restored?.c === c && restored.label === label;
};

async function applyUser(a: Extract<Action, { t: "user" }>, mode: Mode): Promise<string | null> {
  const c = clients[a.c];
  const { context, conflicts } = c.g;
  const sid = server.sid;
  if (a.kind === "add") {
    const key = 1000 * (a.c + 1) + ++run.addCount[a.c];
    const label = newLabel(a.c);
    await inClient(c, () => {
      const board = context.questions.get();
      board.push(mkQ(key, label));
      context.questions.set([...board]);
    });
    note(a.c, key, "add", label);
    run.publishes++;
    return `add ${key}:${label}`;
  }
  if (a.kind === "resolve") {
    const held = [...(conflicts.questionConflicts.get() as Any[])].sort((x, y) => x.key - y.key);
    if (held.length === 0) return null;
    const conflict = nth(held, a.pick);
    const choice = a.choice ?? "mine";
    const chosen = conflict[choice];
    const before = (context.questions.get() as Any[]).map(keyOf);
    await inClient(c, () => conflicts.resolveQuestionConflict(sid, conflict.key, choice));
    note(a.c, conflict.key, "resolve", labelOf(chosen));
    // Kept, the question is back: an unchanged copy of it that Restore
    // or Undo put back meanwhile goes, deleted by the decision.
    const after = (context.questions.get() as Any[]).map(keyOf);
    for (const key of before) {
      if (key === conflict.key || after.includes(key)) continue;
      note(a.c, key, "delete", null);
    }
    run.resolutions.push({
      step: run.step,
      c: a.c,
      key: conflict.key,
      chosen,
      choice,
      theirs: conflict.theirs,
    });
    run.publishes++;
    return `resolve ${conflict.key} → ${choice} (${labelOf(chosen)})`;
  }
  if (a.kind === "undo") {
    const last = c.lastDelete;
    if (!last || c.now - last.at > UNDO_WINDOW_MS) return null;
    c.lastDelete = null;
    let undone: Any = null;
    await inClient(c, () => {
      undone = c.g.undo.undoQuestionDeletion(
        last.pending,
        () => 1000 * (a.c + 1) + ++run.addCount[a.c],
      );
    });
    if (!undone || undone.placed.length === 0) {
      return `undo (already back: ${undone?.alreadyBack ?? 0})`;
    }
    const said: string[] = [];
    for (const { from, key } of undone.placed as Any[]) {
      const deleted = last.pending.deletion.removed.find((r: Any) => r.question.key === from);
      const label = labelOf(deleted?.question);
      // Checked under the key it's back under, like a restore.
      run.history.push({
        step: run.step,
        c: a.c,
        key,
        kind: "undo",
        label,
        ...(key === from ? { sameKey: true as const } : {}),
      });
      run.restoredBy.set(key, { c: a.c, label });
      // Asked about while the delete was still here (a merge met it),
      // the Undo settles that: nothing left to decide.
      if (
        key === from &&
        conflictsStored(c).some((x: Any) => x.key === key && x.kind === "we-deleted")
      )
        run.violations.push(`U2 c${a.c} still asked about its undone delete of ${key}`);
      if (key === from) run.sameKeyUndos.push({ c: a.c, key, from: last.step, to: run.step });
      said.push(key === from ? `${key}` : `${from} as ${key}`);
    }
    run.publishes++;
    return `undo ${said.join(", ")}`;
  }
  if (a.kind === "restore") {
    const options = restoreCandidates(c, mode);
    if (options.length === 0) return null;
    const { key, version, order, index } = nth(options, a.pick);
    const label = labelOf(version);
    // As restoreFromHistory does, from the same pieces: it can't be
    // called itself, as its restorable() re-reads the deleted question
    // with the app's schema, which these bare test questions (a label,
    // no pin) don't pass; restoreCandidates makes the same checks
    // otherwise. A copy under a new key, here from the
    // restorer's range so owner() still tells whose it is. (Undo does
    // the same once the delete may have reached the server; before, it
    // puts the same key back: see the "undo" action.)
    const fresh = 1000 * (a.c + 1) + ++run.addCount[a.c];
    await inClient(c, () => {
      const next = c.g.questionUndo.placeRestored(context.questions.get(), order, [
        { from: key, index, question: c.g.questionUndo.asRestored(version, fresh) },
      ]);
      if (next) context.questions.set(next);
    });
    // Checked under its new key; the old key's delete stands.
    note(a.c, fresh, "restore", label);
    run.restoredBy.set(fresh, { c: a.c, label });
    run.publishes++;
    return `restore ${key} as ${fresh}:${label}`;
  }
  const own = a.kind === "edit" || a.kind === "delete";
  const list = candidates(c, mode, own);
  if (list.length === 0) return null;
  const target = nth(list, a.pick);
  const key = target.key as number;
  if (a.kind === "edit") {
    const label = newLabel(a.c);
    await inClient(c, () => {
      target.data.label = label;
      context.questions.set([...context.questions.get()]);
    });
    note(a.c, key, "edit", label);
    run.publishes++;
    return `edit ${key} → ${label}`;
  }
  if (a.kind === "drag") {
    await inClient(c, () => {
      target.data.drag = !target.data.drag;
      context.questions.set([...context.questions.get()]);
    });
    run.publishes++;
    return `drag ${key} → ${target.data.drag}`;
  }
  if (a.kind === "collapse") {
    // As the cards do: in place, not published.
    await inClient(c, () => {
      target.data.collapsed = !target.data.collapsed;
    });
    return `collapse ${key} (silent)`;
  }
  // delete, as the cards do: undoable for a few seconds.
  await inClient(c, () => {
    const pending = c.g.undo.deleteQuestionsWithUndo([key]);
    c.lastDelete = pending ? { pending, at: c.now, step: run.step } : null;
  });
  note(a.c, key, "delete", null);
  run.publishes++;
  return `delete ${key}`;
}

async function applyAction(a: Action, mode: Mode): Promise<string | null> {
  const c = clients[a.c];
  switch (a.t) {
    case "user":
      return applyUser(a, mode);
    case "timer": {
      if (c.timers.length === 0) return null;
      c.timers.sort((x, y) => x.deadline - y.deadline || x.order - y.order);
      const t = c.timers.shift()!;
      timerOwner.delete(t.id);
      c.now = Math.max(c.now, t.deadline);
      await inClient(c, t.cb);
      return `timer@${t.deadline}`;
    }
    case "arrive": {
      const sent = c.reqs.filter((r) => r.state === "sent");
      if (sent.length === 0) return null;
      const req = nth(sent, a.pick);
      req.result = serve(c, req);
      req.state = "processed";
      const what =
        req.method === "PUT"
          ? `PUT base=${JSON.parse(req.body!).baseSequence} rid=${JSON.parse(req.body!).replacementId.slice(0, 4)} [${labelsOf(JSON.parse(req.body!).questions.map((x: Any) => x.payloadJson))}]`
          : `${req.method} ${new URL(req.url).pathname.split("/").slice(3).join("/")}${new URL(req.url).search}`;
      return `arrive ${what} → ${req.result.status}${(req.result.body as Any)?.duplicate ? " dup" : ""}`;
    }
    case "respond": {
      const done = c.reqs.filter((r) => r.state === "processed");
      if (done.length === 0) return null;
      const req = nth(done, a.pick);
      c.reqs = c.reqs.filter((r) => r !== req);
      if (a.lose) {
        run.losses++;
        await als.run(c, async () => req.reject(new TypeError("Failed to fetch")));
      } else {
        await als.run(c, async () =>
          req.resolve(fakeResponse(req.result!.status, req.result!.body)),
        );
      }
      await flush();
      return `${a.lose ? "LOSE answer" : "answer"} ${req.method} ${req.result!.status}`;
    }
    case "fail": {
      const sent = c.reqs.filter((r) => r.state === "sent");
      if (sent.length === 0) return null;
      const req = nth(sent, a.pick);
      c.reqs = c.reqs.filter((r) => r !== req);
      run.losses++;
      await als.run(c, async () => req.reject(new TypeError("Failed to fetch")));
      await flush();
      return `FAIL request ${req.method} ${new URL(req.url).pathname.split("/").slice(3).join("/")}`;
    }
    case "sse": {
      if (!c.streamOpen || c.streamQueue.length === 0 || !c.es) return null;
      const data = c.streamQueue.shift()!;
      const es = c.es;
      await inClient(c, () => es.onmessage?.({ data }));
      return `sse seq ${JSON.parse(data).sequence}`;
    }
    case "drop": {
      if (!c.es || !c.streamOpen) return null;
      const es = c.es;
      c.streamOpen = false;
      c.streamQueue = [];
      es.readyState = 2;
      await inClient(c, () => es.onerror?.({}));
      return `stream dropped`;
    }
    case "pause":
      await new Promise((r) => realSetTimeout(r, a.ms));
      return null;
    case "open": {
      if (!c.es || c.es.readyState !== 0) return null;
      const es = c.es;
      es.readyState = 1;
      c.streamOpen = true;
      c.streamQueue = [];
      await inClient(c, () => es.onopen?.({}));
      return `stream open`;
    }
  }
}

function enabled(
  mode: Mode,
  userBudget: boolean,
  rng: () => number,
  withRestores = false,
  withUndo = false,
): Action[] {
  const out: Array<[number, Action]> = [];
  for (const c of clients) {
    const i = c.idx;
    if (userBudget) {
      out.push([1.2, { t: "user", c: i, kind: "add", pick: rng() }]);
      out.push([2.5, { t: "user", c: i, kind: "edit", pick: rng() }]);
      out.push([1.2, { t: "user", c: i, kind: "drag", pick: rng() }]);
      out.push([0.4, { t: "user", c: i, kind: "collapse", pick: rng() }]);
      out.push([0.8, { t: "user", c: i, kind: "delete", pick: rng() }]);
      if (mode === "shared" && (c.g.conflicts.questionConflicts.get() as Any[]).length > 0) {
        out.push([
          2,
          {
            t: "user",
            c: i,
            kind: "resolve",
            pick: rng(),
            choice: rng() < 0.5 ? "mine" : "theirs",
          },
        ]);
      }
      // Only with restores on: another draw would change every
      // seeded run without them.
      if (withUndo && c.lastDelete && c.now - c.lastDelete.at <= UNDO_WINDOW_MS)
        out.push([1.5, { t: "user", c: i, kind: "undo", pick: 0 }]);
      if (withRestores && restoreCandidates(c, mode).length > 0)
        out.push([2, { t: "user", c: i, kind: "restore", pick: rng() }]);
    }
    if (c.timers.length > 0) out.push([3, { t: "timer", c: i }]);
    if (c.reqs.some((r) => r.state === "sent")) {
      out.push([3, { t: "arrive", c: i, pick: rng() }]);
      out.push([0.15, { t: "fail", c: i, pick: rng() }]);
    }
    if (c.reqs.some((r) => r.state === "processed")) {
      out.push([3, { t: "respond", c: i, pick: rng(), lose: false }]);
      out.push([0.4, { t: "respond", c: i, pick: rng(), lose: true }]);
    }
    if (c.streamOpen && c.streamQueue.length > 0) out.push([3, { t: "sse", c: i }]);
    if (c.streamOpen) out.push([0.1, { t: "drop", c: i }]);
    if (c.es && c.es.readyState === 0) out.push([2, { t: "open", c: i }]);
  }
  const total = out.reduce((s, [w]) => s + w, 0);
  let r = rng() * total;
  for (const [w, a] of out) {
    r -= w;
    if (r <= 0) return [a];
  }
  return out.length ? [out.at(-1)![1]] : [];
}

async function quiesce(mode: Mode, maxSteps = 600): Promise<boolean> {
  for (let i = 0; i < maxSteps; i++) {
    let did: string | null = null;
    for (const c of clients) {
      for (const a of [
        { t: "arrive", c: c.idx, pick: 0 },
        { t: "respond", c: c.idx, pick: 0, lose: false },
        { t: "sse", c: c.idx },
        { t: "open", c: c.idx },
      ] as Action[]) {
        did = await applyAction(a, mode);
        if (did) {
          run.log.push(`  q c${c.idx}: ${did}`);
          break;
        }
      }
      if (did) break;
    }
    if (!did) {
      // Timers last: the earliest of any client.
      const withTimers = clients.filter((c) => c.timers.length > 0);
      if (withTimers.length === 0) return true;
      const c = withTimers.sort(
        (x, y) =>
          Math.min(...x.timers.map((t) => t.deadline - x.now)) -
          Math.min(...y.timers.map((t) => t.deadline - y.now)),
      )[0];
      did = await applyAction({ t: "timer", c: c.idx }, mode);
      run.log.push(`  q c${c.idx}: ${did}`);
    }
    await checkStep(mode);
  }
  return false;
}

function substanceKey(q: Any) {
  if (!q) return "∅";
  const data = { ...q.data };
  delete data.collapsed;
  delete data.drag;
  return JSON.stringify({ id: q.id, data });
}

async function checkStep(mode: Mode) {
  for (const c of clients) {
    for (const conflict of conflictsStored(c)) {
      const id = `${c.idx}|${conflict.key}|${substanceKey(conflict.mine)}|${substanceKey(conflict.theirs)}|${conflict.theirsSequence}`;
      if (run.conflictsSeen.has(id)) continue;
      run.conflictsSeen.set(id, conflict);
      run.conflictKeys.add(conflict.key);
      run.conflictLog.push({ step: run.step, c: c.idx, key: conflict.key, kind: conflict.kind });
      run.log.push(
        `    !! c${c.idx} holds ${conflict.kind} ${conflict.key}: mine=${labelOf(conflict.mine)} theirs=${labelOf(conflict.theirs)} base=${labelOf(conflict.base)}`,
      );
      if (mode === "owned") {
        run.violations.push(
          `I4 conflict recorded in owned mode: c${c.idx} ${conflict.kind} key ${conflict.key} mine=${labelOf(conflict.mine)} theirs=${labelOf(conflict.theirs)} base=${labelOf(conflict.base)}`,
        );
        continue;
      }
      // J1: a real conflict.
      const problems: string[] = [];
      if (substanceKey(conflict.mine) === substanceKey(conflict.theirs))
        problems.push("mine == theirs");
      if (substanceKey(conflict.base) === substanceKey(conflict.mine))
        problems.push("base == mine");
      if (substanceKey(conflict.base) === substanceKey(conflict.theirs))
        problems.push("base == theirs");
      // Written by that side, or put back by it with a restore.
      const mineBy = conflict.mine ? run.labelAuthor.get(labelOf(conflict.mine)!) : undefined;
      const theirsBy = conflict.theirs ? run.labelAuthor.get(labelOf(conflict.theirs)!) : undefined;
      if (conflict.mine && !wrote(conflict.key, labelOf(conflict.mine), c.idx))
        problems.push(`mine authored by ${mineBy}`);
      if (conflict.theirs && !wrote(conflict.key, labelOf(conflict.theirs), 1 - c.idx))
        problems.push(`theirs authored by ${theirsBy}`);
      if (
        !conflict.theirs &&
        !run.history.some(
          (h) =>
            h.c === 1 - c.idx &&
            h.key === conflict.key &&
            (h.kind === "delete" || (h.kind === "resolve" && h.label === null)),
        )
      )
        problems.push("theirs deleted but other never deleted it");
      if (
        !conflict.mine &&
        !run.history.some(
          (h) =>
            h.c === c.idx &&
            h.key === conflict.key &&
            (h.kind === "delete" || (h.kind === "resolve" && h.label === null)),
        )
      )
        problems.push("mine deleted but we never deleted it");
      if (problems.length)
        run.violations.push(
          `J1 false conflict c${c.idx} ${conflict.kind} key ${conflict.key} mine=${labelOf(conflict.mine)} theirs=${labelOf(conflict.theirs)} base=${labelOf(conflict.base)}: ${problems.join(", ")}`,
        );
    }
  }
}

function finalChecks(mode: Mode, quiet: boolean, quiescePuts: number) {
  const v = run.violations;
  if (!quiet) v.push(`I5 no quiescence (loop?) after ${run.puts} PUTs`);
  const serverQs = server.list.map((x) => x.payloadJson);
  const serverByKey = new Map(serverQs.map((q: Any) => [q.key, q]));
  if (serverByKey.size !== serverQs.length)
    v.push(`I0 duplicate keys on server: ${labelsOf(serverQs)}`);
  const putBound = 4 * (run.publishes + 1) + 4 * run.losses + 8;
  if (run.puts > putBound) v.push(`I5 too many PUTs: ${run.puts} > ${putBound}`);
  if (quiescePuts > 4 * (run.publishes + 1) + 4 * run.losses + 8)
    v.push(`I5 PUTs during quiescence ${quiescePuts}`);
  for (const c of clients) {
    const board = c.g.context.questions.get() as Any[];
    const left = unsynced(c);
    if (left.length)
      v.push(`Q c${c.idx} still has ${left.length} unsynced list(s) after quiescence`);
    const bs = board.map((q) => `${q.key}=${substanceKey(q)}`).sort();
    const ss = serverQs.map((q: Any) => `${q.key}=${substanceKey(q)}`).sort();
    if (JSON.stringify(bs) !== JSON.stringify(ss)) {
      v.push(
        `I1 c${c.idx} board != server: board [${labelsOf(board)}] server [${labelsOf(serverQs)}]`,
      );
    } else if (board.map(keyOf).join() !== serverQs.map(keyOf).join()) {
      v.push(
        `I1o c${c.idx} board order != server order: board [${labelsOf(board)}] server [${labelsOf(serverQs)}]`,
      );
    }
    const cached = JSON.parse(c.store.get(`taibled-cache-${server.sid}`) ?? "{}");
    if (cached.lastSequence !== server.seq)
      v.push(`I7 c${c.idx} stream not caught up: ${cached.lastSequence} vs ${server.seq}`);
    if (mode === "shared" && conflictsStored(c).length)
      v.push(`J2 c${c.idx} conflicts left after resolution rounds: ${conflictsStored(c).length}`);
  }
  // An Undo under the deleted key: the delete never left the device, so
  // no list of its saved between the delete and the Undo lacks it, and it
  // left no "we deleted it" to decide.
  for (const u of run.sameKeyUndos) {
    const userId = clients[u.c].userId;
    // Until its next delete of the key, if any.
    const until =
      run.history.find(
        (h) => h.c === u.c && h.key === u.key && h.kind === "delete" && h.step > u.to,
      )?.step ?? Infinity;
    let had = INITIAL.includes(u.key);
    let leaked = false;
    for (const e of server.events) {
      const has = e.payloadJson.questions.some((x: Any) => x.payloadJson.key === u.key);
      const at = run.commitStep.get(e.sequence) ?? 0;
      if (had && !has && e.userId === userId && at >= u.from && at < until) leaked = true;
      had = has;
    }
    if (leaked)
      v.push(`U1 c${u.c} undid ${u.key} under its key, but its delete reached the server`);
    if (
      run.conflictLog.some(
        (x) =>
          x.c === u.c &&
          x.key === u.key &&
          x.kind === "we-deleted" &&
          x.step > u.to &&
          x.step < until,
      )
    )
      v.push(`U2 c${u.c}'s undone delete of ${u.key} was asked about`);
  }
  // Per key, what each player did.
  const keys = new Set<number>([...INITIAL, ...run.history.map((h) => h.key)]);
  for (const key of keys) {
    const hs = run.history.filter((h) => h.key === key);
    const now = serverByKey.get(key);
    if (mode === "owned") {
      const own = hs.filter((h) => h.c === owner(key));
      // A restore brings it back; a later delete takes it away again.
      const deleted =
        [...own]
          .reverse()
          .find(
            (h) =>
              h.kind === "add" || h.kind === "delete" || h.kind === "restore" || h.kind === "undo",
          )?.kind === "delete";
      const last = [...own]
        .reverse()
        .find(
          (h) => h.kind === "edit" || h.kind === "add" || h.kind === "restore" || h.kind === "undo",
        );
      const expected = last?.label ?? `init-${key}`;
      if (deleted && now) v.push(`I3 deleted ${key} came back: ${labelOf(now)}`);
      if (!deleted && !now)
        v.push(`I2 ${key} (${expected}) lost; its owner c${owner(key)} didn't delete it last`);
      if (!deleted && now && labelOf(now) !== expected)
        v.push(`I6 ${key} on server is ${labelOf(now)}, owner's last edit was ${expected}`);
    } else {
      const removedBySomeone = hs.some(
        (h) => h.kind === "delete" || (h.kind === "resolve" && h.label === null),
      );
      if (!now && !removedBySomeone) v.push(`I2 ${key} lost; nobody deleted it`);
      if (!run.conflictKeys.has(key) && hs.length > 0) {
        let last = hs.at(-1)!;
        // Undone under its key, the delete never happened: the
        // question is back as it was, so the other player's edit or
        // delete of it merges in as over any question. Only one
        // the player's version doesn't already include: made after
        // the player's own last change of it before the delete (an
        // earlier Undo under its key changed nothing). Their own
        // Undo under its key takes their delete back: their version
        // stands.
        if (last.kind === "undo" && last.sameKey) {
          const undone = last;
          const deletedAt =
            run.sameKeyUndos.find((u) => u.c === undone.c && u.key === key && u.to === undone.step)
              ?.from ?? undone.step;
          const ownBefore =
            hs
              .filter(
                (h) => h.c === undone.c && h.step < deletedAt && h.kind !== "delete" && !h.sameKey,
              )
              .at(-1)?.step ?? -Infinity;
          const theirs = hs
            .filter(
              (h) =>
                h.c !== undone.c &&
                h.step > ownBefore &&
                (h.kind === "edit" || h.kind === "delete" || (h.kind === "undo" && h.sameKey)),
            )
            .at(-1);
          if (theirs && (theirs.kind === "delete" ? !now : labelOf(now) === theirs.label))
            last = theirs;
        }
        if (last.kind === "delete" && now)
          v.push(
            `I3 ${key}: last op delete by c${last.c}, no conflict, but on server: ${labelOf(now)}`,
          );
        if (last.kind !== "delete" && last.label !== null && !now)
          v.push(
            `I2 ${key}: last op ${last.kind} ${last.label} by c${last.c}, no conflict, but gone`,
          );
        if (last.kind !== "delete" && now && labelOf(now) !== last.label)
          v.push(
            `I6 ${key}: last op ${last.kind} ${last.label} by c${last.c}, no conflict, server has ${labelOf(now)}`,
          );
      }
      // J2: the last resolution of a key stands unless edited after it.
      const res = run.resolutions.filter((r) => r.key === key).at(-1);
      if (res) {
        const after = hs.filter(
          (h) => h.step > res.step || (h.step === res.step && h.kind !== "resolve"),
        );
        const editedAfter = run.history.some((h) => h.key === key && h.step > res.step);
        // The other player's version newer than the `theirs` decided
        // on (edited before the decision, saved after) may stand.
        const counter = (label: string | null) => (label ? Number(label.split(".")[1] ?? -1) : -1);
        const nowBy = now ? run.labelAuthor.get(labelOf(now)!) : undefined;
        const newerTheirs =
          now &&
          nowBy === 1 - res.c &&
          counter(labelOf(now)) > counter(labelOf((res as Any).theirs));
        const deletedSince =
          !now &&
          run.history.some((h) => h.key === key && h.c === 1 - res.c && h.kind === "delete");
        if (
          !editedAfter &&
          !newerTheirs &&
          !deletedSince &&
          substanceKey(now ?? null) !== substanceKey(res.chosen)
        ) {
          v.push(
            `J2 ${key}: c${res.c} chose ${res.choice} (${labelOf(res.chosen)}) last; server has ${labelOf(now)}`,
          );
        }
        void after;
      }
    }
  }
}

// One seed: play `length` random actions, let everything settle, decide
// what's left to decide (shared), check.
async function runSeed(
  seed: number,
  mode: Mode,
  length: number,
  withRestores = false,
  withUndo = false,
): Promise<string[]> {
  await setup();
  const rng = mulberry32(seed);
  for (let i = 0; i < length; i++) {
    const [a] = enabled(mode, i < length * 0.85, rng, withRestores, withUndo);
    if (!a) break;
    run.step++;
    const did = await applyAction(a, mode);
    if (did) run.log.push(`${String(run.step).padStart(3)} c${a.c}: ${did}`);
    await checkStep(mode);
  }
  return settleAndCheck(mode, mulberry32(seed ^ 0x9e3779b9));
}

async function settleAndCheck(mode: Mode, rng: () => number): Promise<string[]> {
  const putsBefore = run.puts;
  let quiet = await quiesce(mode);
  if (mode === "shared") {
    for (let round = 0; quiet && round < 8; round++) {
      let any = false;
      for (const c of clients) {
        const sorted = () =>
          [...(c.g.conflicts.questionConflicts.get() as Any[])].sort(
            (x: Any, y: Any) => x.key - y.key,
          );
        for (const conflict of sorted()) {
          const list = sorted();
          const at = list.findIndex((x: Any) => x.key === conflict.key);
          if (at === -1) continue;
          run.step++;
          const choice = rng() < 0.5 ? "mine" : "theirs";
          const did = await applyAction(
            { t: "user", c: c.idx, kind: "resolve", pick: at, choice },
            mode,
          );
          if (did) run.log.push(`${String(run.step).padStart(3)} c${c.idx}: (final) ${did}`);
          any = true;
        }
        quiet = (await quiesce(mode)) && quiet;
      }
      if (!any) break;
    }
  }
  finalChecks(mode, quiet, run.puts - putsBefore);
  return [...run.violations];
}

async function makeClients() {
  for (let i = 0; i < 2; i++) {
    const c: Client = {
      idx: i,
      userId: `u${i + 1}`,
      store: new Map(),
      win: new EventTarget(),
      doc: Object.assign(new EventTarget(), { visibilityState: "visible" }),
      g: null,
      reqs: [],
      es: null,
      streamOpen: false,
      streamQueue: [],
      timers: [],
      now: 0,
      lastDelete: null,
    };
    c.g = await loadGraph();
    await inClient(c, () => {
      const { activeSession, context, conflicts, suppress, sessionState, sync } = c.g;
      sync.startSyncManager();
      // SessionManager's save effect. React runs it once the board has
      // redrawn: after whatever set the questions has returned, and
      // once for the board as it is by then, however often it was set.
      // A microtask comes after the handler, and before the next tap.
      let effectQueued = false;
      let drawn: Any[] | null = null;
      context.questions.listen(() => {
        if (effectQueued) return;
        effectQueued = true;
        queueMicrotask(() => {
          effectQueued = false;
          const list = context.questions.get() as Any[];
          // Its dependency unchanged: React doesn't run it.
          if (list === drawn) return;
          drawn = list;
          const sid = activeSession.activeSessionId.get();
          if (!sid) return;
          const edited = !suppress.isQuestionSaveSuppressed(list);
          conflicts.trackBoardQuestions(sid, list, edited);
          if (edited) sessionState.saveQuestionsDebounced(sid, list);
        });
      });
      // SessionManager's onQuestionsSaved listener.
      sync.onQuestionsSaved((saved: Any) => {
        if (!saved.mergedWith || saved.sessionId !== activeSession.activeSessionId.get()) return;
        conflicts.showMergedSave(saved, {
          saveScheduled: sessionState.hasScheduledQuestionSave(saved.sessionId),
        });
      });
    });
    clients.push(c);
  }
}

const failing = async (
  mode: Mode,
  length: number,
  seeds: number[],
  withRestores = false,
  withUndo = false,
) => {
  const out: string[] = [];
  for (const seed of seeds) {
    const vs = await runSeed(seed, mode, length, withRestores, withUndo);
    if (vs.length) out.push(`seed ${seed}: ${vs.join(" | ")}`);
  }
  return out;
};

// The server's keys in order, each once, and labels (or their start).
function expectServer(keys: number[], labels: Record<number, string>) {
  const now = server.list.map((x) => x.payloadJson);
  expect(now.map(keyOf), run.log.join("\n")).toEqual(keys);
  for (const [key, label] of Object.entries(labels)) {
    const found = labelOf(now.find((q: Any) => q.key === Number(key)));
    expect(found?.startsWith(label), `${key}: ${found}`).toBe(true);
  }
}

// The question with that key is on the server once, with that label (or
// its start).
function expectOnServer(key: number, label: string) {
  const found = server.list.map((x) => x.payloadJson).filter((q: Any) => q.key === key);
  expect(found, run.log.join("\n")).toHaveLength(1);
  expect(labelOf(found[0])?.startsWith(label), labelOf(found[0])!).toBe(true);
}

// A trace's actions, "<client>:<action><index>[=mine|theirs]": the user's
// actions as in Action, "respond"/"lose" an answer given or lost, "pauseN"
// N ms; the index picks among the candidates, as `pick` does.
function parse(trace: string): Action[] {
  return trace
    .replace(/\/\/.*/g, "")
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const [, cs, t, ns, choice] = /^(\d):([a-z]+)(\d*)(?:=(mine|theirs))?$/.exec(tok)!;
      const c = Number(cs);
      const pick = Number(ns);
      if (t === "respond" || t === "lose") return { t: "respond", c, pick, lose: t === "lose" };
      if (t === "arrive" || t === "fail") return { t, c, pick };
      if (t === "pause") return { t, c, ms: pick };
      if (["timer", "sse", "drop", "open"].includes(t)) return { t, c } as Action;
      return { t: "user", c, kind: t, pick, ...(choice ? { choice } : {}) } as Action;
    });
}

async function play(mode: Mode, trace: string, checked = true) {
  for (const a of parse(trace)) {
    run.step++;
    const did = await applyAction(a, mode);
    if (did) run.log.push(`${String(run.step).padStart(3)} c${a.c}: ${did}`);
    if (checked) await checkStep(mode);
  }
}

// Shrunk traces of failures found this way, one or more per cause, by
// name (its start is the mode): "@<seed>", the seed that decides what's
// left to decide, then the actions; then more to check once it has
// settled, if any.
const TRACES: Record<string, string | [string, () => void]> = {
  "owned: a question deleted after its save's answer was lost stays deleted":
    "@42 0:add 0:open 0:timer 0:arrive0 0:lose0 0:arrive0 0:lose0 0:delete2",
  "owned: a question deleted while a merged save is on its way stays deleted, nothing asked": `
    @107 1:edit1 1:timer 1:open 1:arrive1 1:add 1:respond0 1:arrive0 1:timer 1:edit1 1:lose0
    1:arrive0 1:respond0 1:arrive0 1:timer 1:delete1 1:timer 1:respond0 1:arrive0 1:respond0
    1:timer`,
  "owned: our own earlier save isn't read as another's change to a question we then delete": `
    @89 0:edit0 1:add 0:timer 0:arrive0 0:add 0:timer 1:timer 0:respond0 1:arrive0 0:arrive0
    1:respond0 0:delete0 1:arrive0 1:respond0 1:edit0 1:arrive0 1:timer 0:delete0 0:delete0
    0:timer`,
  "owned: the other side's change shown from an earlier answer isn't read as our edit": `
    @3 0:edit1 0:timer 0:arrive0 1:add 1:timer 1:arrive0 0:add 0:edit1 1:edit1 0:timer
    1:respond0 1:arrive0 1:respond0 1:timer 1:arrive0`,
  "owned: a list queued while an earlier one is on its way doesn't meet our own save as another's": `
    @79 0:edit0 0:timer 1:add 0:delete0 1:timer 0:arrive0 1:arrive0 1:respond0 1:edit1
    1:arrive0 0:timer 1:respond0 1:arrive0 1:timer`,
  "owned: an edit of our own added question isn't asked about against our earlier version": `
    @138 0:add 0:timer 1:drag3 1:timer 1:arrive0 0:delete0 0:add 0:arrive0 0:respond0
    0:arrive0 0:respond0 0:arrive0 0:edit1 0:timer 0:edit1 0:respond0 0:timer`,
  "owned: our last edit of a question we added stands": `
    @65 0:edit0 0:timer 0:arrive0 0:delete1 1:drag2 0:delete0 0:add 1:timer 0:timer 0:respond0
    0:edit0 1:arrive0 0:arrive0 1:respond0 1:edit0 1:timer 1:arrive0 1:respond0 0:timer
    1:arrive0`,
  "owned: our last edit stands after a lost answer": `
    @79 0:add 0:timer 1:add 1:timer 0:arrive0 1:arrive0 1:respond0 1:arrive0 1:edit1 0:edit2
    0:timer 1:respond0 1:arrive0 1:timer`,
  "owned: a late echo of a save of ours doesn't take the board back": `
    @451 0:edit1 0:open 0:timer 0:delete0 0:arrive0 0:timer 0:arrive0 0:respond0 0:respond0
    0:arrive0 0:respond0 0:sse 0:edit0`,
  "owned: nothing lost when lists overlap a merged save": `
    @987 1:edit1 0:edit1 0:timer 1:timer 0:arrive0 1:edit0 1:timer 0:edit1 1:arrive0
    1:respond0 1:arrive0 1:respond0 0:timer 1:arrive0`,
  "owned: a later list holding our own earlier version isn't asked about": `
    @10 1:add 0:delete0 1:timer 1:arrive0 0:timer 0:arrive0 0:respond0 0:edit0 0:arrive0
    0:timer 0:respond0 0:edit0 0:arrive0 0:respond0 0:timer 0:delete0`,
  "owned: an edit queued behind a merged save isn't asked about": `
    @114 0:edit1 0:timer 0:arrive0 1:edit0 1:timer 1:edit0 1:arrive0 1:respond0 1:arrive0
    1:respond0 1:arrive0 1:timer 1:edit0 1:respond0 1:timer 1:edit0`,
  "shared: what we're asked to keep as ours is our own edit (seed 229)": `
    @229 0:edit2 1:edit2 1:timer 1:arrive0 0:timer 0:arrive0 0:respond0 1:edit2 1:respond0
    0:arrive0 0:respond0 0:resolve0=theirs 1:timer 1:arrive0`,
  "shared: keeping our removal stands": `
    @694 0:edit2 0:timer 1:delete3 0:arrive0 1:timer 1:arrive0 1:respond0 1:arrive0 1:respond0
    1:delete2 1:arrive0 1:timer 1:respond0 1:resolve0=mine 1:add 1:timer`,
  "shared: keeping our removal stands while a save is on its way": `
    @80 1:edit2 1:timer 0:edit2 0:timer 0:arrive0 1:arrive0 1:delete2 1:respond0 1:arrive0
    1:respond0 1:resolve0=mine 1:timer`,
  "shared: the last edit stands when no conflict was asked": `
    @3 0:delete3 0:add 0:timer 0:arrive0 0:delete1 1:delete2 0:add 1:timer 1:arrive0 1:add
    1:timer 1:respond0 1:arrive0 0:add 0:edit2 1:respond0 0:timer 1:arrive0`,
  "shared: the last removal stands when no conflict was asked": `
    @12 1:add 1:open 1:timer 0:drag1 0:timer 1:arrive0 1:lose0 0:arrive0 1:arrive0 1:respond0
    1:arrive0 1:respond0 1:arrive0 1:add 1:timer 1:delete5 1:respond0 1:timer`,
  "shared: only the other player's versions are asked about as theirs": `
    @20 0:add 1:edit1 1:timer 0:timer 1:arrive0 0:arrive0 0:edit0 0:respond0 0:timer 1:edit0
    0:arrive0 0:edit0 0:respond0 0:arrive0 0:respond0 0:timer`,
  "shared: their edit of a question we added, its answer lost, stands": `
    @966 1:drag3 0:add 0:timer 0:arrive0 1:timer 1:arrive0 1:respond0 1:arrive0 1:respond0
    1:arrive0 1:respond0 1:edit4 0:drag1 1:timer 0:timer 0:lose0 1:arrive0`,
  "shared: their removal of a question we added, its answer lost, stands (the server's history tells)": `
    @711 1:add 1:timer 0:open 1:arrive0 0:arrive0 0:respond0 1:drag4 0:delete4 1:timer 0:timer
    1:lose0`,
  "shared: their removal of a question we added in a list since replaced stands": `
    @2998 1:edit1 1:timer 1:arrive0 0:add 0:timer 0:arrive0 1:add 1:timer 1:respond0
    0:respond0 1:arrive0 1:add 0:arrive0 0:respond0 0:arrive0 0:respond0 0:delete5 0:timer
    1:timer 1:lose0`,
  "shared: keep mine stands while lists overlap (seed 981)": `
    @981 1:edit2 0:edit3 0:timer 0:arrive0 1:timer 1:arrive0 1:edit3 1:respond0 1:arrive0
    1:timer 1:respond0 1:arrive0 1:respond0 1:resolve0=mine 1:add 1:timer`,
  "shared: a list made before the board showed theirs doesn't ask about their version as ours (seed 185)": `
    @185 0:edit2 0:timer 1:edit3 1:timer 0:arrive0 1:edit2 0:delete0 1:timer 1:fail0 1:arrive0
    1:respond0 0:add 1:arrive0 0:edit1 1:respond0 0:timer 1:resolve0=theirs 0:add 0:add
    0:delete1`,
  "shared: a decision shown on the board isn't applied again to later lists (seed 498)": `
    @498 1:add 1:delete3 0:add 0:delete4 0:edit3 0:delete2 0:timer 0:arrive0 0:edit2 1:timer
    1:arrive0 0:timer 1:respond0 1:arrive0 1:respond0 0:edit2 1:resolve0=theirs`,
  "shared: our own save isn't asked about as theirs after a decision (seed 2617)": `
    @2617 0:edit0 1:edit0 0:timer 1:timer 0:arrive0 1:arrive0 1:delete1 1:respond0 1:arrive0
    1:respond0 1:resolve0=mine 1:timer 1:arrive1 1:respond0 1:edit0 1:timer`,
  "shared: the board's answer to theirs is saved when its list's merge leaves it out (seed 8049)": `
    @8049 0:edit0 1:edit0 0:timer 0:arrive0 1:timer 1:arrive0 1:respond0 1:arrive0 0:drag2
    1:respond0 1:resolve0=mine 0:timer 1:timer 0:respond0 1:edit0 0:arrive0 1:arrive1
    1:respond0 1:arrive1 1:respond0 1:arrive1 1:respond0 1:timer`,
  "shared: both editing a question we added, its answer lost, is asked about (seed 6728; a guard: right before too)": `
    @6728 1:delete3 1:timer 1:arrive0 1:add 0:edit1 0:timer 0:arrive0 0:respond0 1:respond0
    1:timer 1:arrive0 0:arrive0 0:respond0 1:add 0:arrive0 0:respond0 1:delete1 0:edit3
    1:edit2 1:timer 1:lose0 1:arrive0 1:respond0 1:edit1 1:arrive0 1:timer 1:respond0
    1:arrive0 1:fail0 0:timer`,
  "shared: our edit of a question we added, removed there meanwhile, its answer lost, is asked about (seed 1148; a guard: right before too)": `
    @1148 1:delete0 1:add 1:timer 0:open 1:add 1:arrive0 1:add 0:arrive0 0:respond0 0:delete3
    1:add 1:edit3 0:timer 1:lose0 1:timer`,
  "shared: our edit of a question we added, removed there meanwhile, is asked about (seed 2015; a guard: right before too)": `
    @2015 1:add 0:delete1 0:timer 1:timer 1:add 1:arrive0 0:arrive0 1:lose0 0:respond0
    0:arrive0 1:timer 0:respond0 1:timer 0:arrive0 1:delete1 0:respond0 1:arrive0 1:timer
    1:lose0 0:delete3 1:arrive0 1:respond0 1:arrive0 1:edit3 1:timer 0:timer 1:respond0
    1:arrive0 1:respond0 1:arrive0 1:lose0`,
  // Restores, as the History's Restore makes them (withRestores only).
  "shared: a question restored with an unsent edit, after the server moved on, stays restored": [
    `@1 0:open 1:open 0:timer 1:timer 0:arrive0 0:respond0 1:arrive0 1:respond0
    // B deletes question 1, and it's saved.
    1:delete0 1:timer 1:arrive0 1:respond0
    // A sees the delete, edits question 2 and, before that's
    // saved, restores question 1.
    0:sse 0:edit0 0:restore0
    // B saves an edit of question 3 that A hasn't seen.
    1:edit1 1:timer 1:arrive0 1:respond0
    // A's save is on an old base: 409, merged, saved again.
    0:timer 0:arrive0 0:respond0`,
    () => {
      expect(run.log.join("\n")).toMatch(/PUT base=4 .*→ 409/);
      expectServer([1001, 2, 3, 4], { 1001: "init-1", 2: "c0.", 3: "c1." });
    },
  ],
  "shared: a restore merged with the other player's save that went first stays": [
    `@2 0:open 1:open 0:timer 1:timer 0:arrive0 0:respond0 1:arrive0 1:respond0 1:delete0
    1:timer 1:arrive0 1:respond0 0:sse
    // A restores question 1 while B edits question 2; both save at
    // once, and B's gets there first.
    0:restore0 1:edit0 0:timer 1:timer 1:arrive0 0:arrive0 1:respond0 0:respond0`,
    () => {
      expect(run.log.join("\n")).toMatch(/PUT base=4 .*→ 409/);
      expectServer([1001, 2, 3, 4], { 1001: "init-1", 2: "c1." });
    },
  ],
  "owned: a question restored after its delete's answer was lost is on the server once": [
    `@3 0:delete0 0:timer 0:arrive0 0:lose0
    // Sent again: the server knows it already.
    0:timer 0:arrive0 0:respond0 0:restore0 0:timer 0:arrive0 0:respond0`,
    () => expectServer([1001, 2, 3, 4], { 1001: "init-1" }),
  ],
  "shared: both restoring a question at once gives two, each once": [
    `@6 0:open 1:open 0:timer 1:timer 0:arrive0 0:respond0 1:arrive0 1:respond0 0:delete0
    0:timer 0:arrive0 0:respond0 1:sse
    // Neither has seen the other's restore.
    0:restore0 1:restore0 0:timer 1:timer 0:arrive0 1:arrive0 0:respond0 1:respond0`,
    () => {
      expect(run.log.join("\n")).toMatch(/PUT base=4 .*→ 409/);
      const keys = server.list.map((x) => x.payloadJson.key).sort((a, b) => a - b);
      expect(keys).toEqual([2, 3, 4, 1001, 2001]);
      expectOnServer(1001, "init-1");
      expectOnServer(2001, "init-1");
    },
  ],
  // Undo, as the delete toast's (withUndo only).
  "owned: Undo after the delete's answer was lost puts back a copy that stays": [
    "@7 0:delete0 0:timer 0:arrive0 0:lose0 0:undo 0:timer 0:arrive0 0:respond0",
    () => {
      expect(run.log.join("\n")).toMatch(/undo 1 as 1001/);
      expectServer([1001, 2, 3, 4], { 1001: "init-1" });
    },
  ],
  "owned: Undo within 500 ms of the delete puts the same key back, and the server never hears of the delete":
    [
      "@8 0:delete0 0:undo 0:timer 0:arrive0 0:respond0",
      () => {
        expect(run.log.join("\n")).toMatch(/undo 1$/m);
        expectServer([1, 2, 3, 4], { 1: "init-1" });
        for (const e of server.events)
          expect(e.payloadJson.questions.map((x: Any) => x.payloadJson.key)).toContain(1);
      },
    ],
  "owned: Undo while an earlier list is on its way and the delete's list waits behind it puts the same key back":
    [
      `@11
    // A edits question 3, and that list goes out.
    0:edit1 0:timer 0:pause2
    // A deletes question 1: its list is queued behind that one.
    0:delete0 0:timer 0:undo
    // Only then is the first one answered.
    0:arrive0 0:respond0`,
      () => {
        expect(run.log.join("\n")).toMatch(/undo 1$/m);
        expectServer([1, 2, 3, 4], { 1: "init-1", 3: "c0." });
        // The edit's list went first, and none since lacks question 1.
        const first = server.events[0].payloadJson.questions;
        expect(labelOf(first[2].payloadJson)).toMatch(/^c0\./);
        for (const e of server.events)
          expect(e.payloadJson.questions.map((x: Any) => x.payloadJson.key)).toContain(1);
      },
    ],
  "shared: Undo within 500 ms of the delete puts the same key back, and a teammate's edit it hadn't seen stays":
    [
      `@12 0:open 1:open
    // B edits question 1, saved; A hasn't heard yet.
    1:edit0 1:timer 1:arrive0 1:respond0
    // A deletes it, and takes that back at once.
    0:delete0 0:undo 0:arrive0 0:respond0`,
      () => {
        expect(run.log.join("\n")).toMatch(/undo 1$/m);
        expectOnServer(1, "c1.");
        for (const e of server.events)
          expect(e.payloadJson.questions.map((x: Any) => x.payloadJson.key)).toContain(1);
      },
    ],
  "shared: Undo after a teammate restored the question adds no second copy": [
    `@9 0:open 1:open 0:timer 1:timer 0:arrive0 0:respond0 1:arrive0 1:respond0
    // A deletes question 1, and it's saved.
    0:delete0 0:timer 0:arrive0 0:respond0
    // B sees it, restores it, and that's saved.
    1:sse 1:restore0 1:timer 1:arrive0 1:respond0
    // A sees its own save and B's copy, then presses Undo.
    0:sse 0:sse 0:undo`,
    () => {
      expect(run.log.join("\n")).toMatch(/undo \(already back: 1\)/);
      expectServer([2001, 2, 3, 4], { 2001: "init-1" });
    },
  ],
  "shared: Undo while the delete's save is being merged (409) puts back a copy that stays": [
    `@10 0:delete0 0:timer
    // B saves an edit first.
    1:edit1 1:timer 1:arrive0 1:respond0
    // A's delete meets it: 409, and A presses Undo meanwhile.
    0:arrive0 0:undo 0:respond0`,
    () => {
      expect(run.log.join("\n")).toMatch(/PUT base=3 .*→ 409/);
      expect(run.log.join("\n")).toMatch(/undo 1 as 1001/);
      expectServer([1001, 2, 3, 4], { 1001: "init-1", 2: "c1." });
    },
  ],
  // Restores that went wrong while Restore put the deleted key back, kept
  // as regression tests now that it restores under a new key.
  "owned: a restore made while our own save deleting it hasn't been answered stays": [
    "@4 0:delete0 0:timer 0:arrive0 0:lose0 0:restore0 0:timer 0:arrive0 0:respond0",
    () => expectServer([1001, 2, 3, 4], { 1001: "init-1" }),
  ],
  "shared: a restore doesn't turn a held 'they deleted it' into a false 'both changed'": [
    `@5
    // A deletes question 1 while B edits it; A's save goes first.
    0:delete0 1:edit0 0:timer 0:arrive0 0:respond0
    // B's save meets it: B is asked, and saves the rest.
    1:timer 1:arrive0 1:respond0 1:arrive0 1:respond0 1:arrive0 1:respond0
    // A restores it, as a new question: B's decision is still
    // about the deleted one.
    0:restore0 0:timer 0:arrive0 0:respond0`,
    // B's decision keeps one version of it: B's edit (A's unchanged
    // copy goes), or the delete with A's copy.
    () =>
      expect(
        server.list.map((x) => keyOf(x.payloadJson)).filter((key) => key === 1 || key === 1001),
        run.log.join("\n"),
      ).toHaveLength(1),
  ],
  "owned: the other player's list from before a delete leaves the restored question (seed 48)": [
    `@48 1:delete1 0:delete0 0:timer 1:timer 1:add 0:arrive0 1:timer 1:arrive0 1:respond0
    1:arrive0 0:restore0 1:respond0 1:arrive0 0:timer`,
    () => expectOnServer(1001, "init-1"),
  ],
  "shared: two restores of one question don't replace an edit made since (seed 193)": [
    `@193 0:add 0:add 0:timer 0:delete4 0:arrive0 0:respond0 0:timer 0:arrive0 0:restore0
    1:restore0 0:delete5 0:edit4`,
    () => {
      // c0's copy, edited since, and c1's copy as it was deleted.
      expectOnServer(1003, "c0.");
      expectOnServer(2001, "c0.1");
    },
  ],
  // Seed 1048 of a run with request timeouts (PR #114) came down to
  // this: both players delete a question and undo it under its key,
  // and the first had edited it.
  "shared: two Undos under the key keep the edit made before the first delete": [
    "@1048 0:edit0 0:delete0 0:undo 1:delete0 1:undo",
    () => expectOnServer(1, "c0."),
  ],
};

describe("two players editing questions, at random", () => {
  beforeAll(async () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await makeClients();
  }, 60_000);
  afterAll(() => {
    vi.restoreAllMocks();
  });

  for (const [name, trace] of Object.entries(TRACES)) {
    const [seeded, check] = typeof trace === "string" ? [trace] : trace;
    const [, seed, actions] = /^\s*@(\d+)\s([\s\S]*)$/.exec(seeded)!;
    test(name, async () => {
      const mode = name.split(":")[0] as Mode;
      await setup();
      await play(mode, actions);
      const vs = await settleAndCheck(mode, mulberry32(Number(seed) ^ 0x9e3779b9));
      expect(vs, run.log.join("\n")).toEqual([]);
      check?.();
    });
  }

  // A deletes question 1 while B answers it, and B's save lands first:
  // A's save is asked about it ("we deleted it"). A then taps Undo.
  async function deleteMeetsEditThenUndo(shown: boolean) {
    await setup();
    await play(
      "shared",
      "0:delete0 0:timer 1:edit0 1:timer 1:arrive0 1:respond0 0:arrive0 0:respond0",
      false,
    );
    if (shown) await quiesce("shared");
    await play("shared", "0:undo", false);
    return run.log.at(-1)!.replace(/^.*c0: /, "");
  }

  test("shared: Undo of a delete held for a decision keeps their edit, with nothing left to decide", async () => {
    expect(await deleteMeetsEditThenUndo(true)).toBe("undo (already back: 1)");
    expect(conflictsStored(clients[0]), run.log.join("\n")).toEqual([]);
    const vs = await settleAndCheck("shared", mulberry32(1));
    expect(vs, run.log.join("\n")).toEqual([]);
    expectServer([1, 2, 3, 4], { 1: "c1." });
  });

  // Undo before the merge's answer says what happened: a copy goes back,
  // and the player is asked once. Either answer leaves one version of it.
  for (const [choice, keys, label] of [
    ["theirs", [1, 2, 3, 4], "c1."],
    ["mine", [1001, 2, 3, 4], "init-1"],
  ] as const) {
    test(`shared: Undo before a delete's decision arrives, then Keep ${choice}: one version of it`, async () => {
      expect(await deleteMeetsEditThenUndo(false)).toBe("undo 1 as 1001");
      await quiesce("shared");
      expect(conflictsStored(clients[0])).toMatchObject([{ key: 1, kind: "we-deleted" }]);
      await play("shared", `0:resolve0=${choice}`, false);
      const vs = await settleAndCheck("shared", mulberry32(2));
      expect(vs, run.log.join("\n")).toEqual([]);
      expectServer([...keys], { [keys[0]]: label });
    });
  }

  // Random runs: SIM_SEEDS seeds of 60 steps and a third as many of 120
  // per test, and seeds that alone reach some paths (see each). Run
  // SIM_SEEDS=300 (the default before) or more to hunt for new failures.
  const n = Number(process.env.SIM_SEEDS ?? 60);
  const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);
  const random = async (mode: Mode, restores: boolean, undo: boolean, rare: number[]) => {
    expect(await failing(mode, 60, range(1, n), restores, undo)).toEqual([]);
    const long = [...range(1001, Math.ceil(n / 3)), ...rare];
    expect(await failing(mode, 120, long, restores, undo)).toEqual([]);
  };
  const timeout = Math.max(60_000, n * 300);
  for (const [also, stand, restores, undo, owned, shared] of [
    // 1067, 1073, 1090: a merge's conflict held, of each kind, and one
    // the player's edit since settles.
    ["", "decisions", false, false, [], [1067, 1073, 1090]],
    // 1064: a History line whose changes together change nothing.
    [", restoring deleted ones", "restores", true, false, [1064], []],
    // 1085: an Undo whose delete's list has a key the board has neither as
    // itself nor as a copy.
    [", undoing and restoring deletes", "undos", true, true, [1085], []],
  ] as const) {
    test(
      `each editing their own questions${also}: nothing lost, back or asked`,
      () => random("owned", restores, undo, [...owned]),
      timeout,
    );
    test(
      `both editing everything${also}: only real conflicts asked, ${stand} stand`,
      () => random("shared", restores, undo, [...shared]),
      timeout,
    );
  }
});
