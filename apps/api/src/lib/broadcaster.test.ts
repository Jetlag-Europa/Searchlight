import { describe, expect, test, vi } from "vitest";
import type { EventRecord } from "@searchlight/shared";
import {
  broadcast,
  subscribe,
  registerUserStream,
  closeUserStreams,
  closeSessionStreams,
  closeAllStreams,
} from "./broadcaster.js";

const event: EventRecord = {
  id: "ev-1",
  sessionId: "s-a",
  userId: "user-1",
  sequence: 1,
  type: "stroke.create",
  payloadJson: {},
  clientUuid: "uuid-1",
  clientCreatedAt: "2025-01-01T00:00:00.000Z",
  serverReceivedAt: "2025-01-01T00:00:00.000Z",
};

test("broadcast reaches each listener of the session, until it unsubscribes", () => {
  const [first, second, other] = [vi.fn(), vi.fn(), vi.fn()];
  const offFirst = subscribe("s-a", first);
  const offSecond = subscribe("s-a", second);
  const offOther = subscribe("s-b", other);
  broadcast("s-a", event);
  expect(first).toHaveBeenCalledOnce();
  expect(first).toHaveBeenCalledWith(event);
  expect(second).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();

  offFirst();
  broadcast("s-a", event);
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledTimes(2);

  // Subscribing again after the last listener left.
  offSecond();
  const again = vi.fn();
  const offAgain = subscribe("s-a", again);
  broadcast("s-a", event);
  expect(second).toHaveBeenCalledTimes(2);
  expect(again).toHaveBeenCalledOnce();
  offAgain();
  offOther();
  expect(() => broadcast("s-a", event)).not.toThrow();
});

describe("user streams", () => {
  test("closeUserStreams closes that user's streams in the session, unless unregistered", () => {
    const [mine1, mine2, theirs, gone] = [vi.fn(), vi.fn(), vi.fn(), vi.fn()];
    registerUserStream("sess-1", "user-1", mine1);
    registerUserStream("sess-1", "user-1", mine2);
    registerUserStream("sess-1", "user-2", theirs);
    closeUserStreams("sess-1", "user-1");
    expect(mine1).toHaveBeenCalledOnce();
    expect(mine2).toHaveBeenCalledOnce();
    expect(theirs).not.toHaveBeenCalled();

    registerUserStream("sess-unreg", "user-1", gone)();
    closeUserStreams("sess-unreg", "user-1");
    expect(gone).not.toHaveBeenCalled();
  });

  test("closeSessionStreams closes all streams for that session", () => {
    const [first, second] = [vi.fn(), vi.fn()];
    registerUserStream("sess-all", "user-1", first);
    registerUserStream("sess-all", "user-2", second);
    closeSessionStreams("sess-all");
    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
  });

  // Last in the file: closeAllStreams marks the process as shutting down for good.
  test("closeAllStreams closes every stream once, and later ones right away", () => {
    const streams = [vi.fn(), vi.fn(), vi.fn()];
    registerUserStream("sess-shutdown-a", "user-1", streams[0]!);
    registerUserStream("sess-shutdown-a", "user-2", streams[1]!);
    registerUserStream("sess-shutdown-b", "user-1", streams[2]!);
    closeAllStreams();
    closeAllStreams();
    for (const close of streams) expect(close).toHaveBeenCalledOnce();

    const late = vi.fn();
    const unregister = registerUserStream("sess-shutdown-late", "user-1", late);
    expect(late).toHaveBeenCalledOnce();
    expect(() => unregister()).not.toThrow();
    closeUserStreams("sess-shutdown-late", "user-1");
    expect(late).toHaveBeenCalledOnce();
  });
});
