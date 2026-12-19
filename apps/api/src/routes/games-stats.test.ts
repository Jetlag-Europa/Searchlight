import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { addPresence, removePresence } from "../lib/broadcaster.js";
import {
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  createSession,
  grantRole,
  signIn,
} from "../test/helpers.js";
import type { As } from "../test/A2-helpers.js";
import { gameRoutes } from "./games.js";

const ADMIN_ID = "test-gstats-admin"; // server.admin through a role
const MANAGER_ID = "test-gstats-manager"; // game permissions, no server.admin
const PLAYER_A = "test-gstats-player-a";
const PLAYER_B = "test-gstats-player-b";
const VIEWER_ID = "test-gstats-viewer";
const SERVER_ID = "test-gstats-server";
const ADMIN_ROLE_ID = "test-gstats-admin-role";
const MANAGER_ROLE_ID = "test-gstats-manager-role";
const BUSY_GAME_ID = "test-gstats-busy";
const QUIET_GAME_ID = "test-gstats-quiet";
const NEW_GAME_ID = "test-gstats-new";
const RECENT_SESSION_ID = "test-gstats-recent";
const OLD_SESSION_ID = "test-gstats-old";
const NEW_SESSION_ID = "test-gstats-new-session";
const DAY = 86_400_000;
const clean = () =>
  cleanup({ users: [ADMIN_ID, MANAGER_ID, PLAYER_A, PLAYER_B, VIEWER_ID], servers: [SERVER_ID] });
const presence = (userId: string) => ({
  userId,
  displayName: userId,
  avatarUrl: "https://example.com/a.png",
});

describe("GET /games/stats", () => {
  let app: FastifyInstance;
  let as: As;
  let newSessionCreatedAt: Date;

  beforeAll(async () => {
    await clean();
    app = await buildApp({ "/games": gameRoutes });
    as = await signIn(app, [ADMIN_ID, MANAGER_ID, PLAYER_A, PLAYER_B, VIEWER_ID]);
    await createServer(SERVER_ID);
    await grantRole(SERVER_ID, ADMIN_ROLE_ID, ["server.admin"]);
    await grantRole(SERVER_ID, MANAGER_ROLE_ID, ["games.create", "games.edit", "games.delete"]);
    const game = (id: string) => createGame({ id, gameKey: id, serverId: SERVER_ID });
    const [busy, , fresh] = [
      await game(BUSY_GAME_ID),
      await game(QUIET_GAME_ID),
      await game(NEW_GAME_ID),
    ];
    const session = (id: string, game: typeof busy, daysAgo: number) => {
      const createdAt = new Date(Date.now() - daysAgo * DAY);
      return createSession(game, PLAYER_A, {
        id,
        createdAt,
        participants: { [PLAYER_A]: "creator", [PLAYER_B]: "member" },
      });
    };
    // One session played an hour ago, one last played 10 days ago.
    await session(RECENT_SESSION_ID, busy, 3);
    await session(OLD_SESSION_ID, busy, 20);
    // Created 20 hours ago and never changed: its creation is its last activity.
    newSessionCreatedAt = (await session(NEW_SESSION_ID, fresh, 20 / 24)).createdAt;
    await prisma.event.createMany({
      data: [
        { sessionId: RECENT_SESSION_ID, at: Date.now() - DAY / 24 },
        { sessionId: OLD_SESSION_ID, at: Date.now() - 10 * DAY },
      ].map(({ sessionId, at }, i) => ({
        sessionId,
        userId: PLAYER_A,
        sequence: 1,
        type: "stroke.create",
        payloadJson: {},
        clientUuid: `test-gstats-event-${i}`,
        clientCreatedAt: new Date(at),
        serverReceivedAt: new Date(at),
      })),
    });
    await prisma.sessionQuestion.createMany({
      data: [RECENT_SESSION_ID, RECENT_SESSION_ID, OLD_SESSION_ID].map((sessionId, i) => ({
        sessionId,
        payloadJson: {},
        ordinal: i,
        clientUuid: `test-gstats-question-${i}`,
      })),
    });
  });

  // Fresh membership caches, so no request reaches Discord.
  beforeEach(async () => {
    await cacheMembership(ADMIN_ID, SERVER_ID, { roles: [ADMIN_ROLE_ID] });
    await cacheMembership(MANAGER_ID, SERVER_ID, { roles: [MANAGER_ROLE_ID] });
    await cacheMembership(PLAYER_A, SERVER_ID);
  });

  afterAll(async () => {
    await app?.close();
    await clean();
  });

  const getStats = (userId: string, serverId = SERVER_ID) =>
    app.inject({ method: "GET", url: `/games/stats?serverId=${serverId}`, headers: as(userId) });

  const statsOf = async (gameId: string) =>
    ((await getStats(ADMIN_ID)).json().stats as { gameId: string }[]).find(
      (s) => s.gameId === gameId,
    );

  test("sums each game's sessions for a server admin", async () => {
    addPresence(RECENT_SESSION_ID, presence(PLAYER_A));
    addPresence(RECENT_SESSION_ID, presence(PLAYER_A)); // a second tab
    const res = await getStats(ADMIN_ID);
    removePresence(RECENT_SESSION_ID, PLAYER_A);
    removePresence(RECENT_SESSION_ID, PLAYER_A);
    expect(res.statusCode).toBe(200);
    const stats = res.json().stats as Array<Record<string, unknown>>;
    const busy = stats.find((s) => s.gameId === BUSY_GAME_ID)!;
    expect(busy).toMatchObject({
      liveSessions: 1,
      livePlayers: 1,
      activeSessions24h: 1,
      activeSessions7d: 1,
      totalSessions: 2,
      players: 2,
      questions: 3,
    });
    expect(Date.now() - Date.parse(busy.lastActivityAt as string)).toBeLessThan(DAY / 12);
    expect(stats.find((s) => s.gameId === QUIET_GAME_ID)).toEqual({
      gameId: QUIET_GAME_ID,
      liveSessions: 0,
      livePlayers: 0,
      activeSessions24h: 0,
      activeSessions7d: 0,
      totalSessions: 0,
      players: 0,
      questions: 0,
      localOpens: 0,
      lastActivityAt: null,
    });
    expect(stats.find((s) => s.gameId === NEW_GAME_ID)).toMatchObject({
      activeSessions24h: 1,
      activeSessions7d: 1,
      totalSessions: 1,
      lastActivityAt: newSessionCreatedAt.toISOString(),
    });
    // Nothing that leads to a session or a player.
    for (const secret of [RECENT_SESSION_ID, OLD_SESSION_ID, NEW_SESSION_ID, PLAYER_A, PLAYER_B]) {
      expect(res.body).not.toContain(secret);
    }
  });

  test("leaves viewers out of players and live players", async () => {
    await prisma.sessionParticipant.createMany({
      data: [RECENT_SESSION_ID, OLD_SESSION_ID].map((sessionId) => ({
        sessionId,
        userId: VIEWER_ID,
        role: "viewer" as const,
        acceptedAt: new Date(),
      })),
    });
    addPresence(RECENT_SESSION_ID, presence(PLAYER_B));
    addPresence(RECENT_SESSION_ID, presence(VIEWER_ID));
    // Only watched: not live.
    addPresence(OLD_SESSION_ID, presence(VIEWER_ID));
    expect(await statsOf(BUSY_GAME_ID)).toMatchObject({
      liveSessions: 1,
      livePlayers: 1,
      players: 2,
    });
    removePresence(RECENT_SESSION_ID, PLAYER_B);
    removePresence(RECENT_SESSION_ID, VIEWER_ID);
    removePresence(OLD_SESSION_ID, VIEWER_ID);
  });

  test("refuses game managers without server.admin and players, and 404s for an unknown server", async () => {
    expect((await getStats(MANAGER_ID)).statusCode).toBe(403);
    expect((await getStats(PLAYER_A)).statusCode).toBe(403);
    expect((await getStats(ADMIN_ID, "test-gstats-missing")).statusCode).toBe(404);
  });

  test("leaves out a deleted game", async () => {
    await prisma.game.update({ where: { id: QUIET_GAME_ID }, data: { archivedAt: new Date() } });
    expect(await statsOf(QUIET_GAME_ID)).toBeUndefined();
    expect(await statsOf(BUSY_GAME_ID)).toBeDefined();
  });
});
