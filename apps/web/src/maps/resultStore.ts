import { offlineUserId, STORED_USER_KEY, verifiedUserId } from "@/lib/activeSession";
import { HANDOVER_MS } from "@/lib/calculating";
import { readStorage } from "@/lib/safeStorage";
import { pack, unpack } from "@/maps/geo-utils/packGeometry";

const DB_NAME = "searchlight-map-results";
const VALUES = "values";
const META = "meta";
export const MAX_STORED_BYTES = 30 * 1024 * 1024;
export const MAX_STORED_RESULTS = 1000;
const READ_TIMEOUT_MS = 500;
const WRITE_DELAY_MS = HANDOVER_MS;

export interface Keeper {
  owner: string;
  generation: number;
}

let generation = 0;

export function keeper(): Keeper | undefined {
  if (import.meta.env.MODE === "development" || !import.meta.env.PUBLIC_BUILD_ID) return;
  const owner = currentOwner();
  return owner ? { owner, generation } : undefined;
}

function currentOwner() {
  const user = verifiedUserId.get() ?? offlineUserId.get();
  return user && user === readStorage("localStorage", STORED_USER_KEY) ? user : undefined;
}

const holds = (keeper: Keeper) =>
  keeper.generation === generation && currentOwner() === keeper.owner;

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

export function resultKey(...inputs: unknown[]): string {
  const text = JSON.stringify([import.meta.env.PUBLIC_BUILD_ID, ...inputs]);
  return `${hash(text, 1)}.${hash(text, 2)}`;
}

const timeout = <T>(promise: Promise<T>, ms: number, fallback: T) =>
  Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

let opened: Promise<IDBDatabase | null> | undefined;
function open(): Promise<IDBDatabase | null> {
  if (opened) return opened;
  let request: IDBOpenDBRequest;
  try {
    request = indexedDB.open(DB_NAME, 1);
  } catch {
    return Promise.resolve(null);
  }
  opened = new Promise((resolve) => {
    request.onupgradeneeded = () => {
      request.result.createObjectStore(VALUES);
      request.result.createObjectStore(META);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = () => (opened = undefined);
      db.onversionchange = () => {
        db.close();
        opened = undefined;
      };
      resolve(db);
    };
    request.onerror = request.onblocked = () => {
      opened = undefined;
      resolve(null);
    };
  });
  return opened;
}

function settle(tx: IDBTransaction): Promise<boolean> {
  return new Promise((resolve) => {
    tx.oncomplete = () => resolve(true);
    tx.onerror = tx.onabort = () => resolve(false);
  });
}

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
      value.onsuccess = () => {
        if (meta.result?.owner === keeper.owner && value.result !== undefined) {
          found.set(key, unpack(value.result));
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

export function keepResult(keeper: Keeper | undefined, key: string, value: unknown): void {
  if (!keeper) return;
  pending.set(key, { keeper, value });
  scheduleWrite();
}

function scheduleWrite() {
  clearTimeout(writeTimer);
  writeTimer = setTimeout(() => void write(), WRITE_DELAY_MS);
}

function sizeOf(value: unknown): number {
  if (value instanceof Float64Array) return value.byteLength;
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
    let wroteAny = false;
    for (const [key, { keeper, value }] of writes) {
      if (!holds(keeper)) continue;
      const packed = pack(value);
      const size = sizeOf(packed);
      if (size > MAX_STORED_BYTES / 4) continue;
      values.put(packed, key);
      meta.put({ owner: keeper.owner, used: now, size }, key);
      wroteAny = true;
    }
    for (const key of touches) {
      const request = meta.get(key);
      request.onsuccess = () => {
        if (request.result) meta.put({ ...request.result, used: now }, key);
      };
    }
    if (wroteAny) {
      const keys = meta.getAllKeys();
      const all = meta.getAll();
      all.onsuccess = () => {
        const owner = readStorage("localStorage", STORED_USER_KEY);
        const touchSet = new Set(touches);
        const entries = all.result.map((entry, index) => {
          const key = keys.result[index];
          return { ...entry, key, used: touchSet.has(key as string) ? now : entry.used };
        });
        entries.sort((a, b) => b.used - a.used);
        let bytes = 0;
        let count = 0;
        for (const { key, owner: of, size } of entries) {
          if (of === owner && bytes + size <= MAX_STORED_BYTES && count < MAX_STORED_RESULTS) {
            bytes += size;
            count++;
            continue;
          }
          values.delete(key);
          meta.delete(key);
        }
      };
    }
    await settle(tx);
  } catch {
    // Best-effort cache: fall back to recalculating next load.
  }
}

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
  await timeout(
    clear().catch(() => {}),
    READ_TIMEOUT_MS,
    undefined,
  );
}
