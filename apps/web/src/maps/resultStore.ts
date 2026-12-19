import { offlineUserId, STORED_USER_KEY, verifiedUserId } from "@/lib/activeSession";
import { HANDOVER_MS } from "@/lib/calculating";
import { readStorage } from "@/lib/safeStorage";

// The map's results (each question's region, the mask, the zones left), kept
// in IndexedDB so a reload draws the map without working them out again. A
// result is kept under a hash of every input it was worked out from: the
// build (its code), the game revision, and the question's data or the keys of
// the results it was made from. Like the kept game revisions, results belong
// to the account stored here and go when it logs out: they reveal answers.
// Best-effort throughout: when IndexedDB is refused, full or slow, results
// are worked out as if none were kept.

const DB_NAME = "searchlight-map-results";
// The results by key, and { owner, used, size } by key: small, so marking a
// result as used doesn't write it again.
const VALUES = "values";
const META = "meta";
/** Roughly how many bytes are kept, the least recently used going first. */
export const MAX_STORED_BYTES = 30 * 1024 * 1024;
export const MAX_STORED_RESULTS = 1000;
// A slower store is given up on: working the results out is the fallback.
const READ_TIMEOUT_MS = 500;
// Written once the map has been quiet this long (as long as the map hands
// over to its zones), off their critical path but before a quick reload.
const WRITE_DELAY_MS = HANDOVER_MS;

/** Who results worked out from now on are kept for, and until when. */
export interface Keeper {
  owner: string;
  generation: number;
}

let generation = 0;

/** Undefined while nothing may be kept: no account, a dev server, tests. */
export function keeper(): Keeper | undefined {
  if (import.meta.env.MODE === "development" || !import.meta.env.PUBLIC_BUILD_ID) return;
  const owner = currentOwner();
  return owner ? { owner, generation } : undefined;
}

// Another tab can change the browser's login while this board stays open.
function currentOwner() {
  const user = verifiedUserId.get() ?? offlineUserId.get();
  return user && user === readStorage("localStorage", STORED_USER_KEY) ? user : undefined;
}

const holds = (keeper: Keeper) =>
  keeper.generation === generation && currentOwner() === keeper.owner;

// 53-bit string hash (cyrb53); two seeds give about 106 bits, which no two
// inputs on one device will share.
function hash(text: string, seed: number): string {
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

/** The key a result is kept under: a hash of what it was worked out from. */
export function resultKey(...inputs: unknown[]): string {
  const text = JSON.stringify([import.meta.env.PUBLIC_BUILD_ID, ...inputs]);
  return `${hash(text, 1)}.${hash(text, 2)}`;
}

const timeout = <T>(promise: Promise<T>, ms: number, fallback: T) =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

let opened: Promise<IDBDatabase | null> | undefined;
function open(): Promise<IDBDatabase | null> {
  opened ??= new Promise((resolve) => {
    try {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        request.result.createObjectStore(VALUES);
        request.result.createObjectStore(META);
      };
      request.onsuccess = () => {
        const db = request.result;
        // Closed by the browser (its site data cleared, say): open it again.
        db.onclose = () => (opened = undefined);
        // Another tab deleting or upgrading the store: let it.
        db.onversionchange = () => {
          db.close();
          opened = undefined;
        };
        resolve(db);
      };
      request.onerror = request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return opened;
}

function settle(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = tx.onabort = () => resolve(false);
  });
}

/** The results kept under `keys` for `keeper`, in one read. Never throws. */
export async function readResults(
  keeper: Keeper | undefined,
  keys: string[],
): Promise<Map<string, unknown>> {
  const found = new Map<string, unknown>();
  if (!keeper || !keys.length || !holds(keeper)) return found;
  const read = async () => {
    const db = await open();
    if (!db) return found;
    const tx = db.transaction([VALUES, META], "readonly");
    for (const key of keys) {
      const meta = tx.objectStore(META).get(key);
      const value = tx.objectStore(VALUES).get(key);
      // Requests complete in order: the meta first.
      value.onsuccess = () => {
        if (meta.result?.owner === keeper.owner && value.result !== undefined) {
          found.set(key, value.result);
        }
      };
    }
    if (!(await settle(tx)) || !holds(keeper)) return new Map<string, unknown>();
    for (const key of found.keys()) touched.add(key);
    if (found.size) scheduleWrite();
    return found;
  };
  try {
    return await timeout(read(), READ_TIMEOUT_MS, new Map());
  } catch {
    return new Map();
  }
}

const pending = new Map<string, { keeper: Keeper; value: unknown }>();
const touched = new Set<string>();
let writeTimer: ReturnType<typeof setTimeout> | undefined;

/** Keeps `value` under `key`, once the page is quiet. */
export function keepResult(keeper: Keeper | undefined, key: string, value: unknown): void {
  if (!keeper) return;
  pending.set(key, { keeper, value });
  scheduleWrite();
}

function scheduleWrite() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => void write(), WRITE_DELAY_MS);
}

// Roughly how many bytes a result takes: GeoJSON is mostly numbers.
function sizeOf(value: unknown): number {
  if (Array.isArray(value)) return value.reduce((size: number, item) => size + sizeOf(item), 8);
  if (value && typeof value === "object") {
    let size = 8;
    for (const [key, item] of Object.entries(value)) size += key.length + sizeOf(item);
    return size;
  }
  return typeof value === "string" ? value.length * 2 : 9;
}

async function write(): Promise<void> {
  const writes = [...pending];
  const touches = [...touched];
  pending.clear();
  touched.clear();
  try {
    const db = await open();
    if (!db) return;
    const tx = db.transaction([VALUES, META], "readwrite");
    const values = tx.objectStore(VALUES);
    const meta = tx.objectStore(META);
    const now = Date.now();
    for (const [key, { keeper, value }] of writes) {
      const size = sizeOf(value);
      // One result mustn't push out all the others.
      if (!holds(keeper) || size > MAX_STORED_BYTES / 4) continue;
      values.put(value, key);
      meta.put({ owner: keeper.owner, used: now, size }, key);
    }
    for (const key of touches) {
      const request = meta.get(key);
      request.onsuccess = () => {
        if (request.result) meta.put({ ...request.result, used: now }, key);
      };
    }
    // Then drop other accounts' results and the least recently used.
    const keys = meta.getAllKeys();
    const all = meta.getAll();
    all.onsuccess = () => {
      const owner = readStorage("localStorage", STORED_USER_KEY);
      const entries = all.result.map((entry, index) => {
        const key = keys.result[index];
        return { ...entry, key, used: touches.includes(key as string) ? now : entry.used };
      });
      entries.sort((a, b) => b.used - a.used);
      let bytes = 0;
      let count = 0;
      for (const { key, owner: of, size } of entries) {
        bytes += size;
        if (of === owner && bytes <= MAX_STORED_BYTES && ++count <= MAX_STORED_RESULTS) continue;
        values.delete(key);
        meta.delete(key);
      }
    };
    await settle(tx);
  } catch {
    // Out of quota, say: the results are worked out next time.
  }
}

/** Forgets every kept result, e.g. on logout or when another account logs in. */
export async function clearStoredResults(): Promise<void> {
  generation++;
  pending.clear();
  touched.clear();
  const clear = async () => {
    const db = await open();
    if (!db) return;
    const tx = db.transaction([VALUES, META], "readwrite");
    tx.objectStore(VALUES).clear();
    tx.objectStore(META).clear();
    await settle(tx);
  };
  // A stalled store doesn't hold up a logout: no read returns what it still
  // holds to another account, and that account's first write drops it.
  await timeout(
    clear().catch(() => {}),
    READ_TIMEOUT_MS,
    undefined,
  );
}
