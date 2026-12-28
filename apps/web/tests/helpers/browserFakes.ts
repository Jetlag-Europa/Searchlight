// Shared browser API fakes for web tests (Vitest runs in Node).
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { vi } from "vitest";

export const usedChars = (store: Map<string, string>) =>
  [...store].reduce((n, [k, v]) => n + k.length + v.length, 0);

export interface MemoryStorageOptions {
  /** Maximum UTF-16 characters (keys + values, as browsers count) before setItem throws QuotaExceededError. */
  quota?: () => number;
  /** Omit `length` and `key`, as minimal stand-ins do. */
  plain?: boolean;
  /** Wrap Storage methods in `vi.fn()` so tests can assert calls. */
  spy?: boolean;
}

/** In-memory Web Storage backed by `data`. */
export function memoryStorage(
  data = new Map<string, string>(),
  { quota = () => Infinity, plain = false, spy = false }: MemoryStorageOptions = {},
) {
  const used = () => usedChars(data);
  const getItemImpl = (k: string) => data.get(k) ?? null;
  const setItemImpl = (k: string, v: string) => {
    const val = String(v);
    const prev = data.get(k);
    const next = used() - (prev === undefined ? 0 : k.length + prev.length);
    if (next + k.length + val.length > quota()) {
      throw new DOMException("quota", "QuotaExceededError");
    }
    data.set(k, val);
  };
  const removeItemImpl = (k: string) => void data.delete(k);
  const clearImpl = () => data.clear();

  const storage = {
    data,
    used,
    getItem: spy ? vi.fn(getItemImpl) : getItemImpl,
    setItem: spy ? vi.fn(setItemImpl) : setItemImpl,
    removeItem: spy ? vi.fn(removeItemImpl) : removeItemImpl,
    clear: spy ? vi.fn(clearImpl) : clearImpl,
  };
  if (plain) return storage;
  return Object.defineProperties(storage, {
    length: { get: () => data.size },
    key: { value: (i: number) => [...data.keys()][i] ?? null },
  }) as typeof storage & { readonly length: number; key: (i: number) => string | null };
}

/** Stubs fresh spied `localStorage` and `sessionStorage` globals; returns localStorage's backing Map. */
export function stubStorage() {
  const local = memoryStorage(new Map(), { spy: true });
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", memoryStorage(new Map(), { spy: true }));
  return local.data;
}

/** An EventSource driven by the test: open(), fail(), send(event), push(raw). */
export class FakeEventSource {
  static CLOSED = 2;
  static all: FakeEventSource[] = [];
  static get last() {
    return FakeEventSource.all.at(-1) ?? null;
  }
  static reset() {
    FakeEventSource.all = [];
  }
  static tab = "?";
  tab = FakeEventSource.tab;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onopen: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  onmessage: any = null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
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
  /** Fires an error; pass `closed = true` when the browser gives the stream up for good. */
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

/** Runs pending promise microtasks. */
export async function tick(n = 50) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

export function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** A promise that never resolves, rejecting only once `signal` aborts. */
export const hang = (signal?: AbortSignal | null) =>
  new Promise<never>((_, reject) => {
    const abort = () => reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort);
  });

/** A fetch implementation that hangs until aborted. */
export const hangs = (_url: string, init?: RequestInit) => hang(init?.signal);

export const hangUntilAborted = (init?: RequestInit) => hang(init?.signal);

export const status = (code: number) => new Response(null, { status: code });
export const json = (body: unknown, code = 200) => Response.json(body, { status: code });

/**
 * Stubs `window`, visible `document`, and online `navigator` as EventTargets.
 * Pass `navigatorExtra = null` to leave Node's own `navigator` (no `onLine` -> reads as offline).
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
  for (const m of ["info", "warn", "error", "log", "debug"] as const) {
    vi.spyOn(console, m).mockImplementation(() => {});
  }
}

/** Every file under `dir` (absolute paths). */
export const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
