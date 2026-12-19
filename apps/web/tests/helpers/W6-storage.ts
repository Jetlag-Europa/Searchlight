/** A Web Storage backed by `store`; `full` makes every write throw as a full quota does. */
export const memoryStorage = (store: Map<string, string>, full = false) => ({
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => {
    if (full) throw new DOMException("Storage is full", "QuotaExceededError");
    store.set(key, value);
  },
  removeItem: (key: string) => void store.delete(key),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
});
