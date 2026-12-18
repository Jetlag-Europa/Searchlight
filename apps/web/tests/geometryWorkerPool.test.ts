import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Message = { id: number; request: { kind: string; tag?: string }; supersede?: string };

class FakeWorker {
  static started: FakeWorker[] = [];
  received: Message[] = [];
  terminated = false;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  constructor() {
    FakeWorker.started.push(this);
  }
  postMessage(message: Message) {
    this.received.push(message);
  }
  terminate() {
    this.terminated = true;
  }
  reply(tag: string) {
    const message = this.received.find(({ request }) => request.tag === tag)!;
    this.onmessage?.({ data: { id: message.id, result: tag } });
  }
}

const tagsOf = (worker: FakeWorker) => worker.received.map(({ request }) => request.tag);

// Three workers: four cores, one left for the page.
async function loadClient() {
  vi.resetModules();
  FakeWorker.started = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 4 });
  return import("@/maps/geo-utils/geometryClient");
}

const request = (tag: string) => ({ kind: "clip", tag }) as never;

describe("geometry worker pool", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("starts a worker only when the running ones are busy", async () => {
    const { requestGeometry } = await loadClient();
    const first = requestGeometry(request("a"));
    await Promise.resolve();
    expect(FakeWorker.started).toHaveLength(1);
    FakeWorker.started[0].reply("a");
    await expect(first).resolves.toBe("a");
    // Idle again: the same worker takes the next request.
    void requestGeometry(request("b"));
    void requestGeometry(request("c"));
    void requestGeometry(request("d"));
    void requestGeometry(request("e"));
    await Promise.resolve();
    expect(FakeWorker.started.map(tagsOf)).toEqual([["a", "b", "e"], ["c"], ["d"]]);
  });

  it("sends a request to the worker holding one with the same key", async () => {
    const { requestGeometry } = await loadClient();
    void requestGeometry(request("q1 at A"), { supersede: "question:1" });
    void requestGeometry(request("q2"), { supersede: "question:2" });
    void requestGeometry(request("q1 at B"), { supersede: "question:1" });
    await Promise.resolve();
    expect(FakeWorker.started.map(tagsOf)).toEqual([["q1 at A", "q1 at B"], ["q2"]]);
    // Once it has answered, the key is free to go anywhere.
    FakeWorker.started[0].reply("q1 at A");
    FakeWorker.started[0].reply("q1 at B");
    await Promise.resolve();
    void requestGeometry(request("other"));
    void requestGeometry(request("q1 at C"), { supersede: "question:1" });
    await Promise.resolve();
    expect(tagsOf(FakeWorker.started[0])).toContain("other");
    expect(tagsOf(FakeWorker.started[2])).toEqual(["q1 at C"]);
  });

  it("sends a request to the worker that served its affinity", async () => {
    const { requestGeometry } = await loadClient();
    void requestGeometry(request("lines"), { affinity: "layer" });
    FakeWorker.started[0].reply("lines");
    void requestGeometry(request("busy"));
    // The first worker is busy now, but it holds the layer's partition.
    void requestGeometry(request("lines again"), { affinity: "layer" });
    await Promise.resolve();
    expect(FakeWorker.started.map(tagsOf)).toEqual([["lines", "busy", "lines again"]]);
  });

  it("fails only the crashed worker's requests", async () => {
    const { GeometryWorkerError, requestGeometry } = await loadClient();
    const lost = requestGeometry(request("lost"));
    await Promise.resolve();
    const kept = requestGeometry(request("kept"));
    await Promise.resolve();
    const [crashing, healthy] = FakeWorker.started;
    crashing.onerror?.();
    await expect(lost).rejects.toBeInstanceOf(GeometryWorkerError);
    expect(crashing.terminated).toBe(true);
    healthy.reply("kept");
    await expect(kept).resolves.toBe("kept");
    // Its place is taken by a new worker when one is needed.
    void requestGeometry(request("next"));
    void requestGeometry(request("after"));
    await Promise.resolve();
    expect(FakeWorker.started).toHaveLength(3);
    expect(tagsOf(FakeWorker.started[2])).toEqual(["after"]);
  });

  it("starts every worker ahead of the first request", async () => {
    const { prewarmGeometry } = await loadClient();
    prewarmGeometry();
    prewarmGeometry();
    // Each compiles its code on made-up work first.
    expect(
      FakeWorker.started.map(({ received }) => received.map(({ request }) => request.kind)),
    ).toEqual([["warmUp"], ["warmUp"], ["warmUp"]]);
  });
});
