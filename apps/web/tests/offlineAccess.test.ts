import { readFileSync } from "node:fs";
import { basename, resolve } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { filesUnder, memoryStorage } from "./helpers/browserFakes";

const local = new Map<string, string>();
vi.stubGlobal("localStorage", memoryStorage(local));
const mockFetch = vi.fn();
vi.stubGlobal("fetch", mockFetch);
vi.stubGlobal("window", new EventTarget());
const deleted: string[] = [];
vi.stubGlobal("caches", {
  keys: async () => ["searchlight-game-revisions-v1", "other-cache"],
  delete: async (name: string) => deleted.push(name) > 0,
});

import { offlineUserId, verifiedUserId } from "@/lib/activeSession";
import { offlinePlayer, watchAuth } from "@/lib/authCheck";
import { enqueueEvent, getPendingEvents } from "@/lib/eventQueue";
import {
  endOfflineAccess,
  forgetAccount,
  lastUser,
  LOGIN_STARTED_KEY,
  OFFLINE_ACCESS_MS,
  offlineAccount,
  playOfflineWhileUnreachable,
  rememberUser,
} from "@/lib/offlineAccess";

const STORED = "taibled-authed-user";
const VERIFIED_AT = "taibled-authed-user-verified";
const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 10, 1);
// Ended, kept games and all.
const revisionsDeleted = () =>
  vi.waitFor(() => expect(deleted).toEqual(["searchlight-game-revisions-v1"]));

beforeEach(() => {
  local.clear();
  deleted.length = 0;
  offlineUserId.set(null);
  verifiedUserId.set(null);
});

describe("offline access", () => {
  test("is for the account /me last verified, and ends with a 401, kept games and all", async () => {
    rememberUser("u1");
    expect(offlinePlayer(local.get(STORED) ?? null, null)).toBe("u1");
    expect(lastUser()).toBe("u1");
    offlineUserId.set("u1");
    await endOfflineAccess();
    expect(local.get(STORED)).toBeUndefined();
    expect(offlinePlayer(local.get(STORED) ?? null, null)).toBeNull();
    expect(offlineUserId.get()).toBeNull();
    expect(deleted).toEqual(["searchlight-game-revisions-v1"]);
    // The next login is compared with u1, to clear u1's session for another.
    expect(lastUser()).toBe("u1");
    // It comes back when the account logs in again.
    rememberUser("u1");
    expect(local.get(STORED)).toBe("u1");
    expect(local.has("taibled-previous-user")).toBe(false);
  });

  test("is gone after logging out, with nothing left to compare", async () => {
    rememberUser("u1", T0);
    verifiedUserId.set("u1");
    await endOfflineAccess();
    rememberUser("u1", T0);
    local.set(LOGIN_STARTED_KEY, String(T0));
    await forgetAccount();
    expect(lastUser()).toBeNull();
    expect(verifiedUserId.get()).toBeNull();
    expect(deleted).toContain("searchlight-game-revisions-v1");
    expect(local.has(VERIFIED_AT)).toBe(false);
    expect(local.has(LOGIN_STARTED_KEY)).toBe(false);
    expect(offlineAccount(T0)).toBeNull();
  });

  test("lasts a week after /me last verified the account, then ends as with a 401", async () => {
    rememberUser("u1", T0);
    expect(OFFLINE_ACCESS_MS).toBe(7 * DAY);
    expect(offlineAccount(T0 + 6 * DAY)).toBe("u1");
    // Each verification starts the week again.
    rememberUser("u1", T0 + 6 * DAY);
    expect(offlineAccount(T0 + 12 * DAY)).toBe("u1");
    offlineUserId.set("u1");
    expect(offlineAccount(T0 + 13 * DAY + 1)).toBeNull();
    await revisionsDeleted();
    expect([local.get(STORED), local.get(VERIFIED_AT), offlineUserId.get()]).toEqual([
      undefined,
      undefined,
      null,
    ]);
    // Still told apart from the next account.
    expect(lastUser()).toBe("u1");
    // And it stays ended, even back within the week, until verified again.
    expect(offlineAccount(T0 + 12 * DAY)).toBeNull();
    rememberUser("u1", T0 + 14 * DAY);
    expect(offlineAccount(T0 + 14 * DAY)).toBe("u1");
  });

  test("an account stored by an older build gets a week from now", () => {
    local.set(STORED, "u1");
    expect(offlineAccount(T0)).toBe("u1");
    expect(local.get(VERIFIED_AT)).toBe(String(T0));
    // The clock started then, rather than at every check.
    expect(offlineAccount(T0 + 6 * DAY)).toBe("u1");
    expect(offlineAccount(T0 + 7 * DAY)).toBeNull();
  });
});

describe("starting a login", () => {
  test("ends offline play for the stored account until /me verifies one", async () => {
    rememberUser("u1", T0);
    local.set(LOGIN_STARTED_KEY, String(T0));
    // The new player's first /me fails: u1's board isn't theirs to see.
    expect(offlinePlayer(offlineAccount(T0), null)).toBeNull();
    await revisionsDeleted();
    expect(local.get(STORED)).toBeUndefined();
    // u1 is still told apart, so /me for someone else clears u1's session.
    expect(lastUser()).toBe("u1");
    // /me verifies the new account: it may play offline from then on.
    rememberUser("u2", T0);
    expect(local.has(LOGIN_STARTED_KEY)).toBe(false);
    expect(offlineAccount(T0)).toBe("u2");
  });

  // Someone else logged in a day ago and never reached /map online (or
  // cancelled): u1's board still isn't theirs to see.
  test("still counts long after it started, until /me verifies an account", async () => {
    rememberUser("u1", T0);
    local.set(LOGIN_STARTED_KEY, String(T0));
    expect(offlineAccount(T0 + DAY)).toBeNull();
    await revisionsDeleted();
    expect(lastUser()).toBe("u1");
  });

  // The pages' scripts are inline, without imports, so they spell the key
  // out: every login link there must set it.
  test("is marked by every login link in the app", () => {
    const marked: Record<string, [number, number]> = {};
    for (const file of filesUnder(resolve(__dirname, "../src"))) {
      if (!/\.(astro|tsx?)$/.test(file)) continue;
      const source = readFileSync(file, "utf8");
      const count = (text: string) => source.split(text).length - 1;
      const logins = count("/auth/discord/login");
      if (logins === 0) continue;
      const mark = `localStorage.setItem("${LOGIN_STARTED_KEY}", String(Date.now()))`;
      marked[basename(file)] = [logins, count(mark)];
    }
    expect(marked).toEqual({
      "index.astro": [1, 1],
      "join.astro": [1, 1],
      "play.astro": [1, 1],
      "publish.ts": [1, 1],
    });
  });
});

describe("a bad connection that outlasts the week", () => {
  let stop = () => {};
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mockFetch.mockReset();
    mockFetch.mockRejectedValue(new TypeError("Failed to fetch"));
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  // AuthGuard's handlers, as it wires them up, from `now` on.
  async function watch(now: number) {
    rememberUser("u1", T0);
    vi.setSystemTime(now);
    const signedOut = vi.fn(() => void endOfflineAccess());
    stop = watchAuth("/me", {
      signedIn: vi.fn(),
      signedOut,
      unreachable: () => void playOfflineWhileUnreachable(),
    });
    await vi.advanceTimersByTimeAsync(0);
    return signedOut;
  }
  const edit = (n: number) =>
    enqueueEvent({
      sessionId: "s1",
      type: "stroke.create",
      payloadJson: { n },
      clientUuid: `c${n}`,
      clientCreatedAt: n,
    });

  test("doesn't end the offline play already going on this page", async () => {
    await watch(T0 + 7 * DAY - 60_000);
    expect(offlineUserId.get()).toBe("u1");
    edit(1);
    // /me keeps failing, past the week…
    vi.setSystemTime(T0 + 7 * DAY + 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    // …and with a login started in another tab.
    local.set(LOGIN_STARTED_KEY, String(Date.now()));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockFetch.mock.calls.length).toBeGreaterThan(4);

    expect(offlineUserId.get()).toBe("u1");
    edit(2);
    expect(getPendingEvents("s1").map((e) => e.payloadJson)).toEqual([{ n: 1 }, { n: 2 }]);
    expect(local.has("taibled-pending-s1~u1")).toBe(true);
    expect(local.get(STORED)).toBe("u1");
    expect(deleted).toEqual([]);
  });

  test("a page that hasn't started it yet doesn't, past the week", async () => {
    await watch(T0 + 7 * DAY + 1);
    expect(offlineUserId.get()).toBeNull();
    await revisionsDeleted();
  });

  test("a 401 still ends it", async () => {
    mockFetch
      .mockReset()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(new Response(null, { status: 401 }));
    const signedOut = await watch(T0 + DAY);
    expect(offlineUserId.get()).toBe("u1");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(signedOut).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(offlineUserId.get()).toBeNull());
  });
});
