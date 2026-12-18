import { STORED_USER_KEY } from "@/lib/activeSession";
import { HANDOVER_MS, resultsPending } from "@/lib/calculating";
import { readStorage, removeStorage, writeStorage } from "@/lib/safeStorage";

// The map's results for a session's questions, kept on the device so the next
// load (a reload, reopening the app, switching back to the session) reads them
// rather than working them out again. A result is kept under every input it
// was worked out from: the build (its geometry code), the game revision, the
// boundary and the question's own data. Each of these names an exact input,
// so a kept result is good for as long as it's kept. Anything that has no
// such name (a local board's game, a development server's ever-changing
// code) isn't kept.
//
// Best-effort throughout: privacy modes may refuse IndexedDB, quota may run
// out, a read may be slow. Then results are worked out as if none were kept.
// Like the kept game revisions, they belong to the account stored here, and
// go when it logs out.

const DB_NAME = "searchlight-map-results";
const DB_VERSION = 1;
// What was worked out, by key: { key, full, owner, value }.
const VALUES = "values";
// When each was last used, and roughly how large it is: { key, owner, used,
// size }. Small, so a result read again isn't written again in full.
const META = "meta";

/** Roughly how many bytes of results are kept, the least recently used going first. */
export const MAX_STORED_BYTES = 30 * 1024 * 1024;
/** And how many: thousands of small ones cost more to manage than they save. */
export const MAX_STORED_RESULTS = 2000;
/**
 * How long a load waits for the store to open before working results out
 * instead. It opens while the game loads, so this is seldom waited for.
 */
export const OPEN_TIMEOUT_MS = 200;
/**
 * And for kept results it knows are there. Longer: reading them takes the
 * main thread, while the page is also busy drawing, and working them out
 * again takes longer still.
 */
export const READ_TIMEOUT_MS = 1000;
// Written once the map (and its zones) have been quiet this long, so the
// copying doesn't hold up the zones that follow the map.
const WRITE_QUIET_MS = HANDOVER_MS;
// Which account this device has kept results for. Set once some are, so a
// load before then (a first one) doesn't wait for the store to open.
const KEPT_FOR_KEY = "taibled-kept-map-results";

/** The build that works the results out; another build's don't apply. */
function buildId(): string | undefined {
  // A development server's code changes under the same build.
  if (import.meta.env.MODE === "development") return undefined;
  return typeof __BUILD_ID__ === "string" && __BUILD_ID__ ? __BUILD_ID__ : undefined;
}

/** The account results are kept for, if one is stored. */
function currentOwner(): string | null {
  return readStorage("localStorage", STORED_USER_KEY) || null;
}

/** Who results worked out from now are for: see {@link storeResult}. */
export interface ResultOwner {
  owner: string | null;
  generation: number;
}

/** Taken as work starts, so its result isn't kept for whoever is logged in when it ends. */
export function resultOwner(): ResultOwner {
  return { owner: currentOwner(), generation };
}

// 53-bit string hash (cyrb53).
function hash(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

// What a result is stored under. Only shortens keys: the full key is kept
// with each result and compared on reading, so a collision only misses.
const storedKey = (full: string) => `${hash(full)}:${full.length}`;

/**
 * Names `text` by its content, where keeping all of it in a key would cost
 * too much (a boundary, a chain of regions): two independent hashes, about
 * 106 bits, which no two inputs of one device will ever share.
 */
export const contentId = (text: string) => `${hash(text, 1)}.${hash(text, 2)}:${text.length}`;

// A boundary other than the game's own play area goes into the key by its
// content. Boundaries are replaced, never changed, so once per object.
const boundaryHashes = new WeakMap<object, string>();
function boundaryId(boundary: unknown): string {
  if (!boundary || typeof boundary !== "object") return JSON.stringify(boundary ?? null);
  let id = boundaryHashes.get(boundary);
  if (id === undefined) {
    id = contentId(JSON.stringify(boundary));
    boundaryHashes.set(boundary, id);
  }
  return id;
}

/**
 * What a session's results are kept under, besides each one's own data:
 * the build, the game revision `compiled` was compiled from (see revisionOf
 * in game-definition/store.ts) and the boundaries the questions are
 * evaluated against (`base`, and `poly`, which some evaluators read). Read
 * when the results are about to be worked out, with the same inputs as they
 * are. Undefined when results aren't kept.
 */
export function resultScope(
  revision: string | undefined,
  compiled: { playArea?: unknown } | null | undefined,
  base: unknown,
  poly: unknown,
): string | undefined {
  const build = buildId();
  if (!build || !revision || !compiled) return undefined;
  const own = compiled.playArea;
  const boundary =
    base === own && (poly === own || poly === null || poly === undefined)
      ? poly === own
        ? "game"
        : "game-base"
      : JSON.stringify([boundaryId(base), boundaryId(poly)]);
  return JSON.stringify([build, revision, boundary]);
}

// What each result in use is kept under, so results worked out from it can
// name it in their own keys; and the revision each compiled game is of.
const names = new WeakMap<object, string>();

/**
 * Records that `value` (a result, or a compiled game) is kept under `key`
 * (its revision, for a compiled game). Results and games are replaced,
 * never changed, so the name holds for the object's lifetime.
 */
export function nameResult(value: unknown, key: string): void {
  if (value && typeof value === "object") names.set(value, key);
}

/** What {@link nameResult} recorded for `value`, if anything. */
export function resultName(value: unknown): string | undefined {
  return value && typeof value === "object" ? names.get(value) : undefined;
}

/**
 * What the regions up to each one intersect to is kept under, given each
 * region's key (see intersectRegions): one for each region after the first,
 * while every region up to it has a key.
 */
export function chainKeys(regionKeys: readonly (string | undefined)[]): (string | undefined)[] {
  const keys: (string | undefined)[] = [];
  // Each link's ID names the regions up to it, from its own region's and
  // the last link's: a key per link, without hashing every region again.
  let link: string | undefined = "";
  for (const key of regionKeys) {
    link =
      link !== undefined && key !== undefined ? contentId(`${link}\n${contentId(key)}`) : undefined;
    keys.push(link && keys.length ? `chain\n${link}` : undefined);
  }
  return keys;
}

/** What the mask outside an area (see maskOutside) is kept under, given the area's key. */
export const maskKey = (areaKey: string) => `mask\n${areaKey}`;

/**
 * What the zones each region leaves (see survivingZoneIndexes) are kept
 * under: the game's revision, and each region's key with the zone size it
 * was asked at. Undefined unless each region has a key.
 */
export function survivorsKey(
  revision: string,
  regions: readonly { key: string | undefined; zoneScale: number }[],
): string | undefined {
  const parts = [revision];
  for (const { key, zoneScale } of regions) {
    if (key === undefined) return undefined;
    parts.push(`${zoneScale}\n${key}`);
  }
  return `zones\n${contentId(JSON.stringify(parts))}`;
}

/**
 * A result kept under `full`, or else `work` worked out and then kept.
 * Without a key, only worked out.
 */
export async function keptOr<T>(full: string | undefined, work: () => Promise<T>): Promise<T> {
  if (full === undefined) return work();
  const owner = resultOwner();
  const stored = (await readResults([full])).get(full);
  if (stored !== undefined) return stored as T;
  const value = await work();
  if (value !== undefined && value !== null) storeResult(full, value, owner);
  return value;
}

// The open database, with the keys it holds as this page last saw them: a
// key it doesn't hold is a miss without a transaction, so working a result
// out (a new or moved question) waits for nothing. Results another tab kept
// meanwhile are missed; ones it dropped are looked for and not found.
interface OpenStore {
  db: IDBDatabase;
  keys: Set<string>;
}
let storePromise: Promise<OpenStore | null> | undefined;

function openDatabase(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") {
        resolve(null);
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(VALUES)) db.createObjectStore(VALUES, { keyPath: "key" });
        if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "key" });
      };
      request.onsuccess = () => {
        const db = request.result;
        // Another tab upgrading (a newer build) must not wait on this one.
        db.onversionchange = () => {
          db.close();
          storePromise = undefined;
        };
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function openStore(): Promise<OpenStore | null> {
  if (!buildId()) return Promise.resolve(null);
  storePromise ??= openDatabase().then(
    (db) =>
      new Promise<OpenStore | null>((resolve) => {
        if (!db) return resolve(null);
        try {
          const request = db.transaction(META, "readonly").objectStore(META).getAllKeys();
          request.onsuccess = () => resolve({ db, keys: new Set(request.result as string[]) });
          request.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      }),
  );
  return storePromise;
}

/** `promise`'s value, or null if it takes longer than `ms`. */
async function within<T>(promise: Promise<T | null>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([promise.catch(() => null), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** Opens the store ahead of the first read, so the read doesn't wait for it. */
export function prepareResultStore(): void {
  void openStore();
}

// Bumped by a clear (logging out): what was queued, or was being read or
// written, before it is dropped.
let generation = 0;

// Results read ahead (see readResults' `ahead`), for the account they were
// read for, until a read asks for them.
let readAhead: { owner: string; values: Map<string, unknown> } | undefined;

/**
 * The kept results for `keys` (full keys, scope included), read in one
 * transaction. A key that isn't kept, or isn't the current account's, is
 * missing from the result; so is every key if the store is slow (see
 * OPEN_TIMEOUT_MS and READ_TIMEOUT_MS), or on any error. Never throws.
 *
 * `ahead` are keys of results about to be asked for, worked out from these:
 * read in the same transaction, a load reads everything it can at once,
 * rather than one step after another.
 */
export async function readResults(
  keys: readonly string[],
  ahead: readonly string[] = [],
): Promise<Map<string, unknown>> {
  const found = new Map<string, unknown>();
  const owner = currentOwner();
  if (!keys.length || !owner || !buildId()) return found;
  // Those read ahead already aren't read again.
  const unread: string[] = [];
  for (const key of keys) {
    if (readAhead?.owner === owner && readAhead.values.has(key)) {
      found.set(key, readAhead.values.get(key));
      readAhead.values.delete(key);
    } else unread.push(key);
  }
  if (!unread.length) return found;
  // A new load reads ahead afresh.
  if (ahead.length) readAhead = undefined;
  // Nothing kept for this account yet: not worth waiting for the store.
  if (readStorage("localStorage", KEPT_FOR_KEY) !== owner) return found;
  const started = generation;
  const store = await within(openStore(), OPEN_TIMEOUT_MS);
  // Nothing asked for is kept (a first load, a new answer): no transaction.
  if (!store || !unread.some((full) => store.keys.has(storedKey(full)))) return found;
  const wanted = [...new Set([...unread, ...ahead])].filter((full) =>
    store.keys.has(storedKey(full)),
  );
  const read = new Promise<Map<string, unknown> | null>((resolve) => {
    const values = new Map<string, unknown>();
    try {
      const tx = store.db.transaction(VALUES, "readonly");
      const objects = tx.objectStore(VALUES);
      for (const full of wanted) {
        const request = objects.get(storedKey(full));
        request.onsuccess = () => {
          const record = request.result as
            | { full?: unknown; owner?: unknown; value?: unknown }
            | undefined;
          if (record && record.full === full && record.owner === owner) {
            values.set(full, record.value);
          }
        };
      }
      tx.oncomplete = () => resolve(values);
      tx.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  const values = await within(read, READ_TIMEOUT_MS);
  // Read before a clear, or for an account that has since changed.
  if (!values || started !== generation || currentOwner() !== owner) return found;
  const later = new Map<string, unknown>();
  for (const [full, value] of values) {
    (unread.includes(full) ? found : later).set(full, value);
    touched.set(full, owner);
  }
  if (ahead.length) readAhead = { owner, values: later };
  if (values.size) scheduleFlush();
  return found;
}

// Waiting to be written: new results, and kept ones read again (their use
// time only), each with the account it was worked out for.
const pending = new Map<string, { owner: string; value: unknown }>();
const touched = new Map<string, string>();
let flushScheduled = false;

/**
 * Keep `value` as the result for `full` (a full key, scope included), once
 * the map has drawn. `value` must not change afterwards: it is copied only
 * when written. `from` is whom the work was for, as it started: if another
 * account is stored now, or the results were cleared since, it isn't kept.
 */
export function storeResult(full: string, value: unknown, from = resultOwner()): void {
  const { owner } = from;
  if (!owner || owner !== currentOwner() || from.generation !== generation || !buildId()) return;
  pending.set(full, { owner, value });
  scheduleFlush();
}

const whenIdle = (callback: () => void) =>
  typeof requestIdleCallback === "function"
    ? requestIdleCallback(callback, { timeout: 1000 })
    : setTimeout(callback, 0);

function scheduleFlush(): void {
  if (flushScheduled) return;
  flushScheduled = true;
  // Copying results into IndexedDB takes main-thread time: not while the
  // map (or its zones) is still being worked out and drawn.
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const wait = (busy: boolean) => {
    clearTimeout(quiet);
    if (!busy) quiet = setTimeout(go, WRITE_QUIET_MS);
  };
  const unsubscribe = resultsPending.listen(wait);
  wait(resultsPending.get());
  function go() {
    unsubscribe();
    whenIdle(() => {
      void (resultsPending.get() ? Promise.resolve() : flush()).finally(() => {
        flushScheduled = false;
        if (pending.size || touched.size) scheduleFlush();
      });
    });
  }
}

/** Rough size of a result, for the store's bound: its numbers, mostly. */
export function estimateSize(value: unknown): number {
  let size = 0;
  const stack: unknown[] = [value];
  while (stack.length) {
    const item = stack.pop();
    if (typeof item === "number") size += 9;
    else if (typeof item === "string") size += item.length + 4;
    else if (Array.isArray(item)) {
      size += 4;
      for (const child of item) stack.push(child);
    } else if (item && typeof item === "object") {
      for (const [key, child] of Object.entries(item)) {
        size += key.length + 4;
        stack.push(child);
      }
    } else size += 2;
  }
  return size;
}

function done(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => resolve(false);
    tx.onabort = () => resolve(false);
  });
}

async function flush(): Promise<void> {
  const started = generation;
  const writes = [...pending];
  const touches = [...touched];
  pending.clear();
  touched.clear();
  const owner = currentOwner();
  if (!owner) return;
  const store = await openStore();
  // Logged out meanwhile: what was taken is no longer to be kept.
  if (!store || started !== generation) return;
  const now = Date.now();
  const written = new Map<string, string>();
  try {
    const tx = store.db.transaction([VALUES, META], "readwrite");
    const values = tx.objectStore(VALUES);
    const meta = tx.objectStore(META);
    for (const [full, entry] of writes) {
      // Worked out for an account that has since logged out.
      if (entry.owner !== owner) continue;
      const key = storedKey(full);
      try {
        values.put({ key, full, owner, value: entry.value });
        meta.put({ key, owner, used: now, size: estimateSize(entry.value) + full.length });
        written.set(full, key);
      } catch {
        // Can't be copied: then it isn't kept.
      }
    }
    for (const [full, readFor] of touches) {
      if (readFor !== owner || written.has(full)) continue;
      const request = meta.get(storedKey(full));
      request.onsuccess = () => {
        const record = request.result as { owner?: unknown } | undefined;
        if (record && record.owner === owner) meta.put({ ...record, used: now });
      };
    }
    // Out of quota, say: then nothing new is kept.
    if (!(await done(tx)) || started !== generation) return;
  } catch {
    return;
  }
  for (const key of written.values()) store.keys.add(key);
  if (written.size) {
    writeStorage("localStorage", KEPT_FOR_KEY, owner);
    await prune(store, owner);
  }
}

/** Drops other accounts' results and the least recently used beyond the bounds. */
async function prune(store: OpenStore, owner: string): Promise<void> {
  const dropped: string[] = [];
  try {
    const tx = store.db.transaction([VALUES, META], "readwrite");
    const meta = tx.objectStore(META);
    const values = tx.objectStore(VALUES);
    const request = meta.getAll();
    request.onsuccess = () => {
      const records = (
        request.result as { key: string; owner: unknown; used: number; size: number }[]
      ).sort((a, b) => b.used - a.used);
      let bytes = 0;
      let count = 0;
      for (const record of records) {
        const size = Number(record.size) || 0;
        if (
          record.owner === owner &&
          count < MAX_STORED_RESULTS &&
          bytes + size <= MAX_STORED_BYTES
        ) {
          bytes += size;
          count++;
        } else {
          meta.delete(record.key);
          values.delete(record.key);
          dropped.push(record.key);
        }
      }
    };
    if (await done(tx)) for (const key of dropped) store.keys.delete(key);
  } catch {
    // Pruned next time.
  }
}

/** Forget every kept result, e.g. on logout. Never throws. */
export async function clearStoredResults(): Promise<void> {
  generation++;
  readAhead = undefined;
  removeStorage("localStorage", KEPT_FOR_KEY);
  pending.clear();
  touched.clear();
  try {
    // Opened even without a build ID: a development server clears what a
    // build kept in the same browser.
    const store = await storePromise;
    const db = store?.db ?? (await openDatabase());
    if (!db) return;
    store?.keys.clear();
    const tx = db.transaction([VALUES, META], "readwrite");
    tx.objectStore(VALUES).clear();
    tx.objectStore(META).clear();
    await done(tx);
    if (!store) db.close();
  } catch {
    // Cleared next time, or by the owner check on reading.
  }
}

/** Test-only: forget the open database and anything queued. */
export function _resetResultStoreForTests(): void {
  storePromise = undefined;
  generation++;
  readAhead = undefined;
  pending.clear();
  touched.clear();
  flushScheduled = false;
}
