// A small in-memory IndexedDB, enough for maps/resultStore.ts: object stores
// with a key path, get/put/delete/clear/getAll/getAllKeys, and transactions
// that complete once their requests are done. Node has none.

type Handler = ((event: { target: unknown }) => void) | null;

class FakeRequest<T = unknown> {
  result: T | undefined;
  error: unknown = null;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

export class FakeIndexedDB {
  readonly databases = new Map<string, Map<string, Map<string, unknown>>>();
  /** Transactions opened, by mode. */
  readonly transactions: { stores: string[]; mode: string }[] = [];
  /** Makes the next readwrite transaction fail, as when out of quota. */
  failWrites = false;
  /** Leaves readonly transactions hanging, as a stalled store would. */
  stallReads = false;
  /** Fails every open, as some privacy modes do. */
  refuseOpen = false;

  open(name: string): FakeRequest<FakeDatabase> {
    const request = new FakeRequest<FakeDatabase>();
    setTimeout(() => {
      if (this.refuseOpen) {
        request.error = new Error("refused");
        request.onerror?.({ target: request });
        return;
      }
      let stores = this.databases.get(name);
      const created = !stores;
      if (!stores) this.databases.set(name, (stores = new Map()));
      request.result = new FakeDatabase(this, stores);
      if (created) request.onupgradeneeded?.({ target: request });
      request.onsuccess?.({ target: request });
    });
    return request;
  }

  /** The records of one store, for checking what was kept. */
  records(name: string, store: string): Map<string, any> {
    return (this.databases.get(name)?.get(store) as Map<string, any>) ?? new Map();
  }
}

class FakeDatabase {
  onversionchange: Handler = null;
  constructor(
    private readonly factory: FakeIndexedDB,
    private readonly stores: Map<string, Map<string, unknown>>,
  ) {}
  get objectStoreNames() {
    return { contains: (name: string) => this.stores.has(name) };
  }
  createObjectStore(name: string) {
    this.stores.set(name, new Map());
  }
  close() {}
  transaction(names: string | string[], mode = "readonly") {
    const list = Array.isArray(names) ? names : [names];
    this.factory.transactions.push({ stores: list, mode });
    const fail = mode === "readwrite" && this.factory.failWrites;
    const stall = mode === "readonly" && this.factory.stallReads;
    return new FakeTransaction(this.stores, list, mode, fail, stall);
  }
}

class FakeTransaction {
  oncomplete: Handler = null;
  onerror: Handler = null;
  onabort: Handler = null;
  error: unknown = null;
  private readonly queue: (() => void)[] = [];
  // How to undo each write, if the transaction aborts.
  private readonly undo: (() => void)[] = [];
  private scheduled = false;

  constructor(
    private readonly stores: Map<string, Map<string, unknown>>,
    private readonly names: string[],
    private readonly mode: string,
    private readonly fail: boolean,
    private readonly stall: boolean,
  ) {
    this.schedule();
  }

  private schedule() {
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => this.run());
  }

  private run() {
    if (this.stall) return;
    while (this.queue.length) this.queue.shift()!();
    if (this.fail) {
      for (const undo of this.undo.reverse()) undo();
      this.error = new DOMException("quota", "QuotaExceededError");
      this.onabort?.({ target: this });
      return;
    }
    this.oncomplete?.({ target: this });
  }

  objectStore(name: string) {
    if (!this.names.includes(name)) throw new Error(`${name} not in transaction`);
    const request = <T>(work: () => T) => {
      const req = new FakeRequest<T>();
      this.queue.push(() => {
        req.result = work();
        req.onsuccess?.({ target: req });
      });
      return req;
    };
    const store = this.stores.get(name)!;
    // Writes `key` (all keys without one), keeping how to undo it.
    const write = (key: string | undefined, change: () => void) => {
      if (this.mode !== "readwrite") throw new Error("readonly transaction");
      return request(() => {
        if (key === undefined) {
          const before = new Map(store);
          this.undo.push(() => {
            store.clear();
            for (const [k, v] of before) store.set(k, v);
          });
        } else {
          const had = store.has(key);
          const before = store.get(key);
          this.undo.push(() => (had ? store.set(key, before) : store.delete(key)));
        }
        change();
      });
    };
    return {
      get: (key: string) => request(() => structuredClone(store.get(key))),
      getAll: () => request(() => [...store.values()].map((v) => structuredClone(v))),
      getAllKeys: () => request(() => [...store.keys()]),
      put: (value: { key: string }) => {
        // Copied when put, as IndexedDB does (and fails on what it can't copy).
        const copy = structuredClone(value);
        return write(copy.key, () => void store.set(copy.key, copy));
      },
      delete: (key: string) => write(key, () => void store.delete(key)),
      clear: () => write(undefined, () => void store.clear()),
    };
  }
}
