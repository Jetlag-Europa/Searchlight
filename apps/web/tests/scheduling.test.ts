import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HANDOVER_MS,
  resultsPending,
  SHOW_AFTER_MS,
  showCalculating,
  startCalculation,
} from "@/lib/calculating";
import { createLatestTask } from "@/lib/latestTask";
import { LOAD_TIMEOUT_MS, LoadTimeoutError, startLoadDeadline } from "@/lib/loadDeadline";
import { pack, type Packed, unpack } from "@/maps/geo-utils/packGeometry";

describe("calculating question results", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.runAllTimers();
    vi.useRealTimers();
  });
  /** Whether the indicator shows `ms` from now. */
  const shownAfter = (ms: number) => {
    vi.advanceTimersByTime(ms);
    return showCalculating.get();
  };

  it("shows a slow answer until it is done, and nothing for a quick one", () => {
    let finish = startCalculation("questions");
    vi.advanceTimersByTime(SHOW_AFTER_MS - 1);
    finish();
    expect(shownAfter(SHOW_AFTER_MS + HANDOVER_MS)).toBe(false);

    finish = startCalculation("questions");
    expect(shownAfter(SHOW_AFTER_MS)).toBe(true);
    finish();
    expect(shownAfter(HANDOVER_MS)).toBe(false);
  });

  it("counts the map's area and then its zones as one calculation", () => {
    const questions = startCalculation("questions");
    vi.advanceTimersByTime(300);
    questions();
    vi.advanceTimersByTime(20);
    const zones = startCalculation("zones");
    // 500 ms after the area started, not after the zones did.
    expect(shownAfter(SHOW_AFTER_MS - 320)).toBe(true);
    zones();
    expect(shownAfter(HANDOVER_MS - 1)).toBe(true);
    const again = startCalculation("questions");
    expect(shownAfter(HANDOVER_MS)).toBe(true);
    again();
    expect(shownAfter(HANDOVER_MS)).toBe(false);
  });

  it("ignores an obsolete calculation finishing before or after the newer one", () => {
    const obsolete = startCalculation("questions");
    const newer = startCalculation("questions");
    obsolete();
    expect(shownAfter(SHOW_AFTER_MS + HANDOVER_MS)).toBe(true);
    newer();
    expect(shownAfter(HANDOVER_MS)).toBe(false);

    const late = startCalculation("questions");
    const latest = startCalculation("questions");
    vi.advanceTimersByTime(SHOW_AFTER_MS);
    latest();
    expect(shownAfter(HANDOVER_MS)).toBe(false);
    late();
    expect(shownAfter(SHOW_AFTER_MS + HANDOVER_MS)).toBe(false);
  });

  it("says results are pending at once, until the newest of each source is done", () => {
    const obsolete = startCalculation("questions");
    expect(resultsPending.get()).toBe(true);
    const newer = startCalculation("questions");
    const zones = startCalculation("zones");
    obsolete();
    expect(resultsPending.get()).toBe(true);
    newer();
    expect(resultsPending.get()).toBe(true);
    zones();
    // No handover delay.
    expect(resultsPending.get()).toBe(false);
    obsolete();
    expect(resultsPending.get()).toBe(false);
  });

  it("waits for every source", () => {
    const questions = startCalculation("questions");
    const zones = startCalculation("zones");
    vi.advanceTimersByTime(SHOW_AFTER_MS);
    questions();
    expect(shownAfter(HANDOVER_MS)).toBe(true);
    zones();
    questions();
    expect(shownAfter(HANDOVER_MS)).toBe(false);
  });
});

describe("geometry worker pool", () => {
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
    postMessage(request: Packed) {
      this.received.push(unpack(request) as Request);
    }
    terminate() {
      this.terminated = true;
    }
    /** Answers the request it is working on (the last one it received). */
    reply() {
      this.onmessage?.({ data: { result: pack(this.received.at(-1)!.tag) } });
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

describe("latest map refresh scheduling", () => {
  it("starts the latest update without waiting for obsolete IO and never publishes stale work", async () => {
    const queue = createLatestTask();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const executed: string[] = [];
    const published: string[] = [];
    const completion = queue.request(async (isCurrent) => {
      executed.push("old");
      started.resolve();
      await release.promise;
      if (isCurrent()) published.push("old");
    });
    await started.promise;
    queue.request(async () => void executed.push("intermediate"));
    queue.request(async (isCurrent) => {
      executed.push("latest");
      if (isCurrent()) published.push("latest");
    });
    await completion;
    expect(executed).toEqual(["old", "latest"]);
    expect(published).toEqual(["latest"]);
    release.resolve();
    await Promise.resolve();
    expect(published).toEqual(["latest"]);
  });

  it("cancels pending and active publication on unmount and permits a new setup", async () => {
    const queue = createLatestTask();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const published: string[] = [];
    const completion = queue.request(async (isCurrent) => {
      started.resolve();
      await release.promise;
      if (isCurrent()) published.push("unmounted");
    });
    await started.promise;
    queue.request(async () => void published.push("pending"));
    queue.cancel();
    release.resolve();
    await completion;
    expect(published).toEqual([]);
    await queue.request(async (isCurrent) => {
      if (isCurrent()) published.push("remounted");
    });
    expect(published).toEqual(["remounted"]);
  });
});

describe("load deadline", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const never = () => new Promise<never>(() => {});

  it("passes on what comes in time", async () => {
    const deadline = startLoadDeadline();
    await expect(deadline.race(Promise.resolve(3))).resolves.toBe(3);
    await expect(deadline.race(Promise.reject(new Error("boom")))).rejects.toThrow("boom");
    expect(deadline.signal.aborted).toBe(false);
    deadline.clear();
  });

  it("gives up on everything at once when the time is up", async () => {
    const deadline = startLoadDeadline();
    const first = deadline.race(never());
    let second: unknown;
    void deadline.race(never()).catch((e: unknown) => (second = e));
    first.catch(() => {});
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS - 1);
    expect(second).toBeUndefined();
    expect(deadline.signal.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await expect(first).rejects.toBeInstanceOf(LoadTimeoutError);
    expect(second).toBeInstanceOf(LoadTimeoutError);
    expect(deadline.signal.reason).toBeInstanceOf(LoadTimeoutError);
    // Anything raced later is too late as well.
    await expect(deadline.race(never())).rejects.toBeInstanceOf(LoadTimeoutError);
  });

  it("cleared, never gives up and leaves no timer", async () => {
    const deadline = startLoadDeadline(1000);
    expect(vi.getTimerCount()).toBe(1);
    deadline.clear();
    expect(vi.getTimerCount()).toBe(0);
    let settled = false;
    void deadline.race(never()).finally(() => (settled = true));
    await vi.advanceTimersByTimeAsync(LOAD_TIMEOUT_MS * 2);
    expect(settled).toBe(false);
    expect(deadline.signal.aborted).toBe(false);
  });

  // An edit being sent may still land: only the wait ends.
  it("doesn't stop the work it raced", async () => {
    const deadline = startLoadDeadline(1000);
    const work = Promise.withResolvers<string>();
    const raced = deadline.race(work.promise);
    raced.catch(() => {});
    await vi.advanceTimersByTimeAsync(1000);
    await expect(raced).rejects.toBeInstanceOf(LoadTimeoutError);
    work.resolve("sent");
    await expect(work.promise).resolves.toBe("sent");
  });
});
