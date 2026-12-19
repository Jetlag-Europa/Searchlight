import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { type BackoffRetry, createBackoffRetry } from "@/lib/backoffRetry";

import { stubPage } from "./helpers/browserFakes";

const { page, network } = stubPage();
let retry: BackoffRetry;
const failing = () => vi.fn(async () => false);
const okSecondTime = () =>
  vi.fn<() => Promise<boolean>>().mockResolvedValueOnce(false).mockResolvedValue(true);
// Each `[ms, n]`: after `ms` more, `attempt` has been called `n` times.
async function expectCalls(attempt: ReturnType<typeof vi.fn>, ...steps: Array<[number, number]>) {
  for (const [ms, n] of steps) {
    await vi.advanceTimersByTimeAsync(ms);
    expect(attempt).toHaveBeenCalledTimes(n);
  }
}
const show = (visibilityState: DocumentVisibilityState) => {
  page.visibilityState = visibilityState;
  page.dispatchEvent(new Event("visibilitychange"));
};
const online = () => window.dispatchEvent(new Event("online"));
// An attempt that runs until finish(done) is called.
function pending() {
  let finish: (done: boolean) => void = () => {};
  return {
    attempt: vi.fn(() => new Promise<boolean>((r) => (finish = r))),
    finish: (d: boolean) => finish(d),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  network.onLine = true;
  page.visibilityState = "visible";
  retry = createBackoffRetry();
});
afterEach(() => {
  retry.stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("tries after 3, 6, 12 and 24 seconds, then every 30", async () => {
  const attempt = failing();
  retry.start(attempt);
  let n = 0;
  for (const wait of [3000, 6000, 12_000, 24_000, 30_000, 30_000])
    await expectCalls(attempt, [wait - 1, n], [1, ++n]);
});

test("stops once an attempt works, or tries again after one that throws", async () => {
  const attempt = okSecondTime();
  retry.start(attempt);
  await expectCalls(attempt, [9000, 2], [120_000, 2]);
  expect(vi.getTimerCount()).toBe(0);

  const throws = vi
    .fn<() => Promise<boolean>>()
    .mockRejectedValueOnce(new Error("boom"))
    .mockResolvedValue(true);
  retry.reset();
  retry.start(throws);
  await expectCalls(throws, [9000, 2]);
});

test("waits while offline and tries right away when back online, then backs off on", async () => {
  const attempt = failing();
  network.onLine = false;
  retry.start(attempt);
  await expectCalls(attempt, [120_000, 0]);
  network.onLine = true;
  online();
  await expectCalls(attempt, [0, 1], [5999, 1], [1, 2]);
});

test("tryNow tries the run going right away", async () => {
  const attempt = failing();
  retry.tryNow();
  retry.start(attempt);
  retry.tryNow();
  await expectCalls(attempt, [0, 1]);
  retry.stop();
  retry.tryNow();
  await expectCalls(attempt, [120_000, 1]);
});

test("tries right away when the tab is shown, not hidden, and not while offline", async () => {
  const attempt = failing();
  retry.start(attempt);
  show("hidden");
  await expectCalls(attempt, [0, 0]);
  show("visible");
  await expectCalls(attempt, [0, 1]);

  const offline = failing();
  network.onLine = false;
  retry.start(offline);
  show("visible");
  await expectCalls(offline, [120_000, 0]);
});

test("doesn't overlap an attempt still running", async () => {
  const { attempt, finish } = pending();
  retry.start(attempt);
  await expectCalls(attempt, [3000, 1]);
  online();
  show("visible");
  await expectCalls(attempt, [120_000, 1]);
  finish(false);
  await expectCalls(attempt, [6000, 2]);
});

test("stopped, it tries nothing more, even when back online or an attempt still runs", async () => {
  const attempt = failing();
  retry.start(attempt);
  await vi.advanceTimersByTimeAsync(3000);
  retry.stop();
  online();
  await expectCalls(attempt, [120_000, 1]);
  expect(vi.getTimerCount()).toBe(0);

  const running = pending();
  retry.start(running.attempt);
  await vi.advanceTimersByTimeAsync(24_000);
  retry.stop();
  running.finish(false);
  await expectCalls(running.attempt, [120_000, 1]);
});

test("a new run replaces the one going", async () => {
  const [first, second] = [failing(), failing()];
  retry.start(first);
  retry.start(second);
  await vi.advanceTimersByTimeAsync(120_000);
  expect(first).not.toHaveBeenCalled();
  expect(second).toHaveBeenCalled();
});

// An attempt that works but starts something failing again, which starts another run.
test("the next run keeps the delay reached until reset", async () => {
  const first = okSecondTime();
  retry.start(first);
  await expectCalls(first, [9000, 2]);
  const second = failing();
  retry.start(second);
  await expectCalls(second, [11_999, 0], [1, 1]);
  expect(first).toHaveBeenCalledTimes(2);

  retry.reset();
  const third = failing();
  retry.start(third);
  await expectCalls(third, [3000, 1]);
  expect(second).toHaveBeenCalledTimes(1);
});
