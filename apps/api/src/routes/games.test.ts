import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { CASUAL_SERVER_ID } from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { discord } from "../lib/discord-client.js";
import { WRITE_LIMIT } from "../lib/write-limit.js";
import { importGameDefinition, updateGameSettings } from "../games/import-service.js";
import {
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  createSession,
  gameFile,
  grantRole,
  signIn,
} from "../test/helpers.js";
import { gameRoutes } from "./games.js";
import { gameImportRoutes } from "./game-imports.js";
import { gameLinkManagementRoutes, gameLinkRoutes } from "./game-links.js";
import { sessionRoutes } from "./sessions.js";

const SERVER_ID = "test-games-server";
const EU_SERVER_ID = "1190673594649415730";
const GATE_ROLE_ID = "1514353477231312966";
const MANAGER = "test-games-manager";
const EDITOR = "test-games-editor";
const CREATOR = "test-games-creator";
const ADMIN = "test-games-admin";
const PLAYER = "test-games-player";
// Each user holds the role `<id>-role` with these permissions on SERVER_ID.
const PERMISSIONS: Record<string, string[]> = {
  [MANAGER]: ["games.delete", "games.edit", "games.create", "server.admin"],
  [EDITOR]: ["games.edit"],
  [CREATOR]: ["games.create"],
  [ADMIN]: ["server.admin"],
  [PLAYER]: [],
};
const USERS = Object.keys(PERMISSIONS);
// Every game's key starts with this, also those derived from a "Test Games …" name.
const KEY_PREFIX = "test-games-";
const clean = () =>
  cleanup({ users: USERS, servers: [SERVER_ID], games: { gameKey: { startsWith: KEY_PREFIX } } });

let app: FastifyInstance;
let as: (userId: string) => { cookie: string };

// Hooks inside a describe: Stryker only counts a failing hook as killing a mutant there.
describe("game routes", () => {
  beforeAll(async () => {
    await clean();
    app = await buildApp({
      "/games": [gameRoutes, gameImportRoutes, gameLinkManagementRoutes],
      "/game-links": gameLinkRoutes,
      "/sessions": sessionRoutes,
    });
    await createServer(SERVER_ID);
    for (const [userId, permissions] of Object.entries(PERMISSIONS)) {
      if (permissions.length) await grantRole(SERVER_ID, `${userId}-role`, permissions);
    }
    as = await signIn(app, USERS);
  });

  const rolesOf = (userId: string) => (PERMISSIONS[userId]!.length ? [`${userId}-role`] : []);

  // Fresh caches, so no request reaches Discord.
  beforeEach(async () => {
    for (const userId of USERS)
      await cacheMembership(userId, SERVER_ID, { roles: rolesOf(userId) });
  });

  afterAll(async () => {
    await app?.close();
    await clean();
  });

  describe("GET /games — Casual Games and per-game visibility gates", () => {
    const CASUAL_KEY = `${KEY_PREFIX}casual-gated`;
    const EU_KEY = `${KEY_PREFIX}eu-open`;
    const gameKeys = async (query: string) => {
      const res = await app.inject({ url: `/games?${query}`, headers: as(PLAYER) });
      expect(res.statusCode).toBe(200);
      return res.json().games.map((g: { gameKey: string }) => g.gameKey);
    };

    beforeAll(async () => {
      await createServer(CASUAL_SERVER_ID, "Casual Games");
      await createServer(EU_SERVER_ID, "JetLag EU");
      const visibility = { kind: "discord-role", guildId: EU_SERVER_ID, roleId: GATE_ROLE_ID };
      const definition = {
        id: CASUAL_KEY,
        name: CASUAL_KEY,
        serverId: CASUAL_SERVER_ID,
        visibility,
      };
      await createGame({
        serverId: CASUAL_SERVER_ID,
        gameKey: CASUAL_KEY,
        unlisted: true,
        definition,
      });
      await createGame({ serverId: EU_SERVER_ID, gameKey: EU_KEY });
    });

    test("returns 401 without a session cookie", async () => {
      expect((await app.inject({ url: `/games?serverId=${CASUAL_SERVER_ID}` })).statusCode).toBe(
        401,
      );
    });

    // Casual Games has no guild to be a member of (200, not 403), but its games
    // start from game links only: someone else's isn't listed, even for holders
    // of its gate role.
    test.each(["", "&includeUnlisted=true"])("Casual games aren't listed (%s)", async (query) => {
      await cacheMembership(PLAYER, EU_SERVER_ID, { roles: [GATE_ROLE_ID] });
      expect(await gameKeys(`serverId=${CASUAL_SERVER_ID}${query}`)).not.toContain(CASUAL_KEY);
    });

    test("non-gated games on a real server are unaffected by the gate", async () => {
      await cacheMembership(PLAYER, EU_SERVER_ID);
      expect(await gameKeys(`serverId=${EU_SERVER_ID}`)).toContain(EU_KEY);
    });
  });

  describe("DELETE /games/:gameId — archive", () => {
    // A game imported by MANAGER with revisions 1..count, the last current.
    async function gameOf(key: string, count = 1) {
      let gameId = "";
      for (let n = 1; n <= count; n++) {
        const res = await app.inject({
          method: "POST",
          url: "/games/import?allowUpdate=true",
          headers: as(MANAGER),
          payload: gameFile({ id: key, name: `Game ${n}`, serverId: SERVER_ID }),
        });
        expect(res.statusCode).toBeLessThan(300);
        gameId = res.json().gameId;
      }
      return prisma.game.findUniqueOrThrow({ where: { id: gameId }, include: { revisions: true } });
    }

    // A session by PLAYER on revision 1.
    const sessionOn = (game: Awaited<ReturnType<typeof gameOf>>) =>
      createSession(
        { ...game, currentRevisionId: game.revisions.find((r) => r.revision === 1)!.id },
        PLAYER,
      );

    const del = (gameId: string, userId = MANAGER) =>
      app.inject({ method: "DELETE", url: `/games/${gameId}`, headers: as(userId) });

    test("lists each game's uploader and the current revision's upload time", async () => {
      const game = await gameOf(`${KEY_PREFIX}listed`, 2);
      const res = await app.inject({ url: `/games?serverId=${SERVER_ID}`, headers: as(PLAYER) });
      const current = game.revisions.find((r) => r.id === game.currentRevisionId)!;
      expect(res.json().games.find((g: { id: string }) => g.id === game.id)).toMatchObject({
        createdById: MANAGER,
        createdByName: `@${MANAGER}`,
        createdByCard: {
          displayName: `${MANAGER} name`,
          avatarUrl: "https://example.com/a.png",
          servers: [SERVER_ID],
        },
        updatedAt: current.createdAt.toISOString(),
      });
    });

    // The user's Discord lookup (their cache expired) is held until the delete is done.
    test.each([
      [
        "a session start",
        PLAYER,
        (gameId: string) => ({
          method: "POST" as const,
          url: "/sessions",
          payload: { gameId, name: "S" },
        }),
        (gameId: string) => prisma.gameSession.count({ where: { gameId } }),
        1,
      ],
      [
        "a game link",
        MANAGER,
        (gameId: string) => ({ method: "POST" as const, url: `/games/${gameId}/links` }),
        (gameId: string) => prisma.gameLink.count({ where: { gameId } }),
        0,
      ],
    ] as const)(
      "%s waiting on Discord while the game is deleted is refused",
      async (_, userId, request, count, expected) => {
        const game = await gameOf(`${KEY_PREFIX}paused-${userId}`);
        await sessionOn(game);
        await cacheMembership(userId, SERVER_ID, { cachedAt: new Date(0) });
        let resume = () => {};
        const resumed = new Promise<void>((resolve) => (resume = resolve));
        const lookup = vi.spyOn(discord, "getGuildMember").mockImplementationOnce(async () => {
          await resumed;
          return { roles: rolesOf(userId), nick: null };
        });
        const pending = app.inject({ ...request(game.id), headers: as(userId) });
        try {
          await vi.waitFor(() => expect(lookup).toHaveBeenCalled());
          await cacheMembership(userId, SERVER_ID, { roles: rolesOf(userId) });
          expect((await del(game.id)).statusCode).toBe(204);
          resume();
          expect((await pending).statusCode).toBe(404);
          expect(await count(game.id)).toBe(expected);
        } finally {
          resume();
          await pending;
          vi.restoreAllMocks();
        }
      },
    );

    test("a game without sessions goes with its revisions and links", async () => {
      const game = await gameOf(`${KEY_PREFIX}unplayed`, 2);
      await prisma.gameLink.create({
        data: { token: `${KEY_PREFIX}unplayed`, gameId: game.id, createdById: MANAGER },
      });
      expect((await del(game.id, PLAYER)).statusCode).toBe(403);

      expect((await del(game.id)).statusCode).toBe(204);
      expect(await prisma.game.findUnique({ where: { id: game.id } })).toBeNull();
      expect(await prisma.gameRevision.count({ where: { gameId: game.id } })).toBe(0);
      expect(await prisma.gameLink.count({ where: { gameId: game.id } })).toBe(0);
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: game.id, action: "game.delete" },
      });
      expect(entry).toMatchObject({ actorId: MANAGER, details: {} });
    });

    test("a game with sessions leaves every list and route but theirs, until its last session goes", async () => {
      const key = `${KEY_PREFIX}played`;
      const game = await gameOf(key, 3);
      const session = await sessionOn(game);
      const link = await prisma.gameLink.create({
        data: { token: key, gameId: game.id, createdById: MANAGER },
      });

      expect((await del(game.id)).statusCode).toBe(204);

      // Revisions 2 and 3: nothing uses them.
      const archived = await prisma.game.findUniqueOrThrow({
        where: { id: game.id },
        include: { revisions: true },
      });
      expect(archived).toMatchObject({
        currentRevisionId: null,
        unlisted: true,
        ownerScope: `archived:${game.id}`,
        archivedAt: expect.any(Date),
        revisions: [expect.objectContaining({ revision: 1 })],
      });
      expect(await prisma.gameLink.findUniqueOrThrow({ where: { id: link.id } })).toMatchObject({
        revokedAt: expect.any(Date),
      });
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { targetId: game.id, action: "game.delete" },
      });
      expect(entry.details).toEqual({ sessions: 1 });

      const get = async (url: string) => (await app.inject({ url, headers: as(MANAGER) })).json();
      for (const query of ["", "&includeUnlisted=true"]) {
        const { games } = await get(`/games?serverId=${SERVER_ID}${query}`);
        expect(games.map((g: { id: string }) => g.id)).not.toContain(game.id);
      }
      const { stats } = await get(`/games/stats?serverId=${SERVER_ID}`);
      expect(stats.map((s: { gameId: string }) => s.gameId)).not.toContain(game.id);
      expect(await get(`/game-links/${link.token}`)).toEqual({ valid: false });

      // Its session plays on.
      const own = await app.inject({ url: `/sessions/${session.id}`, headers: as(PLAYER) });
      expect(own.statusCode).toBe(200);
      expect(own.json()).toMatchObject({ currentRevision: null, hasNewerRevision: false });

      // Not found for anything else.
      const file = (name: string) => gameFile({ id: key, name, serverId: SERVER_ID });
      const requests = [
        { method: "DELETE", url: `/games/${game.id}` },
        { method: "PATCH", url: `/games/${game.id}`, payload: { unlisted: false } },
        {
          method: "PATCH",
          url: `/games/${game.id}/settings`,
          payload: { baseRevisionId: game.currentRevisionId, name: "Back" },
        },
        { method: "POST", url: `/games/${game.id}/links` },
        { method: "POST", url: `/games/${game.id}/import`, payload: file("Back") },
      ] as const;
      for (const request of requests) {
        const res = await app.inject({ ...request, headers: as(MANAGER) });
        expect(res.statusCode, `${request.method} ${request.url}`).toBe(404);
      }

      // The file's id makes a new game; the session stays with the old one.
      const again = await app.inject({
        method: "POST",
        url: "/games/import",
        headers: as(MANAGER),
        payload: file("Again"),
      });
      expect(again.statusCode).toBe(201);
      expect(again.json().gameId).not.toBe(game.id);

      const gone = await app.inject({
        method: "DELETE",
        url: `/sessions/${session.id}`,
        headers: as(PLAYER),
      });
      expect(gone.statusCode).toBe(204);
      expect(await prisma.game.findUnique({ where: { id: game.id } })).toBeNull();
      expect(await prisma.gameRevision.count({ where: { gameId: game.id } })).toBe(0);
    });

    test("a listing change racing a delete doesn't bring the game back", async () => {
      const game = await gameOf(`${KEY_PREFIX}race`);
      await sessionOn(game);
      expect((await del(game.id)).statusCode).toBe(204);
      // The PATCH read the game just before the delete committed.
      vi.spyOn(prisma.game, "findUnique").mockResolvedValueOnce(game);

      const res = await app.inject({
        method: "PATCH",
        url: `/games/${game.id}`,
        headers: as(MANAGER),
        payload: { unlisted: false },
      });
      vi.restoreAllMocks();
      expect(res.statusCode).toBe(404);
      expect(await prisma.game.findUniqueOrThrow({ where: { id: game.id } })).toMatchObject({
        unlisted: true,
      });
      expect(
        await prisma.auditLog.count({ where: { targetId: game.id, action: "game.listing" } }),
      ).toBe(0);
    });
  });

  describe("PATCH /games/:gameId/settings", () => {
    type Size = "small" | "medium" | "large";
    // No `id`: the gameKey is derived from the name, as in many uploaded games.
    const file = (name: string, size?: Size) =>
      gameFile({ name, serverId: SERVER_ID, ...(size && { size }) });

    async function settingsGame(name: string, size?: Size) {
      const { gameId } = await importGameDefinition({ raw: file(name, size) });
      return prisma.game.findUniqueOrThrow({ where: { id: gameId } });
    }

    const revisionsOf = (gameId: string) =>
      prisma.gameRevision.findMany({ where: { gameId }, orderBy: { revision: "asc" } });

    const patch = (userId: string | null, gameId: string, payload: object) =>
      app.inject({
        method: "PATCH",
        url: `/games/${gameId}/settings`,
        headers: userId ? as(userId) : {},
        payload,
      });
    // An edit by EDITOR from the game's current revision.
    const edit = (game: { id: string; currentRevisionId: string | null }, change: object) =>
      patch(EDITOR, game.id, { baseRevisionId: game.currentRevisionId, ...change });

    test("needs a session and games.edit on the game's server; names are checked once trimmed", async () => {
      const game = await settingsGame("Test Games Auth");
      const name = "x".repeat(120);
      const payload = { baseRevisionId: game.currentRevisionId, name: `  ${name}  ` };

      expect((await patch(null, game.id, payload)).statusCode).toBe(401);
      for (const userId of [PLAYER, CREATOR]) {
        const res = await patch(userId, game.id, payload);
        expect(res.statusCode).toBe(403);
        expect(res.json()).toMatchObject({ message: "Forbidden" });
      }
      expect(await revisionsOf(game.id)).toHaveLength(1);

      expect((await patch(EDITOR, game.gameKey, payload)).statusCode).toBe(404);
      const res = await patch(EDITOR, game.id, payload);
      expect(res.statusCode).toBe(200);
      expect(res.json().game.name).toBe(name);
      const admin = await patch(ADMIN, game.id, {
        baseRevisionId: res.json().game.currentRevisionId,
        size: "large",
      });
      expect(admin.statusCode).toBe(200);
    });

    test("a rename keeps the gameKey and adds a revision", async () => {
      const game = await settingsGame("Test Games Rename");
      expect(game.gameKey).toBe(`${KEY_PREFIX}rename`);

      const res = await edit(game, { name: "  Brand New Name  " });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toMatchObject({
        status: "updated",
        revision: 2,
        game: { id: game.id, gameKey: game.gameKey, name: "Brand New Name" },
      });

      const revisions = await revisionsOf(game.id);
      expect(revisions.map((r) => r.revision)).toEqual([1, 2]);
      expect(body.game.currentRevisionId).toBe(revisions[1]!.id);
      expect(revisions[1]!.definition).toMatchObject({
        id: game.gameKey,
        name: "Brand New Name",
        serverId: SERVER_ID,
      });
      expect(
        await prisma.game.count({ where: { gameKey: { startsWith: `${KEY_PREFIX}rename` } } }),
      ).toBe(1);
      expect(await prisma.game.count({ where: { gameKey: "brand-new-name" } })).toBe(0);
    });

    test("a size change updates the definition and the game, keeping the preload checksum", async () => {
      const game = await settingsGame("Test Games Size");
      await prisma.game.update({ where: { id: game.id }, data: { preloadChecksum: "preloaded" } });

      const res = await edit(game, { size: "large" });
      expect(res.statusCode).toBe(200);
      const after = await prisma.game.findUniqueOrThrow({
        where: { id: game.id },
        include: { currentRevision: true },
      });
      expect(res.json()).toMatchObject({
        status: "updated",
        revision: 2,
        // Preloaded: nobody recorded as its creator. The new revision's upload time.
        game: {
          size: "large",
          createdByName: null,
          createdByCard: null,
          updatedAt: after.currentRevision!.createdAt.toISOString(),
        },
      });
      expect(after).toMatchObject({
        size: "large",
        preloadChecksum: "preloaded",
        currentRevision: { definition: { size: "large", name: "Test Games Size" } },
      });
      const entry = await prisma.auditLog.findFirst({
        where: { targetId: game.id, action: "game.revision" },
      });
      expect(entry).toMatchObject({
        actorId: EDITOR,
        details: { revision: 2, source: "web", size: { from: "medium", to: "large" } },
      });
    });

    test.each([
      ["Test Games Noop", "small", { name: "Test Games Noop", size: "small" }],
      // Medium on a definition without a size.
      ["Test Games Default Size", undefined, { size: "medium" }],
    ] as const)("unchanged settings add no revision (%s)", async (name, size, change) => {
      const game = await settingsGame(name, size);
      const res = await edit(game, change);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: "unchanged",
        revision: 1,
        game: { id: game.id, currentRevisionId: game.currentRevisionId },
      });
      expect(await revisionsOf(game.id)).toHaveLength(1);
    });

    test("an edit started from an older revision is refused, and frees its upload slot", async () => {
      const game = await settingsGame("Test Games Stale");
      const saved = WRITE_LIMIT.inFlightPerUser;
      WRITE_LIMIT.inFlightPerUser = 1;
      try {
        expect((await edit(game, { size: "small" })).statusCode).toBe(200);
        const res = await edit(game, { name: "Other" });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({
          statusCode: 409,
          code: "GAME_CHANGED",
          message: expect.stringContaining("Reload the page"),
        });
        const after = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
        expect([after.name, after.size]).toEqual(["Test Games Stale", "small"]);
        expect(await revisionsOf(game.id)).toHaveLength(2);
        expect((await edit(after, { size: "large" })).statusCode).toBe(200);
      } finally {
        WRITE_LIMIT.inFlightPerUser = saved;
      }
    });

    test("rejects a blank name, unknown fields, unknown and deleted games", async () => {
      const game = await settingsGame("Test Games Invalid");

      const blank = await edit(game, { name: "   " });
      expect(blank.statusCode).toBe(400);
      expect(blank.json().message).toMatch(/name/i);
      for (const change of [{ unlisted: true }, { size: "huge" }, { name: "x".repeat(121) }]) {
        expect((await edit(game, change)).statusCode).toBe(400);
      }
      expect((await patch(EDITOR, game.id, { name: "No Base" })).statusCode).toBe(400);

      const missing = await edit({ ...game, id: `${KEY_PREFIX}does-not-exist` }, {});
      expect(missing.statusCode).toBe(404);
      expect(missing.json()).toMatchObject({ message: "Game not found" });
      await prisma.game.update({ where: { id: game.id }, data: { archivedAt: new Date() } });
      expect((await edit(game, { size: "large" })).statusCode).toBe(404);
      expect(await revisionsOf(game.id)).toHaveLength(1);
    });

    test("reverting an edit re-activates the old revision", async () => {
      const game = await settingsGame("Test Games Revert");
      const renamed = await edit(game, { name: "Renamed" });
      expect(renamed.json()).toMatchObject({ status: "updated", revision: 2 });

      const reverted = await edit(renamed.json().game, { name: "Test Games Revert" });
      expect(reverted.statusCode).toBe(200);
      // Pinning the derived id doesn't change the checksum, so it matches rev 1.
      expect(reverted.json()).toMatchObject({
        status: "updated",
        revision: 1,
        game: { currentRevisionId: game.currentRevisionId, name: "Test Games Revert" },
      });
      expect((await revisionsOf(game.id)).map((r) => r.revision)).toEqual([1, 2]);
    });

    test("an import committed during the edit is not undone", async () => {
      const game = await settingsGame("Test Games Race");
      const base = game.currentRevisionId!;
      // The upload commits after the edit read the game, before it is saved.
      const upload = await importGameDefinition({
        raw: file("Test Games Race", "large"),
        allowUpdate: true,
      });
      expect(upload).toMatchObject({ status: "updated", revision: 2 });

      await expect(
        updateGameSettings({
          game: { ...game, currentRevisionId: base },
          baseRevisionId: base,
          name: "Edited",
          actor: { userId: EDITOR, canCreateGames: () => false, canEditGames: () => true },
        }),
      ).rejects.toMatchObject({ statusCode: 409, code: "GAME_CHANGED" });

      const after = await prisma.game.findUniqueOrThrow({ where: { id: game.id } });
      const revisions = await revisionsOf(game.id);
      expect(revisions.map((r) => r.revision)).toEqual([1, 2]);
      expect(after.currentRevisionId).toBe(revisions[1]!.id);
      expect([after.name, after.size]).toEqual(["Test Games Race", "large"]);
    });
  });
});
