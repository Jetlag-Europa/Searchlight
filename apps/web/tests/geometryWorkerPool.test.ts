import { afterEach, describe, expect, it, vi } from "vitest";

type Request = { kind: string; tag: string };

class FakeWorker {
  static started: FakeWorker[] = [];
  received: Request[] = [];
  terminated = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() {
    FakeWorker.started.push(this);
  }
  postMessage(request: Request) {
    this.received.push(request);
  }
  terminate() {
    this.terminated = true;
  }
  /** Answers the request it is working on (the last one it received). */
  reply() {
    this.onmessage?.({ data: { result: this.received.at(-1)!.tag } });
  }
}

const tagsOf = (worker: FakeWorker) => worker.received.map(({ tag }) => tag);

// Two workers: three cores, one left for the page.
async function loadClient() {
  vi.resetModules();
  FakeWorker.started = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 3 });
  return import("@/maps/geo-utils/geometryClient");
}

const request = (tag: string) => ({ kind: "clip", tag }) as never;

describe("geometry worker pool", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("starts workers as needed and gives each one job at a time, oldest first", async () => {
    const { requestGeometry } = await loadClient();
    const a = requestGeometry(request("a"));
    expect(FakeWorker.started).toHaveLength(1);
    void requestGeometry(request("b"));
    void requestGeometry(request("c"));
    const [first, second] = FakeWorker.started;
    expect([first, second].map(tagsOf)).toEqual([["a"], ["b"]]);
    first.reply();
    await expect(a).resolves.toBe("a");
    // The first free worker takes the waiting job; no third is started.
    expect(FakeWorker.started.map(tagsOf)).toEqual([["a", "c"], ["b"]]);
  });

  it("rejects waiting jobs a newer one with the same key replaces", async () => {
    const { requestGeometry, SupersededError } = await loadClient();
    void requestGeometry(request("busy 1"));
    void requestGeometry(request("busy 2"));
    const old = requestGeometry(request("q1 at A"), { supersede: "question:1" });
    const other = requestGeometry(request("q2 at A"), { supersede: "question:2" });
    void requestGeometry(request("q1 at B"), { supersede: "question:1" });
    await expect(old).rejects.toBeInstanceOf(SupersededError);
    FakeWorker.started[0].reply();
    FakeWorker.started[1].reply();
    expect(FakeWorker.started.map(tagsOf)).toEqual([
      ["busy 1", "q2 at A"],
      ["busy 2", "q1 at B"],
    ]);
    FakeWorker.started[0].reply();
    await expect(other).resolves.toBe("q2 at A");
  });

  it("holds a job back while another with its key is running", async () => {
    const { requestGeometry } = await loadClient();
    void requestGeometry(request("q1 at A"), { supersede: "question:1" });
    void requestGeometry(request("q1 at B"), { supersede: "question:1" });
    void requestGeometry(request("clip"));
    const [first, second] = FakeWorker.started;
    // The idle second worker skips q1 at B for the job after it.
    expect([first, second].map(tagsOf)).toEqual([["q1 at A"], ["clip"]]);
    second.reply();
    expect(tagsOf(second)).toEqual(["clip"]);
    first.reply();
    expect(tagsOf(first)).toEqual(["q1 at A", "q1 at B"]);
  });

  it("fails only a crashed worker's job and starts another for the rest", async () => {
    const { requestGeometry, GeometryWorkerError } = await loadClient();
    const lost = requestGeometry(request("a"));
    const kept = requestGeometry(request("b"));
    void requestGeometry(request("c"));
    const [crashed, healthy] = FakeWorker.started;
    crashed.onerror?.();
    await expect(lost).rejects.toBeInstanceOf(GeometryWorkerError);
    expect(crashed.terminated).toBe(true);
    // A fresh worker takes the waiting job.
    expect(FakeWorker.started).toHaveLength(3);
    expect(tagsOf(FakeWorker.started[2])).toEqual(["c"]);
    healthy.reply();
    await expect(kept).resolves.toBe("b");
  });

  it("passes on the worker's errors", async () => {
    const { requestGeometry } = await loadClient();
    const failing = requestGeometry(request("a"));
    FakeWorker.started[0].onmessage?.({ data: { error: "boom" } });
    await expect(failing).rejects.toThrow("boom");
  });
});
