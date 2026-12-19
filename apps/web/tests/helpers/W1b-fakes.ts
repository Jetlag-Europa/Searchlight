// Browser stand-ins for the outgoing queue, sync and event stream tests (Vitest runs in Node).
import { vi } from "vitest";

import type { StrokeFeature } from "@/annotations/types";
import type { CachedSessionState, EventType } from "@/lib/eventQueue";
import type { Questions } from "@/maps/schema";

/**
 * localStorage over `store`. `quota()` (UTF-16 chars, keys included, as browsers count) makes
 * setItem throw when full. `plain` leaves out length/key, as some stand-ins do.
 */
export function memoryStorage(
  store = new Map<string, string>(),
  { quota = () => Infinity, plain = false } = {},
) {
  const storage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const was = store.get(k);
      const next = usedChars(store) - (was === undefined ? 0 : k.length + was.length);
      if (next + k.length + v.length > quota()) {
        throw new DOMException("quota", "QuotaExceededError");
      }
      store.set(k, String(v));
    },
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  if (plain) return storage;
  return Object.defineProperties(storage, {
    length: { get: () => store.size },
    key: { value: (i: number) => [...store.keys()][i] ?? null },
  });
}

export const usedChars = (store: Map<string, string>) =>
  [...store].reduce((n, [k, v]) => n + k.length + v.length, 0);

/** An EventSource the test drives: open(), fail(), send(event), push(raw data). */
export class FakeEventSource {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  static get last() {
    return FakeEventSource.all.at(-1);
  }
  static tab = "?";
  tab = FakeEventSource.tab;
  onopen: any = null;
  onmessage: any = null;
  onerror: any = null;
  readyState = 1;
  paused = false;
  held: string[] = [];
  withCredentials: boolean;
  close = vi.fn(() => {
    this.readyState = 2;
  });
  constructor(
    public url: string,
    opts?: { withCredentials?: boolean },
  ) {
    this.withCredentials = opts?.withCredentials ?? false;
    FakeEventSource.all.push(this);
  }
  open() {
    this.onopen?.(new Event("open"));
  }
  /** An error; `closed` as when the browser gives the stream up for good. */
  fail(closed = false) {
    if (closed) this.readyState = 2;
    this.onerror?.(new Event("error"));
  }
  send(event: unknown) {
    this.push(JSON.stringify(event));
  }
  push(data: string) {
    if (this.readyState === 2) return;
    if (this.paused) this.held.push(data);
    else this.onmessage?.({ data });
  }
}

/** Runs pending promise callbacks. */
export async function tick(n = 50) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

/** A request that never answers, failing only once aborted, as fetch does. */
export const hangs = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
  );

export const status = (code: number) => new Response(null, { status: code });

/**
 * window and document (visible) as EventTargets, and navigator online; returns them to drive.
 * With `navigatorExtra` null, Node's own navigator stays: it has no onLine, so failures read as offline.
 */
export function stubPage(navigatorExtra: object | null = {}) {
  const page = Object.assign(new EventTarget(), {
    visibilityState: "visible" as DocumentVisibilityState,
  });
  const network = { onLine: true, ...navigatorExtra };
  vi.stubGlobal(
    "window",
    Object.assign(new EventTarget(), { location: { href: "http://localhost/" } }),
  );
  vi.stubGlobal("document", page);
  if (navigatorExtra) vi.stubGlobal("navigator", network);
  return { page, network };
}

export function quietConsole() {
  for (const m of ["info", "warn", "error", "log", "debug"] as const)
    vi.spyOn(console, m).mockImplementation(() => {});
}

export const stroke = (clientUuid: string) =>
  ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: [[8.54, 47.37]] },
    properties: { tool: "pen", color: "#000000", widthMeters: 3, createdAt: 0, clientUuid },
  }) as StrokeFeature;

/** A question as the board keeps it; `data` holds only what a test looks at. */
export const q = (key: number, data: object = {}) =>
  ({ id: "radius", key, data }) as unknown as Questions[number];

/** A question list as the API sends and takes it. */
export const wire = (list: unknown[], prefix = "q") =>
  list.map((payloadJson, ordinal) => ({
    clientUuid: `${prefix}-${ordinal}`,
    ordinal,
    payloadJson,
  }));

/** A kept copy of a session, for setCachedSession. */
export const snapshot = (
  sessionId: string,
  overrides: Partial<CachedSessionState> = {},
): CachedSessionState => ({
  sessionId,
  strokes: [],
  questions: [],
  lastSyncedAt: 0,
  lastSequence: 0,
  ...overrides,
});

/** An edit to queue with enqueueEvent. */
export const edit = (
  sessionId: string,
  type: EventType,
  payloadJson: unknown = {},
  clientUuid = `${type}-${crypto.randomUUID()}`,
) => ({ sessionId, type, payloadJson, clientUuid, clientCreatedAt: 1 });

/** An event as the stream and the replay send it. */
export const serverEvent = (
  sessionId: string,
  type: string,
  payloadJson: unknown,
  overrides: object = {},
) => ({
  id: `ev-${Math.random()}`,
  sequence: 1,
  sessionId,
  userId: "other-user",
  type,
  payloadJson,
  clientUuid: `ev-uuid-${Math.random()}`,
  clientCreatedAt: "2025-01-01T00:00:00.000Z",
  serverReceivedAt: new Date().toISOString(),
  ...overrides,
});
