import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import {
  brotliCompressSync,
  brotliDecompressSync,
  constants as zlibConstants,
  gunzipSync,
  gzipSync,
} from "node:zlib";

vi.mock("../lib/discord-client.js", () => ({
  discord: {
    getGuildMember: vi.fn().mockResolvedValue(null),
  },
}));
import fastifyCookie from "@fastify/cookie";
import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import prisma from "../lib/prisma.js";
import { discord } from "../lib/discord-client.js";
import { registerCompression } from "../lib/compression.js";
import { clearCompressedRevisions, revisionsCompressed } from "../lib/revision-encodings.js";
import { gameImportRoutes } from "./game-imports.js";
import { sessionRoutes } from "./sessions.js";
import { linkRoutes } from "./links.js";

const BROTLI_MAX = {
  params: { [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY },
};

// ── Test Constants & IDs ───────────────────────────────────────────────────

const TEST_SERVER_A = "test-server-imports-a";
const TEST_SERVER_B = "test-server-imports-b";
const ROLE_GATE_ID = "test-role-gate-123";
const ROLE_GAME_CREATOR_ID = "test-role-game-creator";

const USER_MEMBER = "test-user-imports-member";
const USER_NO_ROLE = "test-user-imports-norole";
const USER_NONMEMBER = "test-user-imports-nonmember";
const USER_CREATOR = "test-user-imports-creator";

const AUTH_MEMBER = "test-auth-imports-member";
const AUTH_NO_ROLE = "test-auth-imports-norole";
const AUTH_NONMEMBER = "test-auth-imports-nonmember";
const AUTH_CREATOR = "test-auth-imports-creator";

const GAME_A_KEY = "test-game-imports-a";
const GAME_NO_DEF_KEY = "test-game-imports-nodef";
const GAME_UNICODE_KEY = "test-game-imports-東京";
const GAME_OWNER_KEY = "test-game-imports-owner";
const GAME_LARGE_KEY = "test-game-imports-large";
const GAME_MISSING_KEY = "test-game-imports-missing";

const FIXTURE_USERS = [USER_MEMBER, USER_NO_ROLE, USER_NONMEMBER, USER_CREATOR];
const FIXTURE_AUTHS = [AUTH_MEMBER, AUTH_NO_ROLE, AUTH_NONMEMBER, AUTH_CREATOR];
const FIXTURE_GAMES = [
  GAME_A_KEY,
  GAME_NO_DEF_KEY,
  GAME_UNICODE_KEY,
  GAME_OWNER_KEY,
  GAME_LARGE_KEY,
  GAME_MISSING_KEY,
];
const FIXTURE_SERVERS = [TEST_SERVER_A, TEST_SERVER_B];

async function buildTestApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>();
  await app.register(fastifyCookie, {
    secret: process.env["SESSION_COOKIE_SECRET"] ?? "test-secret-at-least-32-chars-long",
  });
  await registerCompression(app);
  await app.register(gameImportRoutes, { prefix: "/games" });
  await app.register(sessionRoutes, { prefix: "/sessions" });
  await app.register(linkRoutes, { prefix: "/links" });
  await app.ready();
  return app;
}

function signedCookie(app: FastifyInstance, sessionToken: string): string {
  return `session=${app.signCookie(sessionToken)}`;
}

function importableDefinition(serverId: string) {
  return {
    id: "test-game-imports-new",
    name: "Imported Game",
    serverId,
    map: {
      center: [0.5, 0.5],
      playArea: {
        type: "FeatureCollection",
        features: [
          {
            type: "Feature",
            geometry: {
              type: "Polygon",
              coordinates: [
                [
                  [0, 0],
                  [1, 0],
                  [1, 1],
                  [0, 1],
                  [0, 0],
                ],
              ],
            },
          },
        ],
      },
    },
    hidingZones: {
      features: {
        type: "FeatureCollection",
        features: [
          { type: "Feature", geometry: { type: "Point", coordinates: [0.5, 0.5] } } as object,
        ],
      },
    },
  };
}

async function cleanupFixtures(): Promise<void> {
  await prisma.serverMembershipCache.deleteMany({
    where: { userId: { in: FIXTURE_USERS } },
  });
  await prisma.authSession.deleteMany({
    where: { id: { in: FIXTURE_AUTHS } },
  });
  await prisma.sessionQuestion.deleteMany({
    where: { session: { creatorId: { in: FIXTURE_USERS } } },
  });

  const fixtureSessions = await prisma.gameSession.findMany({
    where: { creatorId: { in: FIXTURE_USERS } },
    select: { id: true },
  });
  const fixtureSessionIds = fixtureSessions.map((s) => s.id);

  if (fixtureSessionIds.length > 0) {
    await prisma.linkSnapshot.deleteMany({
      where: { link: { sessionId: { in: fixtureSessionIds } } },
    });
  }

  await prisma.sessionLink.deleteMany({
    where: { createdById: { in: FIXTURE_USERS } },
  });
  await prisma.sessionParticipant.deleteMany({
    where: { userId: { in: FIXTURE_USERS } },
  });
  await prisma.gameSession.deleteMany({
    where: { creatorId: { in: FIXTURE_USERS } },
  });
  await prisma.gameRevision.deleteMany({
    where: { game: { gameKey: { in: FIXTURE_GAMES } } },
  });
  await prisma.game.deleteMany({
    where: { gameKey: { in: FIXTURE_GAMES } },
  });
  await prisma.rolePermission.deleteMany({
    where: { serverId: { in: FIXTURE_SERVERS } },
  });
  await prisma.server.deleteMany({
    where: { id: { in: FIXTURE_SERVERS } },
  });
  await prisma.user.deleteMany({
    where: { discordId: { in: FIXTURE_USERS } },
  });
}

describe("Game Definition Access & Revision Security", () => {
  let app: FastifyInstance;
  let gameAId: string;
  let gameARev1Id: string;
  let gameARev2Id: string;
  let gameNoDefId: string;
  let sharedSessionId: string;

  beforeAll(async () => {
    app = await buildTestApp();

    // Clean previous test fixtures with strictly scoped IDs
    await cleanupFixtures();
    // Imports ask about every registered server (isMemberOfSomeServer): only
    // this file's are its to cache memberships on.
    const findServers = prisma.server.findMany.bind(prisma.server);
    vi.spyOn(prisma.server, "findMany").mockImplementation(((args: { where?: object }) =>
      findServers({
        ...args,
        where: { AND: [args?.where ?? {}, { id: { in: FIXTURE_SERVERS } }] },
      })) as never);

    // Create servers
    await prisma.server.createMany({
      data: [
        { id: TEST_SERVER_A, name: "Test Server A" },
        { id: TEST_SERVER_B, name: "Test Server B" },
      ],
    });

    // Create users & auth sessions
    await prisma.user.createMany({
      data: [
        {
          discordId: USER_MEMBER,
          username: "member",
          displayName: "Server Member",
          avatarUrl: "https://example.com/avatar1.png",
          discordAccessToken: "tok1",
          discordRefreshToken: "ref1",
          discordTokenExpiresAt: new Date(Date.now() + 86_400_000),
        },
        {
          discordId: USER_NO_ROLE,
          username: "norole",
          displayName: "Member Without Role",
          avatarUrl: "https://example.com/avatar4.png",
          discordAccessToken: "tok4",
          discordRefreshToken: "ref4",
          discordTokenExpiresAt: new Date(Date.now() + 86_400_000),
        },
        {
          discordId: USER_NONMEMBER,
          username: "nonmember",
          displayName: "External User",
          avatarUrl: "https://example.com/avatar2.png",
          discordAccessToken: "tok2",
          discordRefreshToken: "ref2",
          discordTokenExpiresAt: new Date(Date.now() + 86_400_000),
        },
        {
          discordId: USER_CREATOR,
          username: "creator",
          displayName: "Game Creator",
          avatarUrl: "https://example.com/avatar3.png",
          discordAccessToken: "tok3",
          discordRefreshToken: "ref3",
          discordTokenExpiresAt: new Date(Date.now() + 86_400_000),
        },
      ],
    });

    await prisma.authSession.createMany({
      data: [
        { id: AUTH_MEMBER, userId: USER_MEMBER, expiresAt: new Date(Date.now() + 86_400_000) },
        { id: AUTH_NO_ROLE, userId: USER_NO_ROLE, expiresAt: new Date(Date.now() + 86_400_000) },
        {
          id: AUTH_NONMEMBER,
          userId: USER_NONMEMBER,
          expiresAt: new Date(Date.now() + 86_400_000),
        },
        { id: AUTH_CREATOR, userId: USER_CREATOR, expiresAt: new Date(Date.now() + 86_400_000) },
      ],
    });

    // Seed server membership cache for TEST_SERVER_A
    await prisma.serverMembershipCache.createMany({
      data: [
        {
          userId: USER_MEMBER,
          serverId: TEST_SERVER_A,
          isMember: true,
          roles: [ROLE_GATE_ID],
          cachedAt: new Date(),
        },
        {
          userId: USER_NO_ROLE,
          serverId: TEST_SERVER_A,
          isMember: true,
          roles: [], // In server, but lacks the role gate
          cachedAt: new Date(),
        },
        {
          userId: USER_CREATOR,
          serverId: TEST_SERVER_A,
          isMember: true,
          roles: [ROLE_GAME_CREATOR_ID],
          cachedAt: new Date(),
        },
      ],
    });
    await prisma.rolePermission.create({
      data: {
        serverId: TEST_SERVER_A,
        discordRoleId: ROLE_GAME_CREATOR_ID,
        permission: "games.create",
      },
    });

    // Create Game A with 2 revisions: R1 (role-gated) and R2 (current, role-gated)
    const gameA = await prisma.game.create({
      data: {
        gameKey: GAME_A_KEY,
        serverId: TEST_SERVER_A,
        name: "Test Game A",
        size: "medium",
      },
    });
    gameAId = gameA.id;

    const rev1 = await prisma.gameRevision.create({
      data: {
        gameId: gameA.id,
        revision: 1,
        checksum: "test-rev1-checksum",
        definition: {
          id: GAME_A_KEY,
          name: "Test Game A",
          serverId: TEST_SERVER_A,
          visibility: {
            kind: "discord-role",
            guildId: TEST_SERVER_A,
            roleId: ROLE_GATE_ID,
          },
        },
      },
    });
    gameARev1Id = rev1.id;

    const rev2 = await prisma.gameRevision.create({
      data: {
        gameId: gameA.id,
        revision: 2,
        checksum: "test-rev2-checksum",
        definition: {
          id: GAME_A_KEY,
          name: "Test Game A v2",
          serverId: TEST_SERVER_A,
          visibility: {
            kind: "discord-role",
            guildId: TEST_SERVER_A,
            roleId: ROLE_GATE_ID,
          },
        },
      },
    });
    gameARev2Id = rev2.id;

    await prisma.game.update({
      where: { id: gameA.id },
      data: { currentRevisionId: rev2.id },
    });

    // Create a revisionless game (no DB definition)
    const gameNoDef = await prisma.game.create({
      data: {
        gameKey: GAME_NO_DEF_KEY,
        serverId: TEST_SERVER_A,
        name: "Game Without Definition",
        size: "medium",
      },
    });
    gameNoDefId = gameNoDef.id;

    // Create a shared session where USER_NONMEMBER is a participant
    const session = await prisma.gameSession.create({
      data: {
        gameId: gameA.id,
        serverId: TEST_SERVER_A,
        creatorId: USER_CREATOR,
        name: "Shared Session",
        visibility: "shared",
        gameRevisionId: rev1.id,
      },
    });
    sharedSessionId = session.id;

    await prisma.sessionParticipant.create({
      data: {
        sessionId: session.id,
        userId: USER_NONMEMBER,
        role: "member",
        acceptedAt: new Date(),
      },
    });
  });

  afterAll(async () => {
    await cleanupFixtures();
    await app.close();
  });

  describe("POST /games/import authentication and limits", () => {
    test("accepts bodies larger than Fastify's 1 MiB default", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { "content-type": "application/json" },
        payload: JSON.stringify({ padding: "x".repeat(8 * 1024 * 1024) }),
      });
      // Reaches the auth check instead of being rejected as 413 by the body parser.
      expect(res.statusCode).toBe(401);
    });

    test("authenticates before parsing the body", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { "content-type": "application/json" },
        payload: "{ not json",
      });
      expect(res.statusCode).toBe(401);
    });

    test("rejects users who aren't in any server before parsing the body", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { cookie: signedCookie(app, AUTH_NONMEMBER), "content-type": "application/json" },
        payload: "{ not json",
      });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({
        code: "FORBIDDEN",
        message: "To upload games, join one of the JetLag Discord servers that use Searchlight.",
      });
    });

    test("parses the body of a user who can import on some server", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { cookie: signedCookie(app, AUTH_CREATOR), "content-type": "application/json" },
        payload: "{ not json",
      });
      expect(res.statusCode).toBe(400);
    });

    test("refuses a body over 10 MiB with 413", async () => {
      const post = (bytes: number) =>
        app.inject({
          method: "POST",
          url: "/games/import?dryRun=true",
          headers: { cookie: signedCookie(app, AUTH_CREATOR), "content-type": "application/json" },
          // `{"padding":""}` is 14 bytes.
          payload: JSON.stringify({ padding: "x".repeat(bytes - 14) }),
        });
      expect((await post(10 * 1024 * 1024)).statusCode).toBe(400);
      expect((await post(10 * 1024 * 1024 + 1)).statusCode).toBe(413);
    });

    test("rejects callers without import permission on the target server before validating", async () => {
      // USER_CREATOR may import on server A only.
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { cookie: signedCookie(app, AUTH_CREATOR) },
        payload: { ...importableDefinition(TEST_SERVER_B), map: "invalid" },
      });
      expect(res.statusCode).toBe(403);
      expect(res.json().errors).toBeUndefined();
    });

    test("caps the validation errors it returns", async () => {
      const def = importableDefinition(TEST_SERVER_A);
      const openRing = {
        type: "Polygon",
        coordinates: [
          [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 1],
          ],
        ],
      };
      def.hidingZones.features.features = Array.from({ length: 150 }, () => ({
        type: "Feature",
        geometry: openRing,
      }));
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { cookie: signedCookie(app, AUTH_CREATOR) },
        payload: def,
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().errors).toHaveLength(100);
      expect(res.json().message).toMatch(/150 error/);
    });

    test("reports an unregistered target server as SERVER_NOT_FOUND, not a server error", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { cookie: signedCookie(app, AUTH_CREATOR) },
        payload: importableDefinition("unregistered-server-id"),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json().errors[0].code).toBe("SERVER_NOT_FOUND");
    });

    test("lets a member of some server import to Casual Games, without looking up its id", async () => {
      await prisma.server.createMany({
        data: [{ id: "home-games", name: "Casual Games" }],
        skipDuplicates: true,
      });
      const getGuildMember = discord.getGuildMember as unknown as ReturnType<typeof vi.fn>;
      getGuildMember.mockClear();

      const res = await app.inject({
        method: "POST",
        url: "/games/import?dryRun=true",
        headers: { cookie: signedCookie(app, AUTH_NO_ROLE) },
        payload: importableDefinition("home-games"),
      });
      expect(res.statusCode).toBe(201);
      // The virtual server's id is no Discord guild id.
      expect(getGuildMember).not.toHaveBeenCalledWith(
        "home-games",
        expect.anything(),
        expect.anything(),
      );
      getGuildMember.mockReset();
      getGuildMember.mockResolvedValue(null);
    });

    test("only accepts a boolean true for body allowUpdate", async () => {
      const grant = await prisma.rolePermission.create({
        data: {
          serverId: TEST_SERVER_A,
          discordRoleId: ROLE_GAME_CREATOR_ID,
          permission: "games.edit",
        },
      });
      const def = { ...importableDefinition(TEST_SERVER_A), id: GAME_A_KEY };
      try {
        for (const allowUpdate of ["false", 1]) {
          const res = await app.inject({
            method: "POST",
            url: "/games/import?dryRun=true",
            headers: { cookie: signedCookie(app, AUTH_CREATOR) },
            payload: { game: def, allowUpdate },
          });
          expect(res.statusCode, `allowUpdate=${JSON.stringify(allowUpdate)}`).toBe(409);
          expect(res.json().code).toBe("GAME_EXISTS");
        }

        const allowed = await app.inject({
          method: "POST",
          url: "/games/import?dryRun=true",
          headers: { cookie: signedCookie(app, AUTH_CREATOR) },
          payload: { game: def, allowUpdate: true },
        });
        expect(allowed.statusCode, allowed.body).toBe(200);
        expect(allowed.json().status).toBe("updated");
      } finally {
        await prisma.rolePermission.delete({ where: { id: grant.id } });
      }
    });

    test("returns 409 GAME_CHANGED when expectedCurrentRevisionId targets a missing game", async () => {
      const def = { ...importableDefinition(TEST_SERVER_A), id: GAME_MISSING_KEY };
      for (const url of [
        "/games/import?dryRun=true&expectedCurrentRevisionId=rev-gone",
        "/games/import?expectedCurrentRevisionId=rev-gone",
      ]) {
        const res = await app.inject({
          method: "POST",
          url,
          headers: { cookie: signedCookie(app, AUTH_CREATOR) },
          payload: def,
        });
        expect(res.statusCode, url).toBe(409);
        expect(res.json().code).toBe("GAME_CHANGED");
      }
      expect(await prisma.game.findFirst({ where: { gameKey: GAME_MISSING_KEY } })).toBeNull();
    });
  });

  // ── 1. Definition Access Checks (Review Item 1) ───────────────────────────

  describe("Item 1: Definition access checks & shared-session legitimacy", () => {
    test("GET /games/:gameId/export returns 401 when anonymous", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export`,
      });
      expect(res.statusCode).toBe(401);
    });

    test("GET /games/:gameId/export returns 403 for non-member without sessionId", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export`,
        headers: {
          cookie: signedCookie(app, AUTH_NONMEMBER),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/:gameId/export returns 403 for non-member with invalid sessionId", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export?sessionId=invalid-session-id`,
        headers: {
          cookie: signedCookie(app, AUTH_NONMEMBER),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/:gameId/export returns 403 for server member lacking required Discord role", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export`,
        headers: {
          cookie: signedCookie(app, AUTH_NO_ROLE),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/:gameId/export returns 200 for authorized server member with role", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.id).toBe(GAME_A_KEY);
    });

    test("GET /games/:gameId/export returns 304 for a matching strong or proxy-weakened ETag", async () => {
      const cookie = signedCookie(app, AUTH_MEMBER);
      const first = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export`,
        headers: { cookie },
      });
      const etag = first.headers.etag as string;
      expect(etag).toMatch(/^".+"$/);

      for (const ifNoneMatch of [etag, `W/${etag}`, `"other", W/${etag}`]) {
        const res = await app.inject({
          method: "GET",
          url: `/games/${gameAId}/export`,
          headers: { cookie, "if-none-match": ifNoneMatch },
        });
        expect(res.statusCode).toBe(304);
      }
    });

    test("GET /games/:gameId/export returns 403 for external user even with a valid shared sessionId", async () => {
      // A session shares only its pinned revision, never the current export.
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/export?sessionId=${sharedSessionId}`,
        headers: {
          cookie: signedCookie(app, AUTH_NONMEMBER),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/:gameId/revisions/:revision returns 401 for anonymous caller", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/1`,
      });
      expect(res.statusCode).toBe(401);
    });

    test("GET /games/:gameId/revisions/:revision returns 403 for member lacking required Discord role", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/1`,
        headers: {
          cookie: signedCookie(app, AUTH_NO_ROLE),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/:gameId/revisions/:revision returns 403 for non-member without sessionId", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/1`,
        headers: {
          cookie: signedCookie(app, AUTH_NONMEMBER),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/:gameId/revisions/:revision returns revision by integer number for authorized member", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/1`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.name).toBe("Test Game A");
    });

    test("GET /games/:gameId/revisions/:revision returns 404 for a revision number too large for the column", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/2147483648`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(res.statusCode).toBe(404);
    });

    test("GET /games/:gameId/revisions/:revision returns revision by revision UUID for authorized member", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/${gameARev1Id}`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.name).toBe("Test Game A");
    });

    test("GET /games/:gameId/revisions/:revision returns 200 for external user via sessionId query", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameAId}/revisions/${gameARev1Id}?sessionId=${sharedSessionId}`,
        headers: {
          cookie: signedCookie(app, AUTH_NONMEMBER),
        },
      });
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.name).toBe("Test Game A");
    });

    test("a revision deleted while it is being read is not found, not an empty 200", async () => {
      const findRevision = prisma.gameRevision.findUnique.bind(prisma.gameRevision);
      // Gone between the lookup and the definition's load, as by a prune.
      const spy = vi
        .spyOn(prisma.gameRevision, "findUnique")
        .mockImplementation(((args: { select?: { definition?: boolean } }) =>
          args.select?.definition ? Promise.resolve(null) : findRevision(args as never)) as never);
      try {
        for (const url of [`/games/revisions/${gameARev2Id}`, `/games/${gameAId}/revisions/2`]) {
          const res = await app.inject({
            method: "GET",
            url,
            headers: { cookie: signedCookie(app, AUTH_MEMBER) },
          });
          expect(res.statusCode, url).toBe(404);
        }
      } finally {
        spy.mockRestore();
      }
    });

    test("GET /games/revisions/:revisionId returns 401 for anonymous caller", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/revisions/${gameARev2Id}`,
      });
      expect(res.statusCode).toBe(401);
    });

    test("GET /games/revisions/:revisionId returns 403 for member lacking required Discord role", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/revisions/${gameARev2Id}`,
        headers: {
          cookie: signedCookie(app, AUTH_NO_ROLE),
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("GET /games/revisions/:revisionId returns revision directly by UUID for authorized member", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/revisions/${gameARev2Id}`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.name).toBe("Test Game A v2");
    });

    test("GET /games/revisions/:revisionId returns revision directly by UUID for external user via sessionId query", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/revisions/${gameARev1Id}?sessionId=${sharedSessionId}`,
        headers: {
          cookie: signedCookie(app, AUTH_NONMEMBER),
        },
      });
      expect(res.statusCode).toBe(200);
      const data = JSON.parse(res.body);
      expect(data.name).toBe("Test Game A");
    });

    test("a sessionId does not grant revisions other than the one the session is pinned to", async () => {
      // sharedSessionId is pinned to rev1; rev2 is the game's current revision.
      for (const url of [
        `/games/revisions/${gameARev2Id}?sessionId=${sharedSessionId}`,
        `/games/${gameAId}/revisions/2?sessionId=${sharedSessionId}`,
        `/games/${gameAId}/revisions/${gameARev2Id}?sessionId=${sharedSessionId}`,
      ]) {
        const res = await app.inject({
          method: "GET",
          url,
          headers: { cookie: signedCookie(app, AUTH_NONMEMBER) },
        });
        expect(res.statusCode, url).toBe(403);
      }
    });
  });

  describe("Game lookup and export file names", () => {
    async function createGame(data: { id?: string; gameKey: string; name: string }) {
      const game = await prisma.game.create({
        data: { ...data, serverId: TEST_SERVER_A, size: "medium" },
      });
      const rev = await prisma.gameRevision.create({
        data: {
          gameId: game.id,
          revision: 1,
          checksum: `checksum-${encodeURIComponent(data.gameKey)}`,
          definition: { id: data.gameKey, name: data.name, serverId: TEST_SERVER_A },
        },
      });
      await prisma.game.update({ where: { id: game.id }, data: { currentRevisionId: rev.id } });
      return game;
    }

    test("export names a non-ASCII game key with an RFC 5987 file name", async () => {
      const game = await createGame({ gameKey: GAME_UNICODE_KEY, name: "Tokyo" });
      const res = await app.inject({
        method: "GET",
        url: `/games/${game.id}/export`,
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["content-disposition"]).toContain(
        `filename*=UTF-8''${encodeURIComponent(GAME_UNICODE_KEY)}.game.json`,
      );
    });

    test("a game's key doesn't address it", async () => {
      const game = await createGame({ gameKey: GAME_OWNER_KEY, name: "Owner" });
      const cookie = signedCookie(app, AUTH_MEMBER);

      const byKey = await app.inject({
        method: "GET",
        url: `/games/${GAME_OWNER_KEY}/revisions/1`,
        headers: { cookie },
      });
      expect(byKey.statusCode).toBe(404);
      const session = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie },
        payload: { gameId: GAME_OWNER_KEY, name: "By key" },
      });
      expect(session.statusCode).toBe(404);

      const res = await app.inject({
        method: "GET",
        url: `/games/${game.id}/export`,
        headers: { cookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().name).toBe("Owner");
    });
  });

  describe("Export by the file's id, for the previous web build", () => {
    const exportByKey = (key: string) =>
      app.inject({
        method: "GET",
        url: `/games/${encodeURIComponent(key)}/export`,
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
      });

    test("works while the id names one game, and not once two games share it", async () => {
      const one = await exportByKey(GAME_A_KEY);
      expect(one.statusCode, one.body).toBe(200);
      expect(one.headers["content-disposition"]).toContain(`${GAME_A_KEY}.game.json`);

      const twin = await prisma.game.create({
        data: { gameKey: GAME_A_KEY, serverId: TEST_SERVER_B, name: "Twin", size: "medium" },
      });
      try {
        expect((await exportByKey(GAME_A_KEY)).statusCode).toBe(404);
      } finally {
        await prisma.game.delete({ where: { id: twin.id } });
      }
    });

    test("leaves out a deleted game with the same id", async () => {
      const deleted = await prisma.game.create({
        data: {
          gameKey: GAME_A_KEY,
          serverId: TEST_SERVER_B,
          name: "Deleted Twin",
          archivedAt: new Date(),
        },
      });
      try {
        expect((await exportByKey(GAME_A_KEY)).statusCode).toBe(200);
      } finally {
        await prisma.game.delete({ where: { id: deleted.id } });
      }
    });

    test("still checks access to the game", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${GAME_A_KEY}/export`,
        headers: { cookie: signedCookie(app, AUTH_NONMEMBER) },
      });
      expect(res.statusCode).toBe(403);
    });
  });

  describe("POST /games/:gameId/import on a server", () => {
    const replace = (auth: string) =>
      app.inject({
        method: "POST",
        url: `/games/${gameAId}/import?dryRun=true`,
        headers: { cookie: signedCookie(app, auth) },
        payload: importableDefinition(TEST_SERVER_B),
      });

    test("is refused for games.create alone, and for those who can't import anywhere", async () => {
      // games.create imports new games; changing an existing one takes games.edit.
      expect((await replace(AUTH_CREATOR)).statusCode).toBe(403);
      expect((await replace(AUTH_MEMBER)).statusCode).toBe(403);
      expect((await replace(AUTH_NONMEMBER)).statusCode).toBe(403);
    });

    test("previews an update of that game for games.edit, whatever server the file names", async () => {
      const grant = await prisma.rolePermission.create({
        data: {
          serverId: TEST_SERVER_A,
          discordRoleId: ROLE_GAME_CREATOR_ID,
          permission: "games.edit",
        },
      });
      try {
        const res = await replace(AUTH_CREATOR);
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json()).toMatchObject({
          status: "updated",
          gameId: gameAId,
          gameKey: GAME_A_KEY,
        });
      } finally {
        await prisma.rolePermission.delete({ where: { id: grant.id } });
      }
    });
  });

  describe("Compressed revisions", () => {
    let gameId: string;
    let revisionId: string;
    const checksum = "test-large-checksum";
    // Well over the 1 KB compression threshold.
    const definition = {
      id: GAME_LARGE_KEY,
      name: "Large Game",
      serverId: TEST_SERVER_A,
      stations: Array.from({ length: 200 }, (_, i) => ({
        id: `station-${i}`,
        name: `Station ${i}`,
      })),
    };

    beforeAll(async () => {
      const game = await prisma.game.create({
        data: {
          gameKey: GAME_LARGE_KEY,
          serverId: TEST_SERVER_A,
          name: "Large Game",
          size: "medium",
        },
      });
      const rev = await prisma.gameRevision.create({
        data: { gameId: game.id, revision: 1, checksum, definition },
      });
      await prisma.game.update({ where: { id: game.id }, data: { currentRevisionId: rev.id } });
      gameId = game.id;
      revisionId = rev.id;
    });

    const get = (url: string, headers: Record<string, string> = {}) =>
      app.inject({
        method: "GET",
        url,
        headers: { cookie: signedCookie(app, AUTH_MEMBER), ...headers },
      });
    const revisionUrls = () => [`/games/revisions/${revisionId}`, `/games/${gameId}/revisions/1`];

    test("revisions are sent with brotli or gzip when accepted, with the same ETag and body", async () => {
      for (const url of revisionUrls()) {
        const plain = await get(url);
        expect(plain.statusCode, url).toBe(200);
        expect(plain.headers["content-encoding"], url).toBeUndefined();
        expect(plain.headers.etag, url).toBe(`"${checksum}"`);
        expect(plain.json(), url).toEqual(definition);

        const br = await get(url, { "accept-encoding": "br, gzip" });
        expect(br.statusCode, url).toBe(200);
        expect(br.headers["content-encoding"], url).toBe("br");
        expect(br.headers.vary, url).toContain("accept-encoding");
        expect(br.headers.etag, url).toBe(`"${checksum}"`);
        expect(brotliDecompressSync(br.rawPayload).toString(), url).toBe(plain.body);

        const gzip = await get(url, { "accept-encoding": "gzip" });
        expect(gzip.headers["content-encoding"], url).toBe("gzip");
        expect(gunzipSync(gzip.rawPayload).toString(), url).toBe(plain.body);
      }
    });

    test("a compressed revision revalidates, also with the weak ETag a proxy makes of it", async () => {
      for (const url of revisionUrls()) {
        const res = await get(url, {
          "accept-encoding": "br, gzip",
          "if-none-match": `W/"${checksum}"`,
        });
        expect(res.statusCode, url).toBe(304);
        expect(res.rawPayload.length, url).toBe(0);
      }
    });

    test("a revision is compressed once at the highest quality, then sent as it was kept", async () => {
      clearCompressedRevisions();
      const url = `/games/revisions/${revisionId}`;
      const plain = await get(url);
      const body = Buffer.from(plain.body);
      // The first download goes out compressed on the fly.
      const first = await get(url, { "accept-encoding": "br" });
      expect(first.headers["content-encoding"]).toBe("br");
      expect(brotliDecompressSync(first.rawPayload).toString()).toBe(plain.body);
      await revisionsCompressed();

      for (const revisionUrl of revisionUrls()) {
        const br = await get(revisionUrl, { "accept-encoding": "gzip, deflate, br, zstd" });
        expect(br.statusCode, revisionUrl).toBe(200);
        expect(br.headers["content-encoding"], revisionUrl).toBe("br");
        expect(br.headers["content-type"], revisionUrl).toBe("application/json; charset=utf-8");
        expect(br.headers.vary, revisionUrl).toContain("accept-encoding");
        expect(br.headers.etag, revisionUrl).toBe(`"${checksum}"`);
        expect(Number(br.headers["content-length"]), revisionUrl).toBe(br.rawPayload.length);
        expect(br.rawPayload.equals(brotliCompressSync(body, BROTLI_MAX)), revisionUrl).toBe(true);
        expect(brotliDecompressSync(br.rawPayload).toString(), revisionUrl).toBe(plain.body);

        const gzip = await get(revisionUrl, { "accept-encoding": "gzip;q=1, br;q=0.5" });
        expect(gzip.headers["content-encoding"], revisionUrl).toBe("gzip");
        expect(gzip.rawPayload.equals(gzipSync(body, { level: 9 })), revisionUrl).toBe(true);
        expect(gunzipSync(gzip.rawPayload).toString(), revisionUrl).toBe(plain.body);

        // Without compression, the JSON as before.
        const plainRequests: Record<string, string>[] = [
          {},
          { "accept-encoding": "identity" },
          { "x-no-compression": "1" },
        ];
        for (const headers of plainRequests) {
          const res = await get(revisionUrl, headers);
          expect(res.headers["content-encoding"], revisionUrl).toBeUndefined();
          expect(res.body, revisionUrl).toBe(plain.body);
        }

        const revalidated = await get(revisionUrl, {
          "accept-encoding": "br",
          "if-none-match": `"${checksum}"`,
        });
        expect(revalidated.statusCode, revisionUrl).toBe(304);
      }
    });

    test("a kept revision is still only sent to who may read it", async () => {
      await get(`/games/revisions/${revisionId}`);
      await revisionsCompressed();
      for (const url of revisionUrls()) {
        const anonymous = await app.inject({
          method: "GET",
          url,
          headers: { "accept-encoding": "br" },
        });
        expect(anonymous.statusCode, url).toBe(401);
        const outsider = await app.inject({
          method: "GET",
          url,
          headers: { cookie: signedCookie(app, AUTH_NONMEMBER), "accept-encoding": "br" },
        });
        expect(outsider.statusCode, url).toBe(403);
      }
    });

    test("the export is compressed and still an attachment", async () => {
      const res = await get(`/games/${gameId}/export`, { "accept-encoding": "br" });
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-encoding"]).toBe("br");
      expect(res.headers["content-disposition"]).toContain(`${GAME_LARGE_KEY}.game.json`);
      expect(JSON.parse(brotliDecompressSync(res.rawPayload).toString())).toEqual(definition);
    });
  });

  // ── 7. No Request-Time Disk Fallback (Review Item 7) ──────────────────────

  describe("Item 7: Entirely remove request-time disk fallback", () => {
    test("GET /games/:gameId/export returns 404 for game without DB definition", async () => {
      const res = await app.inject({
        method: "GET",
        url: `/games/${gameNoDefId}/export`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(res.statusCode).toBe(404);
      const data = JSON.parse(res.body);
      expect(data.error).toBe("Game definition not found");
    });
  });

  // ── 8. Fork Snapshots Retain Revision (Review Item 8) ────────────────────

  describe("Item 8: Fork link snapshots capture revision", () => {
    test("fork link captures revision and redeems with that captured revision", async () => {
      // 1. Creator creates fork link on session (currently at rev1)
      const linkRes = await app.inject({
        method: "POST",
        url: `/sessions/${sharedSessionId}/links`,
        headers: {
          cookie: signedCookie(app, AUTH_CREATOR),
        },
        payload: { linkType: "fork" },
      });
      expect(linkRes.statusCode).toBe(201);
      const { token } = JSON.parse(linkRes.body);

      // Verify snapshot has gameRevisionId saved
      const savedLink = await prisma.sessionLink.findUnique({
        where: { token },
        include: { snapshot: true },
      });
      expect(savedLink?.snapshot?.gameRevisionId).toBe(gameARev1Id);

      // 2. Simulate session upgrade to rev2
      await prisma.gameSession.update({
        where: { id: sharedSessionId },
        data: { gameRevisionId: gameARev2Id },
      });

      // 3. Member redeems the fork link
      const redeemRes = await app.inject({
        method: "POST",
        url: `/links/${token}/redeem`,
        headers: {
          cookie: signedCookie(app, AUTH_MEMBER),
        },
      });
      expect(redeemRes.statusCode).toBe(200);
      const { sessionId: newSessionId } = JSON.parse(redeemRes.body);

      // 4. Verify the new session has captured rev1, NOT the upgraded rev2!
      const newSession = await prisma.gameSession.findUnique({
        where: { id: newSessionId },
      });
      expect(newSession?.gameRevisionId).toBe(gameARev1Id);
    });
  });

  describe("Session creation pins game revision", () => {
    test("POST /sessions pins current revision by default", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
        payload: {
          gameId: gameAId,
          name: "Test Pinning Session",
          visibility: "private",
        },
      });
      expect(res.statusCode).toBe(201);
      const data = JSON.parse(res.body);
      expect(data.gameRevisionId).toBe(gameARev2Id);
      expect(data.sessionRevision).toBe(2);

      const dbSession = await prisma.gameSession.findUnique({
        where: { id: data.id },
      });
      expect(dbSession?.gameRevisionId).toBe(gameARev2Id);
    });

    test("POST /sessions pins explicit valid revision when provided", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
        payload: {
          gameId: gameAId,
          name: "Test Explicit Pinning Session",
          visibility: "private",
          gameRevisionId: gameARev1Id,
        },
      });
      expect(res.statusCode).toBe(201);
      const data = JSON.parse(res.body);
      expect(data.gameRevisionId).toBe(gameARev1Id);
      expect(data.sessionRevision).toBe(1);
      expect(data.currentRevision).toBe(2);
      expect(data.hasNewerRevision).toBe(true);

      const dbSession = await prisma.gameSession.findUnique({
        where: { id: data.id },
      });
      expect(dbSession?.gameRevisionId).toBe(gameARev1Id);
    });

    test("POST /sessions returns 403 for a non-member of the game's server", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie: signedCookie(app, AUTH_NONMEMBER) },
        payload: {
          gameId: gameAId,
          name: "Non-member Attempt",
          visibility: "private",
          gameRevisionId: gameARev2Id,
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("POST /sessions returns 403 for a member lacking the game's Discord role", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie: signedCookie(app, AUTH_NO_ROLE) },
        payload: {
          gameId: gameAId,
          name: "No-role Attempt",
          visibility: "private",
        },
      });
      expect(res.statusCode).toBe(403);
    });

    test("upgrade-revision moves an authorized creator's session to the current revision", async () => {
      const created = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
        payload: {
          gameId: gameAId,
          name: "Upgrade Me",
          visibility: "private",
          gameRevisionId: gameARev1Id,
        },
      });
      expect(created.statusCode).toBe(201);

      const res = await app.inject({
        method: "POST",
        url: `/sessions/${created.json().id}/upgrade-revision`,
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: "upgraded",
        newRevision: 2,
        gameRevisionId: gameARev2Id,
      });
    });

    test("upgrade-revision returns 403 when the creator cannot access the current revision", async () => {
      // e.g. a non-member who received a fork of a session pinned to rev1.
      const forked = await prisma.gameSession.create({
        data: {
          gameId: gameAId,
          serverId: TEST_SERVER_A,
          creatorId: USER_NONMEMBER,
          name: "Forked Copy",
          visibility: "private",
          gameRevisionId: gameARev1Id,
        },
      });
      await prisma.sessionParticipant.create({
        data: {
          sessionId: forked.id,
          userId: USER_NONMEMBER,
          role: "creator",
          acceptedAt: new Date(),
        },
      });

      const res = await app.inject({
        method: "POST",
        url: `/sessions/${forked.id}/upgrade-revision`,
        headers: { cookie: signedCookie(app, AUTH_NONMEMBER) },
      });
      expect(res.statusCode).toBe(403);
      const after = await prisma.gameSession.findUnique({ where: { id: forked.id } });
      expect(after?.gameRevisionId).toBe(gameARev1Id);
    });

    test("POST /sessions rejects revisionless games", async () => {
      const res = await app.inject({
        method: "POST",
        url: "/sessions",
        headers: { cookie: signedCookie(app, AUTH_MEMBER) },
        payload: {
          gameId: gameNoDefId,
          name: "Test Revisionless Attempt",
          visibility: "private",
        },
      });
      expect(res.statusCode).toBe(400);
      const data = JSON.parse(res.body);
      expect(data.message).toMatch(/revision/i);
    });
  });
});
