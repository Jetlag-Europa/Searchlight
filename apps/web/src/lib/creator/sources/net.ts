// Asks the public map services, and keeps their answers for a day: undoing, picking the
// same city again or opening a second question about it needs no new download.

import { anySignal } from "@/lib/newerBrowsers";

/** A service that didn't answer. */
export class SourceError extends Error {
  /** It had too many requests from here. */
  readonly isBusy: boolean;
  /** It took too long. */
  readonly isTimeout: boolean;
  /** How many seconds it said to wait. */
  readonly retryAfter?: number;

  constructor(message: string, { isBusy = false, isTimeout = false, retryAfter = 0 } = {}) {
    super(message);
    this.isBusy = isBusy;
    this.isTimeout = isTimeout;
    if (retryAfter > 0) this.retryAfter = retryAfter;
  }
}

const CACHE_PREFIX = "searchlight-map-data-";

async function openCache(): Promise<Cache | null> {
  try {
    if (typeof caches === "undefined") return null;
    const today = CACHE_PREFIX + new Date().toISOString().slice(0, 10);
    for (const name of await caches.keys()) {
      if (name.startsWith(CACHE_PREFIX) && name !== today) await caches.delete(name);
    }
    return await caches.open(today);
  } catch {
    return null; // Private windows may refuse it.
  }
}
let cache: Promise<Cache | null> | undefined;

/** Makes the next questions get new answers. */
export async function forgetAnswers(): Promise<void> {
  const kept = await cache;
  if (kept) await Promise.all((await kept.keys()).map((key) => kept.delete(key)));
}

/** The key for an answer; nothing is ever fetched from this address. */
async function keyOf(url: string, body: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${url}\n${body}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return `https://map-data.invalid/${Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

interface AskOptions<T> {
  /** Sent as a form when given, else it's a plain GET. */
  form?: Record<string, string>;
  accept?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Waits here for its turn, unless the answer is known. */
  turn?: <R>(work: () => Promise<R>) => Promise<R>;
  /** Reads the answer; throws when it is no good, so that it isn't kept. */
  read: (text: string) => T;
}

export async function ask<T>(
  url: string,
  { turn = (work) => work(), read, ...request }: AskOptions<T>,
): Promise<T> {
  const body = request.form && new URLSearchParams(request.form).toString();
  const kept = await (cache ??= openCache());
  const key = kept && (await keyOf(url, body ?? ""));
  const known = key && (await kept.match(key));
  request.signal?.throwIfAborted();
  if (known) return read(await known.text());
  const text = await turn(() => load(url, { ...request, body }));
  const answer = read(text);
  if (key) void kept.put(key, new Response(text)).catch(() => {});
  return answer;
}

async function load(
  url: string,
  {
    body,
    accept = "application/json",
    signal,
    timeoutMs = 60_000,
  }: Pick<AskOptions<unknown>, "accept" | "signal" | "timeoutMs"> & { body?: string },
): Promise<string> {
  signal?.throwIfAborted();
  const host = new URL(url).hostname;
  const timeout = AbortSignal.timeout(timeoutMs);
  try {
    const res = await fetch(url, {
      method: body === undefined ? "GET" : "POST",
      credentials: "omit",
      headers: {
        Accept: accept,
        ...(body !== undefined && {
          "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
        }),
      },
      body,
      signal: signal ? anySignal([signal, timeout]) : timeout,
    });
    const text = await res.text();
    if (!res.ok) {
      throw new SourceError(`${host}: HTTP ${res.status} ${text.slice(0, 200)}`, {
        isBusy: res.status === 429,
        retryAfter: Number(res.headers.get("Retry-After")) || undefined,
      });
    }
    return text;
  } catch (err) {
    signal?.throwIfAborted();
    if (err instanceof SourceError) throw err;
    const isTimeout = timeout.aborted;
    throw new SourceError(`${host}: ${isTimeout ? "no answer" : String(err)}`, { isTimeout });
  }
}

export const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

const HEDGE_MS = 4000;

/** The first good answer: the second source is asked when the first one fails or is slow. */
export async function firstAnswer<T>(
  first: (signal: AbortSignal) => Promise<T>,
  second: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  const done = new AbortController();
  const both = anySignal([signal, done.signal]);
  const main = first(both);
  const failed = main.then(
    () => new Promise<void>(() => {}),
    () => {},
  );
  const backup = Promise.race([sleep(HEDGE_MS, both), failed]).then(() => second(both));
  try {
    return await Promise.any([main, backup]);
  } catch (err) {
    signal.throwIfAborted();
    const errors = (err as AggregateError).errors as Error[];
    const waits = errors.flatMap((e) => (e instanceof SourceError && e.retryAfter) || []);
    throw new SourceError(errors.map((e) => e.message).join("\n"), {
      retryAfter: waits.length ? Math.min(...waits) : undefined,
    });
  } finally {
    done.abort();
  }
}
