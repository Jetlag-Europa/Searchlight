import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// What Discord says about the user's membership of each server: a member, an
// Error to throw, or (left out) not a member. Reset before every test.
const discordSays = vi.hoisted(() => ({}) as Record<string, { roles: string[] } | Error>);
vi.mock("./discord-client.js", () => ({
  discord: {
    getGuildMember: vi.fn(async (serverId: string) => {
      const answer = discordSays[serverId];
      if (answer instanceof Error) throw answer;
      return answer ? { ...answer, nick: null } : null;
    }),
  },
}));

import { CASUAL_SERVER_ID } from "@searchlight/shared";
import prisma from "./prisma.js";
import { env } from "./env.js";
import { discord } from "./discord-client.js";
import {
  cacheMembership,
  cleanup,
  createServer,
  createUsers,
  grantRole,
  onlyServers,
} from "../test/helpers.js";
import {
  assertServerMembership,
  getListingAccess,
  getUserPermissions,
  getUserRoleIds,
  isMemberOfSomeServer,
  userPassesDiscordRoleGate,
} from "./permissions.js";

const USER_ID = "test-perm-ttl-user";
const SERVER_ID = "test-perm-ttl-server";
const OTHER_SERVER_ID = "test-perm-ttl-server-2";
const ROLE_ID = "test-perm-ttl-listing-role"; // games.create on SERVER_ID
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const getMember = vi.mocked(discord.getGuildMember);
const cache = (isMember: boolean, ageMs: number, roles: string[] = [], serverId = SERVER_ID) =>
  cacheMembership(USER_ID, serverId, { isMember, roles, cachedAt: new Date(Date.now() - ageMs) });
const cachedRow = () =>
  prisma.serverMembershipCache.findUnique({
    where: { userId_serverId: { userId: USER_ID, serverId: SERVER_ID } },
  });
const forbidden = { statusCode: 403 };
const clean = () => cleanup({ users: [USER_ID], servers: [SERVER_ID, OTHER_SERVER_ID] });

describe("permissions", () => {
  beforeAll(async () => {
    await clean();
    await Promise.all([
      createUsers([USER_ID]),
      createServer(SERVER_ID),
      createServer(OTHER_SERVER_ID),
    ]);
    await grantRole(SERVER_ID, ROLE_ID, ["games.create"]);
    // Some ask about every registered server: only this file's are its to ask about.
    onlyServers([SERVER_ID, OTHER_SERVER_ID]);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await clean();
  });

  beforeEach(async () => {
    await prisma.serverMembershipCache.deleteMany({ where: { userId: USER_ID } });
    for (const key of Object.keys(discordSays)) delete discordSays[key];
    getMember.mockClear();
  });

  describe("getUserRoleIds: cached for an hour, a minute when privileged", () => {
    test.each([
      ["a default read serves a 30-minute-old cache", false, 30 * MINUTE, "cached-role"],
      ["a privileged read refetches a 30-minute-old cache", true, 30 * MINUTE, "fresh-role"],
      ["a privileged read still serves a 10-second-old cache", true, 10_000, "cached-role"],
    ])("%s", async (_, privileged, age, role) => {
      await cache(true, age, ["cached-role"]);
      discordSays[SERVER_ID] = { roles: ["fresh-role"] };
      expect(await getUserRoleIds(USER_ID, SERVER_ID, privileged)).toEqual([role]);
      expect(getMember).toHaveBeenCalledTimes(role === "fresh-role" ? 1 : 0);
    });

    test("denies a gated game when Discord role verification fails", async () => {
      await cache(true, 2 * MINUTE, ["stale-role"]);
      discordSays[SERVER_ID] = new Error("Discord unavailable");
      expect(await userPassesDiscordRoleGate(USER_ID, SERVER_ID, "stale-role")).toBe(false);
    });
  });

  describe("assertServerMembership", () => {
    test("rejects a non-member whose role lookup was cached", async () => {
      // GET /servers resolves permissions for every server, caching non-members too.
      expect([...(await getUserPermissions(USER_ID, SERVER_ID))]).toEqual([]);
      await expect(assertServerMembership(USER_ID, SERVER_ID)).rejects.toMatchObject(forbidden);
    });

    test("accepts a member cached half an hour ago without calling Discord", async () => {
      await cache(true, 30 * MINUTE);
      await assertServerMembership(USER_ID, SERVER_ID);
      expect(getMember).not.toHaveBeenCalled();
    });

    test("re-checks a membership cached longer than an hour ago", async () => {
      await cache(true, 2 * HOUR);
      await expect(assertServerMembership(USER_ID, SERVER_ID)).rejects.toMatchObject(forbidden);
      expect(getMember).toHaveBeenCalledOnce();
    });

    test("re-checks a cached non-member after a minute, so joining takes effect", async () => {
      await expect(assertServerMembership(USER_ID, SERVER_ID)).rejects.toMatchObject(forbidden);
      await cache(false, 2 * MINUTE);
      discordSays[SERVER_ID] = { roles: [] };
      await assertServerMembership(USER_ID, SERVER_ID);
      expect(getMember).toHaveBeenCalledTimes(2);
    });
  });

  describe("isMemberOfSomeServer", () => {
    test("asks a server the cache says they're in first, without calling Discord", async () => {
      await cache(true, 30 * MINUTE, [], OTHER_SERVER_ID);
      expect(await isMemberOfSomeServer(USER_ID)).toBe(true);
      expect(getMember).not.toHaveBeenCalled();
    });

    test("re-checks a membership cached over an hour ago: someone who left is no member", async () => {
      await cache(true, 2 * HOUR);
      await cache(false, 10_000, [], OTHER_SERVER_ID);
      expect(await isMemberOfSomeServer(USER_ID)).toBe(false);
      expect(getMember).toHaveBeenCalledOnce();
    });

    test("asks Discord about servers never checked; a failed lookup doesn't matter once another says yes", async () => {
      discordSays[OTHER_SERVER_ID] = { roles: [] };
      expect(await isMemberOfSomeServer(USER_ID)).toBe(true);
      await prisma.serverMembershipCache.deleteMany({ where: { userId: USER_ID } });
      discordSays[SERVER_ID] = new Error("Discord unavailable");
      expect(await isMemberOfSomeServer(USER_ID)).toBe(true);
    });

    test("throws when a lookup failed and no server said yes", async () => {
      await cache(false, 10_000, [], OTHER_SERVER_ID);
      discordSays[SERVER_ID] = new Error("Discord unavailable");
      await expect(isMemberOfSomeServer(USER_ID)).rejects.toThrow("Discord unavailable");
    });

    test("global admins count as members without a lookup", async () => {
      const previousAdmins = env.ADMIN_DISCORD_IDS;
      env.ADMIN_DISCORD_IDS = USER_ID;
      const isMember = await isMemberOfSomeServer(USER_ID);
      env.ADMIN_DISCORD_IDS = previousAdmins;
      expect(isMember).toBe(true);
      expect(getMember).not.toHaveBeenCalled();
    });

    test("gives games.create on Casual Games to members of some server only", async () => {
      await cache(true, 10_000);
      const casual = () => getUserPermissions(USER_ID, CASUAL_SERVER_ID, true);
      expect([...(await casual())]).toEqual(["games.create"]);
      await cache(false, 10_000);
      await cache(false, 10_000, [], OTHER_SERVER_ID);
      expect(await casual()).toEqual(new Set());
    });

    test("the listing gives games.create on Casual Games when told they're in a server", async () => {
      expect(await getListingAccess(USER_ID, CASUAL_SERVER_ID, false, undefined, true)).toEqual({
        isMember: true,
        permissions: new Set(["games.create"]),
      });
      expect(await getListingAccess(USER_ID, CASUAL_SERVER_ID, false)).toEqual({
        isMember: true,
        permissions: new Set(),
      });
      expect(getMember).not.toHaveBeenCalled();
    });
  });

  describe("getListingAccess: answers from the cache, refreshes in the background", () => {
    const member = { isMember: true, permissions: new Set(["games.create"]) };

    test("asks Discord about a server it has never checked", async () => {
      discordSays[SERVER_ID] = { roles: [ROLE_ID] };
      expect(await getListingAccess(USER_ID, SERVER_ID, false)).toEqual(member);
      expect(getMember).toHaveBeenCalledOnce();
    });

    test("serves a membership cached over an hour ago, then refreshes it", async () => {
      await cache(true, 2 * HOUR, [ROLE_ID]);
      discordSays[SERVER_ID] = { roles: [] };
      expect(await getListingAccess(USER_ID, SERVER_ID, false)).toEqual(member);
      await vi.waitFor(async () => expect((await cachedRow())?.roles).toEqual([]));
      expect(getMember).toHaveBeenCalledOnce();
    });

    test("serves a non-member cached hours ago, refreshing it in the background only after 12 hours", async () => {
      discordSays[SERVER_ID] = { roles: [] };
      await cache(false, 6 * HOUR);
      expect(await getListingAccess(USER_ID, SERVER_ID, false)).toMatchObject({ isMember: false });
      expect(getMember).not.toHaveBeenCalled();

      await cache(false, 13 * HOUR);
      expect(await getListingAccess(USER_ID, SERVER_ID, false)).toMatchObject({ isMember: false });
      await vi.waitFor(async () => expect((await cachedRow())?.isMember).toBe(true), {
        interval: 10,
      });
      expect(getMember).toHaveBeenCalledOnce();
    });

    test.each([
      ["waits for a fresh answer about a non-member cached over a minute ago", 2 * MINUTE, true],
      ["doesn't ask again about a non-member checked within the minute", 10_000, false],
    ])("recheck %s", async (_, age, isMember) => {
      discordSays[SERVER_ID] = { roles: [] };
      await cache(false, age);
      expect(await getListingAccess(USER_ID, SERVER_ID, true)).toMatchObject({ isMember });
      expect(getMember).toHaveBeenCalledTimes(isMember ? 1 : 0);
    });

    test("overlapping lookups of the same membership share one Discord call", async () => {
      let answer!: (member: { roles: string[]; nick: null }) => void;
      getMember.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)) as never);
      const lookups = Promise.all([
        assertServerMembership(USER_ID, SERVER_ID),
        getListingAccess(USER_ID, SERVER_ID, false),
        getUserRoleIds(USER_ID, SERVER_ID, true),
      ]);
      // Give the other two time to read the cache and join the lookup.
      await vi.waitFor(() => expect(getMember).toHaveBeenCalled(), { interval: 10 });
      await new Promise((resolve) => setTimeout(resolve, 50));
      answer({ roles: [ROLE_ID], nick: null });
      const [, access, roles] = await lookups;
      expect(access.isMember).toBe(true);
      expect(roles).toEqual([ROLE_ID]);
      expect(getMember).toHaveBeenCalledOnce();
    });
  });
});
