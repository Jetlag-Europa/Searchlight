import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// Discord answers membership lookups for this file's servers: the user is in
// those listed in `discordSays.memberOf` (null: Discord can't be reached).
// GET /servers lists every server, so other test files' servers fail the
// lookup: a cached membership on one would stop that file deleting it.
const discordSays = vi.hoisted(() => ({ memberOf: null as string[] | null }));
vi.mock("../lib/discord-client.js", () => ({
  discord: {
    getGuildMember: vi.fn(async (serverId: string) => {
      if (!serverId.startsWith("test-servers-") || !discordSays.memberOf) {
        throw new Error("Not this file's server, or Discord is down");
      }
      return discordSays.memberOf.includes(serverId) ? { roles: [], nick: null } : null;
    }),
  },
}));

import type { FastifyInstance } from "fastify";
import { CASUAL_SERVER_ID } from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { discord } from "../lib/discord-client.js";
import {
  buildApp,
  cleanup,
  createGame,
  createServer,
  createSession,
  signIn,
} from "../test/helpers.js";
import { serverRoutes } from "./servers.js";

const getGuildMember = vi.mocked(discord.getGuildMember);
const USER_ID = "test-servers-user";
const MEMBER_SERVER_ID = "test-servers-member";
const OTHER_SERVER_ID = "test-servers-other";
const SESSION_SERVER_ID = "test-servers-session";
const SERVERS = [MEMBER_SERVER_ID, OTHER_SERVER_ID, SESSION_SERVER_ID];
const CASUAL_GAME_ID = "test-servers-casual-game";
const clean = () => cleanup({ users: [USER_ID], servers: SERVERS, games: { id: CASUAL_GAME_ID } });

describe("GET /servers", () => {
  let app: FastifyInstance;
  let as: (userId: string) => { cookie: string };

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/servers": serverRoutes });
    as = await signIn(app, [USER_ID]);
    await createServer(CASUAL_SERVER_ID, "Casual Games");
    for (const id of SERVERS) await createServer(id);
    // A session on a server the user isn't in, as started from a game link.
    const game = await createGame({ serverId: SESSION_SERVER_ID, gameKey: "test-servers-game" });
    await createSession(game, USER_ID);
  });

  // Nothing cached: the first load asks Discord.
  beforeEach(async () => {
    discordSays.memberOf = [MEMBER_SERVER_ID];
    getGuildMember.mockClear();
    await prisma.serverMembershipCache.deleteMany({ where: { userId: USER_ID } });
  });

  afterAll(async () => {
    await app?.close();
    await clean();
  });

  async function listServers(query = "") {
    const res = await app.inject({ url: `/servers${query}`, headers: as(USER_ID) });
    expect(res.statusCode).toBe(200);
    return res.json().servers as { id: string; isMember: boolean }[];
  }
  const listIds = async (query = "") => (await listServers(query)).map((s) => s.id);
  const lookedUp = (serverId: string) => getGuildMember.mock.calls.some(([id]) => id === serverId);

  test("lists the user's servers, those with their sessions as a non-member, and Casual Games last with games.create", async () => {
    const servers = await listServers();
    expect(servers.at(-1)).toEqual({
      id: CASUAL_SERVER_ID,
      name: "Casual Games",
      iconUrl: null,
      permissions: ["games.create"],
      isMember: true,
      hasSessions: false,
      hasOwnGames: false,
    });
    expect(servers.find((s) => s.id === MEMBER_SERVER_ID)).toMatchObject({
      isMember: true,
      hasSessions: false,
    });
    expect(servers.find((s) => s.id === SESSION_SERVER_ID)).toMatchObject({
      isMember: false,
      permissions: [],
      hasSessions: true,
    });
    expect(servers.map((s) => s.id)).not.toContain(OTHER_SERVER_ID);
    // It has no guild to look up.
    expect(lookedUp(CASUAL_SERVER_ID)).toBe(false);
  });

  test("leaves out Casual Games for someone in no server without sessions or games there", async () => {
    discordSays.memberOf = [];
    const ids = await listIds();
    expect(ids).toContain(SESSION_SERVER_ID);
    expect(ids).not.toContain(CASUAL_SERVER_ID);
  });

  test("lists Casual Games for the creator of a game there who left every server, unless it was deleted", async () => {
    discordSays.memberOf = [];
    await prisma.game.create({
      data: {
        id: CASUAL_GAME_ID,
        serverId: CASUAL_SERVER_ID,
        name: "Own Casual Game",
        gameKey: CASUAL_GAME_ID,
        ownerScope: USER_ID,
        createdById: USER_ID,
        unlisted: true,
        archivedAt: new Date(),
      },
    });
    try {
      expect(await listIds()).not.toContain(CASUAL_SERVER_ID);
      await prisma.game.update({ where: { id: CASUAL_GAME_ID }, data: { archivedAt: null } });
      const casual = (await listServers()).find((s) => s.id === CASUAL_SERVER_ID);
      expect(casual).toMatchObject({ permissions: [], isMember: true, hasOwnGames: true });
    } finally {
      await prisma.game.delete({ where: { id: CASUAL_GAME_ID } });
    }
  });

  test("keeps a server with the user's sessions listed when Discord can't be reached", async () => {
    discordSays.memberOf = null;
    const ids = await listIds();
    expect(ids).toContain(SESSION_SERVER_ID);
    expect(ids).not.toContain(MEMBER_SERVER_ID);
    expect(ids).not.toContain(OTHER_SERVER_ID);
  });

  test("recheck=true lists a server the user joined since it was last checked", async () => {
    await listServers();
    await prisma.serverMembershipCache.updateMany({
      where: { userId: USER_ID },
      data: { cachedAt: new Date(Date.now() - 2 * 60 * 1000) },
    });
    discordSays.memberOf = SERVERS;
    getGuildMember.mockClear();

    expect(await listIds()).not.toContain(OTHER_SERVER_ID);
    expect(lookedUp(OTHER_SERVER_ID)).toBe(false);

    expect(await listIds("?recheck=true")).toContain(OTHER_SERVER_ID);
    // Only the servers the user wasn't in: the member server is still cached.
    expect(lookedUp(MEMBER_SERVER_ID)).toBe(false);
    expect(getGuildMember).toHaveBeenCalledWith(OTHER_SERVER_ID, USER_ID, expect.anything());
  });
});
