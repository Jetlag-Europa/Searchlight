/** A small IndexedDB store. Every call resolves to `{ ok: false }` instead of throwing when storage is blocked. */
export function idbStore(dbName: string, storeName: string) {
  let cached: IDBDatabase | null = null;
  let opening: Promise<IDBDatabase | null> | null = null;

  function open(): Promise<IDBDatabase | null> {
    if (cached) return Promise.resolve(cached);
    opening ??= new Promise<IDBDatabase | null>((resolve) => {
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains(storeName)) {
            req.result.createObjectStore(storeName);
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const clear = () => {
            if (cached === db) cached = null;
          };
          db.onversionchange = () => {
            db.close();
            clear();
          };
          db.onclose = clear;
          cached = db;
          resolve(db);
        };
        req.onerror = req.onblocked = () => resolve(null);
      } catch {
        resolve(null);
      }
    }).finally(() => {
      opening = null;
    });
    return opening;
  }

  return {
    async run<T>(
      mode: IDBTransactionMode,
      fn: (store: IDBObjectStore) => IDBRequest<T> | void,
    ): Promise<{ ok: true; value: T | undefined } | { ok: false }> {
      const db = await open();
      if (!db) return { ok: false };
      try {
        const value = await new Promise<T | undefined>((resolve, reject) => {
          const tx = db.transaction(storeName, mode);
          const req = fn(tx.objectStore(storeName));
          tx.oncomplete = () => resolve(req?.result);
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("Aborted"));
        });
        return { ok: true, value };
      } catch {
        return { ok: false };
      }
    },
    /** Starts a write at once, for `pagehide`; false when no connection is open yet. */
    writeNow(fn: (store: IDBObjectStore) => void): boolean {
      if (!cached) return false;
      try {
        const tx = cached.transaction(storeName, "readwrite");
        fn(tx.objectStore(storeName));
        tx.commit(); // on its own it would wait for the puts, and be dropped with the page
        return true;
      } catch {
        return false;
      }
    },
  };
}
