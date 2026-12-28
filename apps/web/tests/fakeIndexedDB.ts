// A small in-memory IndexedDB, enough for maps/resultStore.ts: object stores
// with out-of-line keys, get/put/delete/clear/getAll/getAllKeys, and
// transactions that run their requests in order. Node has none.

type Handler = (() => void) | null;

class FakeRequest<T = unknown> {
  result!: T;
  onsuccess: Handler = null;
  onerror: Handler = null;
  onupgradeneeded: Handler = null;
  onblocked: Handler = null;
}

export class FakeIndexedDB {
  readonly stores = new Map<string, Map<string, unknown>>();
  /** Leaves transactions hanging, as a stalled store would. */
  stall = false;
  /** Fails every open, as some privacy modes do. */
  refuseOpen = false;
  private connections: { closed: boolean; onclose: Handler }[] = [];

  /** Closes every connection, as a browser clearing site data does. */
  closeConnections() {
    for (const db of this.connections.splice(0)) {
      db.closed = true;
      db.onclose?.();
    }
  }

  open(): FakeRequest<unknown> {
    const request = new FakeRequest<unknown>();
    setTimeout(() => {
      if (this.refuseOpen) return request.onerror?.();
      const created = this.stores.size === 0;
      const db = {
        closed: false,
        onclose: null as Handler,
        createObjectStore: (name: string) => this.stores.set(name, new Map()),
        close: () => {},
        transaction: () => {
          if (db.closed) throw new DOMException("closed", "InvalidStateError");
          return this.transaction();
        },
      };
      this.connections.push(db);
      request.result = db;
      if (created) request.onupgradeneeded?.();
      request.onsuccess?.();
    });
    return request;
  }

  private transaction() {
    const queue: (() => void)[] = [];
    const tx = {
      oncomplete: null as Handler,
      onerror: null as Handler,
      onabort: null as Handler,
      objectStore: (name: string) => {
        const store = this.stores.get(name)!;
        const request = <T>(work: () => T) => {
          const req = new FakeRequest<T>();
          queue.push(() => {
            req.result = work();
            req.onsuccess?.();
          });
          return req;
        };
        return {
          get: (key: string) => request(() => structuredClone(store.get(key))),
          getAll: () => request(() => [...store.values()].map((value) => structuredClone(value))),
          getAllKeys: () => request(() => [...store.keys()]),
          // Copied when put, as IndexedDB does.
          put: (value: unknown, key: string) => {
            const copy = structuredClone(value);
            return request(() => void store.set(key, copy));
          },
          delete: (key: string) => request(() => void store.delete(key)),
          clear: () => request(() => store.clear()),
        };
      },
    };
    setTimeout(() => {
      if (this.stall) return;
      // Requests made while handling others run too, as in a live transaction.
      while (queue.length) queue.shift()!();
      tx.oncomplete?.();
    });
    return tx;
  }
}
