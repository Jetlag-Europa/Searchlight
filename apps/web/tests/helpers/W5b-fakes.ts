import { readdirSync } from "node:fs";
import { resolve } from "node:path";

/** A Storage over `map`. Past `capacity()` UTF-16 chars, keys included as browsers count them,
 * setItem throws QuotaExceededError. */
export function memoryStorage(map = new Map<string, string>(), capacity = () => Infinity) {
  const used = () => [...map].reduce((n, [k, v]) => n + k.length + v.length, 0);
  return {
    used,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      const before = map.get(k);
      const next = used() - (before ? k.length + before.length : 0) + k.length + v.length;
      if (next > capacity()) throw new DOMException("quota", "QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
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

/** A request on a connection that hangs: it fails only once aborted. */
export const hangUntilAborted = (init?: RequestInit) =>
  new Promise<Response>((_, reject) =>
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("Aborted", "AbortError")),
    ),
  );

/** Every file under `dir` (absolute paths). */
export const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = resolve(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
