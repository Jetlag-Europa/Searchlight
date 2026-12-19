// Fakes of browser APIs. Importing this installs nothing.
import { vi } from "vitest";

// A Storage whose writes can be spied on; `data` is what it holds.
export const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    data,
    getItem: vi.fn((k: string) => data.get(k) ?? null),
    setItem: vi.fn((k: string, v: string) => void data.set(k, String(v))),
    removeItem: vi.fn((k: string) => void data.delete(k)),
    clear: vi.fn(() => data.clear()),
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
  };
};

// Fresh localStorage and sessionStorage for this test.
export const stubStorage = () => {
  const local = memoryStorage();
  vi.stubGlobal("localStorage", local);
  vi.stubGlobal("sessionStorage", memoryStorage());
  return local.data;
};

// A stream that only delivers what a test sends on it.
export class FakeEventSource {
  static CLOSED = 2;
  static last: FakeEventSource | null = null;
  onopen: ((e: unknown) => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readyState = 0;
  constructor(public url: string) {
    FakeEventSource.last = this;
  }
  close() {
    this.readyState = 2;
  }
}

// A request that answers only once it is aborted, as fetch does.
export const hang = (signal?: AbortSignal | null) =>
  new Promise<never>((_, reject) => {
    if (signal?.aborted) reject(signal.reason);
    signal?.addEventListener("abort", () => reject(signal.reason));
  });
