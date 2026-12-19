import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

// Every membership this file needs is cached up front. Other lookups fail: a
// membership cached on another test file's server would stop that file deleting it.
vi.mock("../lib/discord-client.js", () => ({
  discord: {
    getGuildMember: vi.fn(async () => {
      throw new Error("Not this file's membership");
    }),
    getGuildRoles: vi.fn(async (guildId: string) => {
      if (guildId !== "1190673594649415730") throw new Error("Discord /guilds/roles failed: 404");
      return [
        { id: "test-casual-creator-role", name: "Creator", color: 0, position: 1 },
        { id: "test-casual-mapped-role", name: "Mapped", color: 0, position: 2 },
      ];
    }),
  },
}));

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { request } from "node:http";
import { CASUAL_SERVER_ID } from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { discord } from "../lib/discord-client.js";
import { CASUAL_LIMITS, pruneGame } from "../games/import-service.js";
import { acquireUploadSlot, resetWriteLimits, WRITE_LIMIT } from "../lib/write-limit.js";
import {
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  createSession,
  expectStatuses,
  gameFile,
  onlyServers,
  sender,
  signIn,
  type As,
  type Send,
} from "../test/helpers.js";
import { gameRoutes } from "./games.js";
import { gameImportRoutes } from "./game-imports.js";
import { gameLinkManagementRoutes, gameLinkRoutes } from "./game-links.js";
import { sessionRoutes } from "./sessions.js";
import { serverRoutes } from "./servers.js";

const EU_SERVER_ID = "1190673594649415730";
const CREATOR_ROLE = "test-casual-creator-role";
const MAPPED_ROLE = "test-casual-mapped-role";
const ADMIN = "test-casual-admin";
const CREATOR = "test-casual-creator"; // in JetLag EU
const RIVAL = "test-casual-rival"; // in it too, but didn't create the game
const PLAYER = "test-casual-player"; // in it too
const OUTSIDER = "test-casual-outsider"; // in no server
const LIMITED = "test-casual-limited"; // in JetLag EU, for the limits
const USERS = [ADMIN, CREATOR, RIVAL, PLAYER, OUTSIDER, LIMITED];
const KEY_PREFIX = "test-casual-";
const GAME_KEY = `${KEY_PREFIX}london`;
type Bounds = [number, number, number, number];
const LONDON: Bounds = [-0.5, 51.3, 0.3, 51.7];

const file = (id: string, name: string, bounds = LONDON) =>
  gameFile({ id, name, serverId: CASUAL_SERVER_ID }, bounds);
const clean = () =>
  cleanup({
    users: USERS,
    games: { gameKey: { startsWith: KEY_PREFIX } },
    roles: [CREATOR_ROLE, MAPPED_ROLE],
  });
const gameRow = (id: string) => prisma.game.findUniqueOrThrow({ where: { id } });
const V2 = file(GAME_KEY, "London 2026 v2");
const PREVIEW_UPDATE = "?dryRun=true&allowUpdate=true";

describe("Casual Games", () => {
  let app: FastifyInstance;
  let as: As;
  let send: Send;
  let gameId: string;
  let firstRevisionId: string | null;
  const previousAdmins = env.ADMIN_DISCORD_IDS;

  const importAs = (user: string, def: object, query = "") =>
    send(user, `POST /games/import${query}`, def);
  const replaceAs = (user: string, id: string, def: object, query = "") =>
    send(user, `POST /games/${id}/import${query}`, def);
  const create = async (user: string, key: string, name = key) => {
    const res = await importAs(user, file(key, name));
    expect(res.statusCode, res.body).toBe(201);
    return res.json().gameId as string;
  };
  const rename = async (user: string, id: string, name: string) =>
    send(user, `PATCH /games/${id}/settings`, {
      baseRevisionId: (await gameRow(id)).currentRevisionId,
      name,
    });
  const listGames = async (user: string, includeUnlisted: boolean) => {
    const query = includeUnlisted ? "&includeUnlisted=true" : "";
    const res = await send(user, `GET /games?serverId=${CASUAL_SERVER_ID}${query}`);
    expect(res.statusCode).toBe(200);
    return res.json().games.map((g: { id: string }) => g.id) as string[];
  };
  const setEuMember = (user: string | string[], isMember = true) =>
    cacheMembership(user, EU_SERVER_ID, { isMember });
  // In JetLag EU or not, freshly cached, so no request reaches Discord.
  const freshMemberships = async () => {
    await Promise.all([
      setEuMember([CREATOR, RIVAL, PLAYER, LIMITED]),
      setEuMember(OUTSIDER, false),
    ]);
    resetWriteLimits();
  };

  beforeAll(async () => {
    await clean();
    env.ADMIN_DISCORD_IDS = ADMIN;
    app = await buildApp({
      "/games": [gameRoutes, gameImportRoutes, gameLinkManagementRoutes],
      "/game-links": gameLinkRoutes,
      "/sessions": sessionRoutes,
      "/servers": serverRoutes,
    });
    send = sender(app, (as = await signIn(app, USERS)));
    // Imports ask about every registered server: other test files' aren't this file's.
    onlyServers([EU_SERVER_ID, CASUAL_SERVER_ID]);
    await createServer(EU_SERVER_ID, "JetLag EU");
    await createServer(CASUAL_SERVER_ID, "Casual Games");
    // The role routes still use the management guild (kept for rolling back).
    await prisma.server.update({
      where: { id: CASUAL_SERVER_ID },
      data: { managementGuildId: EU_SERVER_ID },
    });
    await freshMemberships();
    const res = await importAs(CREATOR, file(GAME_KEY, "London 2026"), "?unlisted=false");
    expect(res.statusCode).toBe(201);
    gameId = res.json().gameId;
    firstRevisionId = (await gameRow(gameId)).currentRevisionId;
  });

  beforeEach(freshMemberships);

  afterAll(async () => {
    vi.restoreAllMocks();
    env.ADMIN_DISCORD_IDS = previousAdmins;
    await app?.close();
    await clean();
  });

  describe("importing", () => {
    test("anyone in one of the servers creates unlisted games, recorded as theirs", async () => {
      expect(await gameRow(gameId)).toMatchObject({
        serverId: CASUAL_SERVER_ID,
        unlisted: true,
        createdById: CREATOR,
      });
    });

    test("an update shows the game it would replace, also on a dry run", async () => {
      const res = await importAs(CREATOR, V2, PREVIEW_UPDATE);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: "updated",
        existing: {
          name: "London 2026",
          revision: 1,
          createdByYou: true,
          likelyMistake: false,
          differences: [],
        },
      });
    });

    test("a file that looks like another game is flagged, also without allowUpdate", async () => {
      const paris = file(GAME_KEY, "Paris 2026", [2.2, 48.8, 2.5, 48.95]);
      const res = await importAs(CREATOR, paris, "?dryRun=true");
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({
        code: "GAME_EXISTS",
        existing: {
          likelyMistake: true,
          differences: [
            'Named "London 2026"; this file: "Paris 2026"',
            "Its play area doesn't overlap this file's",
          ],
        },
      });
    });

    test("another creator importing the same id gets a game of their own", async () => {
      const preview = await importAs(RIVAL, file(GAME_KEY, "Rival 2026"), PREVIEW_UPDATE);
      expect([preview.statusCode, preview.json().status]).toEqual([201, "created"]);
      expect(preview.json().existing).toBeUndefined();

      const rivalId = await create(RIVAL, GAME_KEY, "Rival 2026");
      expect(rivalId).not.toBe(gameId);
      expect(await gameRow(rivalId)).toMatchObject({ createdById: RIVAL, ownerScope: RIVAL });
      expect(await gameRow(gameId)).toMatchObject({
        name: "London 2026",
        currentRevisionId: firstRevisionId,
      });
      const again = await importAs(RIVAL, file(GAME_KEY, "Rival v2"), "?allowUpdate=true");
      expect(again.statusCode).toBe(200);
      expect(again.json()).toMatchObject({ status: "updated", gameId: rivalId });
    });

    test("uploads and changes recheck a membership cached over a minute ago", async () => {
      const writes = [
        () => importAs(CREATOR, file(GAME_KEY, "London 2026"), PREVIEW_UPDATE),
        () => rename(CREATOR, gameId, "London 2026"),
      ];
      for (const write of writes) {
        await cacheMembership(CREATOR, EU_SERVER_ID, { cachedAt: new Date(Date.now() - 120_000) });
        // Left the server since.
        vi.mocked(discord.getGuildMember).mockResolvedValueOnce(null);
        expect((await write()).statusCode).toBe(403);
      }
    });

    test("a global admin's import of a creator's id makes the admin's own game; replace reaches the creator's", async () => {
      const own = await importAs(ADMIN, V2, PREVIEW_UPDATE);
      expect([own.statusCode, own.json().status]).toEqual([201, "created"]);

      const preview = await replaceAs(ADMIN, gameId, V2, "?dryRun=true");
      expect(preview.statusCode).toBe(200);
      expect(preview.json()).toMatchObject({
        status: "updated",
        existing: { createdByYou: false, likelyMistake: false },
      });
      expect(preview.json().existing.differences).toEqual(["Created by someone else"]);

      const pin = `?expectedCurrentRevisionId=${preview.json().existing.currentRevisionId}`;
      expect((await replaceAs(ADMIN, gameId, V2, pin)).statusCode).toBe(200);
      expect(await gameRow(gameId)).toMatchObject({ createdById: CREATOR, ownerScope: CREATOR });

      // The creator's own import still finds it, and restores the name.
      const back = await importAs(CREATOR, file(GAME_KEY, "London 2026"), "?allowUpdate=true");
      expect(back.statusCode).toBe(200);
      expect(back.json().gameId).toBe(gameId);
    });

    test("replace and update are for whoever may update the game, while in a server", async () => {
      const replace = (user: string, id = gameId) => replaceAs(user, id, V2, "?dryRun=true");
      expect((await replace(CREATOR)).statusCode).toBe(200);
      expect((await replace(PLAYER)).statusCode).toBe(403);
      const rival = await replace(RIVAL);
      expect([rival.statusCode, rival.json().code]).toEqual([403, "FORBIDDEN"]);
      expect((await replace(CREATOR, "does-not-exist")).statusCode).toBe(404);
      await setEuMember(CREATOR, false);
      expect((await replace(CREATOR)).statusCode).toBe(403);
      expect((await importAs(CREATOR, V2, PREVIEW_UPDATE)).statusCode).toBe(403);
    });

    test("replace ignores the file's id and serverId", async () => {
      const key = `${KEY_PREFIX}replace-target`;
      const targetId = await create(CREATOR, key, "Target 2026");
      const elsewhere = {
        ...file(`${KEY_PREFIX}elsewhere`, "Target 2026 v2"),
        serverId: EU_SERVER_ID,
      };
      const res = await replaceAs(ADMIN, targetId, elsewhere);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: "updated", revision: 2, gameKey: key });
      expect(
        await prisma.game.findUniqueOrThrow({
          where: { id: targetId },
          include: { currentRevision: { select: { definition: true } } },
        }),
      ).toMatchObject({
        serverId: CASUAL_SERVER_ID,
        createdById: CREATOR,
        ownerScope: CREATOR,
        currentRevision: { definition: { id: key, serverId: CASUAL_SERVER_ID } },
      });
      expect(await prisma.game.count({ where: { gameKey: `${KEY_PREFIX}elsewhere` } })).toBe(0);
    });

    test("a replace or update pinned to the previewed revision goes ahead only while that's the current one, from the query or the body", async () => {
      const { currentRevisionId } = (await importAs(CREATOR, V2, PREVIEW_UPDATE)).json().existing;
      expect(currentRevisionId).toBe((await gameRow(gameId)).currentRevisionId);
      const pinned = await importAs(
        CREATOR,
        V2,
        `${PREVIEW_UPDATE}&expectedCurrentRevisionId=${currentRevisionId}`,
      );
      expect([pinned.statusCode, pinned.json().status]).toEqual([200, "updated"]);

      const pin = { expectedCurrentRevisionId: "not-current" };
      for (const res of [
        await replaceAs(CREATOR, gameId, V2, "?expectedCurrentRevisionId=not-current"),
        await replaceAs(CREATOR, gameId, { game: V2, ...pin }),
        await importAs(CREATOR, V2, "?allowUpdate=true&expectedCurrentRevisionId=not-current"),
        await importAs(CREATOR, { game: V2, allowUpdate: true, ...pin }),
      ]) {
        expect([res.statusCode, res.json().code]).toEqual([409, "GAME_CHANGED"]);
      }
      expect((await gameRow(gameId)).name).toBe("London 2026");
    });

    test("a preview of a deleted game doesn't pin the game re-created with its id", async () => {
      const key = `${KEY_PREFIX}recreated`;
      const oldId = await create(CREATOR, key);
      const v2 = file(key, "v2");
      const preview = await importAs(CREATOR, v2, PREVIEW_UPDATE);
      expect(await send.status(ADMIN, `DELETE /games/${oldId}`)).toBe(204);
      await create(CREATOR, key);

      // Both are revision 1; only the id tells them apart.
      const pin = `?allowUpdate=true&expectedCurrentRevisionId=${preview.json().existing.currentRevisionId}`;
      const res = await importAs(CREATOR, v2, pin);
      expect([res.statusCode, res.json().code]).toEqual([409, "GAME_CHANGED"]);
    });

    test("a Casual game without a recorded creator is reached only by replace", async () => {
      const key = `${KEY_PREFIX}legacy`;
      const legacy = await createGame({
        gameKey: key,
        serverId: CASUAL_SERVER_ID,
        name: "Legacy 2026",
        unlisted: true,
        definition: file(key, "Legacy 2026"),
      });
      expect(legacy.ownerScope).toBe("");

      const own = await importAs(CREATOR, file(key, "Legacy 2026"));
      expect([own.statusCode, own.json().status]).toEqual([201, "created"]);
      expect(own.json().gameId).not.toBe(legacy.id);
      expect(await gameRow(legacy.id)).toMatchObject({
        name: "Legacy 2026",
        currentRevisionId: legacy.currentRevisionId,
        createdById: null,
      });

      const v2 = file(key, "Legacy 2026 v2");
      const byAdmin = await replaceAs(ADMIN, legacy.id, v2, "?dryRun=true");
      expect([byAdmin.statusCode, byAdmin.json().status]).toEqual([200, "updated"]);
      expect((await replaceAs(CREATOR, legacy.id, v2, "?dryRun=true")).statusCode).toBe(403);
    });
  });

  describe("visibility", () => {
    test("Casual games are listed only with includeUnlisted: a creator's own, and all for global admins", async () => {
      expect(await listGames(CREATOR, false)).toEqual([]);
      expect(await listGames(ADMIN, false)).toEqual([]);
      const creators = await prisma.game.findMany({
        where: { createdById: CREATOR, archivedAt: null },
      });
      expect((await listGames(CREATOR, true)).sort()).toEqual(creators.map((g) => g.id).sort());
      expect(await listGames(RIVAL, true)).not.toContain(gameId);
      expect(await listGames(PLAYER, true)).not.toContain(gameId);
      expect(await listGames(ADMIN, true)).toContain(gameId);
    });

    test("only the creator and global admins can export the game, also past a role gate the creator lacks or after leaving every server", async () => {
      const key = `${KEY_PREFIX}gated`;
      const visibility = {
        kind: "discord-role",
        guildId: EU_SERVER_ID,
        roleId: "test-casual-gone",
      };
      const created = await importAs(CREATOR, { ...file(key, "Gated 2026"), visibility });
      expect(created.statusCode).toBe(201);
      const gatedId = created.json().gameId;
      expect(await listGames(CREATOR, true)).toContain(gatedId);
      await expectStatuses(send, [
        [CREATOR, `GET /games/${gameId}/export`, 200],
        [ADMIN, `GET /games/${gameId}/export`, 200],
        [RIVAL, `GET /games/${gameId}/export`, 403],
        [PLAYER, `GET /games/${gameId}/export`, 403],
        [CREATOR, `GET /games/${gatedId}/export`, 200],
        [RIVAL, `GET /games/${gatedId}/export`, 403],
      ]);
      // The creator keeps their game after leaving every server.
      await setEuMember(CREATOR, false);
      expect(await listGames(CREATOR, true)).toContain(gameId);
      await expectStatuses(send, [
        [CREATOR, `GET /games/${gameId}/export`, 200],
        [CREATOR, `POST /games/${gameId}/links`, 201],
      ]);
    });
  });

  describe("managing", () => {
    test("Casual games can't be listed, not even by a global admin, and another creator can't manage them", async () => {
      const res = await send(ADMIN, `PATCH /games/${gameId}`, { unlisted: false });
      expect([res.statusCode, res.json().message]).toEqual([
        400,
        "Casual games are always unlisted",
      ]);
      await expectStatuses(send, [
        [CREATOR, `PATCH /games/${gameId}`, 400, { unlisted: false }],
        [RIVAL, `PATCH /games/${gameId}`, 403, { unlisted: true }],
        [RIVAL, `POST /games/${gameId}/links`, 403],
        [RIVAL, `DELETE /games/${gameId}`, 403],
      ]);
    });

    test("the creator renames their game while in a server; others can't", async () => {
      const id = await create(CREATOR, `${KEY_PREFIX}settings`, "Settings 2026");
      expect((await rename(RIVAL, id, "Not Yours")).statusCode).toBe(403);
      expect((await rename(PLAYER, id, "Not Yours")).statusCode).toBe(403);
      await setEuMember(CREATOR, false);
      expect((await rename(CREATOR, id, "After Leaving")).statusCode).toBe(403);
      await setEuMember(CREATOR);

      const own = await rename(CREATOR, id, "Renamed");
      expect(own.statusCode).toBe(200);
      expect(own.json()).toMatchObject({
        status: "updated",
        game: { name: "Renamed", unlisted: true, createdById: CREATOR },
      });
      const admin = await rename(ADMIN, id, "By Admin");
      expect(admin.statusCode).toBe(200);
      expect(admin.json().game).toMatchObject({ name: "By Admin", createdById: CREATOR });
    });

    test("the creator deletes their game, also after leaving every server, as do global admins", async () => {
      const del = async (user: string, suffix: string, inServer = true) => {
        await setEuMember(CREATOR);
        const id = await create(CREATOR, `${KEY_PREFIX}${suffix}`);
        await setEuMember(CREATOR, inServer);
        return await send.status(user, `DELETE /games/${id}`);
      };
      expect(await del(CREATOR, "deleted")).toBe(204);
      expect(await del(CREATOR, "deleted-after-leaving", false)).toBe(204);
      expect(await del(ADMIN, "deleted-by-admin")).toBe(204);
      expect(await del(RIVAL, "not-deleted")).toBe(403);
    });

    test("the creator starts sessions from a game link, not directly", async () => {
      const direct = await send(CREATOR, "POST /sessions", { gameId, name: "Direct" });
      expect(direct.statusCode).toBe(403);
      const { token } = (await send(CREATOR, `POST /games/${gameId}/links`)).json();
      const payload = { name: "From the link", visibility: "private" };
      expect(await send.status(RIVAL, `POST /game-links/${token}/sessions`, payload)).toBe(201);
    });

    // Runs request(token) of a game link while an upload holds the game's lock,
    // having pruned the revision the request read, until the request waits on it.
    async function duringUpload(
      key: string,
      waitingOn: string,
      request: (token: string) => Promise<LightMyRequestResponse>,
    ) {
      const id = await create(CREATOR, key, "Earlier");
      const link = await send(CREATOR, `POST /games/${id}/links`);
      let res!: Promise<LightMyRequestResponse>;
      let revisionId = "";
      await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "Game" WHERE id = ${id} FOR UPDATE`;
        const next = await tx.gameRevision.create({
          data: { gameId: id, revision: 2, checksum: `${key}-2`, definition: file(key, "Later") },
        });
        revisionId = next.id;
        await tx.game.update({
          where: { id },
          data: { currentRevisionId: next.id, name: "Later" },
        });
        await pruneGame(tx, id);
        res = request(link.json().token);
        await vi.waitFor(
          async () => {
            const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE ${waitingOn}`;
            expect(waiting).toBeGreaterThan(0);
          },
          { interval: 10 },
        );
      });
      return { res: await res, revisionId };
    }

    test("a link start waiting on an upload that prunes the revision it read pins the new one", async () => {
      const payload = { name: "During the upload", visibility: "private" };
      const { res, revisionId } = await duringUpload(
        `${KEY_PREFIX}link-start`,
        '%"archivedAt" IS NULL FOR SHARE%',
        (token) => send(PLAYER, `POST /game-links/${token}/sessions`, payload),
      );
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({
        gameName: "Later",
        gameRevisionId: revisionId,
        sessionRevision: 2,
        currentRevision: 2,
        hasNewerRevision: false,
      });
    });

    test("a local open waiting on an upload that prunes the revision serves the new one", async () => {
      const { res } = await duringUpload(
        `${KEY_PREFIX}local-open`,
        "%UPDATE%localOpens%",
        (token) => send(null, `GET /game-links/${token}/definition`),
      );
      expect([res.statusCode, res.json().name]).toEqual([200, "Later"]);
    });
  });

  describe("limits", () => {
    const savedCasual = { ...CASUAL_LIMITS };
    const savedWrite = { ...WRITE_LIMIT };
    const limitedKey = (suffix: string) => `${KEY_PREFIX}limited-${suffix}`;
    const createLimited = (suffix: string) => create(LIMITED, limitedKey(suffix), suffix);
    const preview = (suffix: string, user = LIMITED) =>
      importAs(user, file(limitedKey(suffix), suffix), "?dryRun=true");
    // A file about `points` hiding zones big, which compression can't shrink.
    const sized = (suffix: string, points: number) => {
      const def = file(limitedKey(suffix), suffix);
      def.hidingZones.features.features = Array.from({ length: points }, () => ({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: [-0.5 + Math.random() * 0.8, 51.3 + Math.random() * 0.4],
        },
      }));
      return def;
    };
    const storedBytes = async () => {
      const [{ bytes }] = await prisma.$queryRaw<{ bytes: bigint }[]>`
        SELECT COALESCE(SUM(pg_column_size(r.definition)), 0)::bigint AS bytes
        FROM "GameRevision" r JOIN "Game" g ON g.id = r."gameId"
        WHERE g."serverId" = ${CASUAL_SERVER_ID} AND g."createdById" = ${LIMITED}`;
      return Number(bytes);
    };
    const sessionOn = async (id: string, revision = 1) =>
      createSession(
        {
          id,
          serverId: CASUAL_SERVER_ID,
          currentRevisionId: (
            await prisma.gameRevision.findFirstOrThrow({ where: { gameId: id, revision } })
          ).id,
        },
        LIMITED,
      );
    // A raw request to the listening app, to send its body slowly or not at all.
    const rawImport = async (contentLength: number) => {
      if (!app.server.listening) await app.listen({ port: 0, host: "127.0.0.1" });
      const { port } = app.server.address() as { port: number };
      const req = request({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/games/import?dryRun=true",
        headers: {
          ...as(LIMITED),
          "content-type": "application/json",
          "content-length": contentLength,
        },
      });
      req.on("error", () => {});
      return req;
    };
    const rateLimited = (message: string) => ({ code: "RATE_LIMITED", message });

    beforeEach(async () => {
      const where = { createdById: LIMITED };
      await prisma.gameSession.deleteMany({ where: { game: where } });
      await prisma.game.updateMany({ where, data: { currentRevisionId: null } });
      await prisma.game.deleteMany({ where });
    });

    afterEach(() => {
      vi.restoreAllMocks();
      onlyServers([EU_SERVER_ID, CASUAL_SERVER_ID]);
      Object.assign(CASUAL_LIMITS, savedCasual);
      Object.assign(WRITE_LIMIT, savedWrite);
    });

    test("the game cap refuses a new game, on the preview too, but not an update or a deleted game's place", async () => {
      CASUAL_LIMITS.games = 2;
      const first = await createLimited("a");
      await createLimited("b");
      for (const query of ["?dryRun=true", ""]) {
        const res = await importAs(LIMITED, file(limitedKey("c"), "C"), query);
        expect(res.statusCode).toBe(409);
        expect(res.json()).toMatchObject({
          code: "CASUAL_GAME_LIMIT",
          message: "You already have 2 Casual games. Delete one to upload another.",
        });
      }
      const update = await importAs(LIMITED, file(limitedKey("a"), "A v2"), "?allowUpdate=true");
      expect(update.statusCode).toBe(200);

      // A deleted game stops counting, also while a session keeps it.
      await sessionOn(first, 2);
      expect(await send.status(LIMITED, `DELETE /games/${first}`)).toBe(204);
      const [c, d] = await Promise.all(
        ["c", "d"].map((suffix) => importAs(LIMITED, file(limitedKey(suffix), suffix))),
      );
      expect([c.statusCode, d.statusCode].sort()).toEqual([201, 409]);
      expect(await prisma.game.count({ where: { createdById: LIMITED, archivedAt: null } })).toBe(
        2,
      );

      // Global admins have none.
      CASUAL_LIMITS.games = 0;
      expect((await preview("admin", ADMIN)).statusCode).toBe(201);
    });

    test("the storage cap counts deleted games' revisions sessions still use, and refuses with nothing written", async () => {
      const doomed = await createLimited("doomed");
      const session = await sessionOn(doomed);
      await send(LIMITED, `DELETE /games/${doomed}`);
      const kept = await createLimited("kept");
      CASUAL_LIMITS.bytes = await storedBytes();
      for (const write of [
        () => importAs(LIMITED, file(limitedKey("new"), "New")),
        () => replaceAs(LIMITED, kept, sized("kept", 50)),
        () => rename(LIMITED, kept, "Kept, with a longer name"),
      ]) {
        const res = await write();
        expect([res.statusCode, res.json().code]).toEqual([413, "CASUAL_STORAGE_LIMIT"]);
        expect(res.json().message).toMatch(
          /^This would bring your Casual games to \d+ MB, over the \d+ MB allowed\. Versions that existing sessions still use count toward it\./,
        );
      }
      expect(await prisma.game.count({ where: { createdById: LIMITED } })).toBe(2);
      expect(await prisma.gameRevision.count({ where: { gameId: kept } })).toBe(1);
      expect(
        await prisma.auditLog.count({ where: { targetId: kept, action: "game.revision" } }),
      ).toBe(0);

      // Global admins aren't capped.
      expect((await replaceAs(ADMIN, kept, sized("kept", 50))).statusCode).toBe(200);

      // The session's end frees the deleted game's bytes.
      expect(await send.status(LIMITED, `DELETE /sessions/${session.id}`)).toBe(204);
      expect(await prisma.game.findUnique({ where: { id: doomed } })).toBeNull();
      CASUAL_LIMITS.bytes = (await storedBytes()) + 1024;
      await createLimited("new");
    });

    test("a revision no session uses any more is freed when the cap would refuse another game", async () => {
      const res = await importAs(LIMITED, sized("stale", 200));
      expect(res.statusCode).toBe(201);
      const first = res.json().gameId;
      const session = await sessionOn(first);
      await importAs(LIMITED, file(limitedKey("stale"), "Stale v2"), "?allowUpdate=true");
      // Its session went without a prune (e.g. that prune failed).
      await prisma.gameSession.delete({ where: { id: session.id } });
      expect(await prisma.gameRevision.count({ where: { gameId: first } })).toBe(2);

      CASUAL_LIMITS.bytes = await storedBytes();
      await createLimited("other");
      const left = await prisma.gameRevision.findMany({ where: { gameId: first } });
      expect(left.map((r) => r.revision)).toEqual([2]);
    });

    test("uploads, previews, renames and link changes share a rate limit; global admins have none", async () => {
      const id = await createLimited("rated");
      WRITE_LIMIT.requests = 2;
      expect((await preview("rated-2")).statusCode).toBe(201);
      for (const res of [
        await preview("rated-2"),
        await send(LIMITED, `POST /games/${id}/links`),
        await send(LIMITED, `PATCH /games/${id}/settings`, { baseRevisionId: "any", name: "R" }),
        await send(LIMITED, `DELETE /games/${id}/links/any`),
      ]) {
        expect(res.statusCode).toBe(429);
        expect(res.json()).toMatchObject(
          rateLimited("Too many uploads or changes in a short time. Try again in 10 minutes."),
        );
      }
      for (let i = 0; i < 3; i++) expect((await preview("admin", ADMIN)).statusCode).toBe(201);
    });

    test("an upload in progress holds a slot until it ends, also by a parse error or an abort", async () => {
      WRITE_LIMIT.inFlightPerUser = 1;
      const broken = await send(LIMITED, "POST /games/import?dryRun=true", "{ not json", {
        "content-type": "application/json",
      });
      expect(broken.statusCode).toBe(400);
      expect((await preview("slot")).statusCode).toBe(201);

      // Headers sent, body still coming.
      const slow = await rawImport(100_000);
      slow.write("{");
      // Synchronous, so it can't take the slot from the request.
      const slotTaken = () => {
        try {
          acquireUploadSlot(LIMITED)();
          return false;
        } catch {
          return true;
        }
      };
      await vi.waitFor(() => expect(slotTaken()).toBe(true), { interval: 10 });
      const res = await preview("slot");
      expect(res.statusCode).toBe(429);
      expect(res.json()).toMatchObject(
        rateLimited(
          "Another upload is still being processed. Wait for it to finish and try again.",
        ),
      );
      slow.destroy();
      await vi.waitFor(() => expect(slotTaken()).toBe(false), { interval: 10 });
      expect((await preview("slot")).statusCode).toBe(201);
    });

    test("a client gone after sending its whole body frees the slot once the upload ends", async () => {
      WRITE_LIMIT.inFlightPerUser = 1;
      const findServer = prisma.server.findUnique.bind(prisma.server);
      let handling = false;
      let proceed = () => {};
      const paused = new Promise<void>((resolve) => (proceed = resolve));
      // The import's first query, so the handler waits with the body read.
      vi.spyOn(prisma.server, "findUnique").mockImplementationOnce(((
        args: Parameters<typeof findServer>[0],
      ) => {
        handling = true;
        return paused.then(() => findServer(args));
      }) as never);
      const body = JSON.stringify(file(limitedKey("complete"), "Complete"));
      let raw: { complete: boolean; aborted: boolean } | undefined;
      app.server.once("request", (req, res) => {
        res.once("close", () => (raw = { complete: req.complete, aborted: req.aborted }));
      });
      const gone = await rawImport(Buffer.byteLength(body));
      gone.end(body);
      try {
        await vi.waitFor(() => expect(handling).toBe(true), { interval: 10 });
        gone.destroy();
        await vi.waitFor(() => expect(raw).toEqual({ complete: true, aborted: false }), {
          interval: 10,
        });
        proceed();
        await vi.waitFor(async () => expect((await preview("next")).statusCode).toBe(201), {
          interval: 10,
        });
      } finally {
        proceed();
      }
    });

    test("a client gone while its login is checked doesn't keep a slot or use a request", async () => {
      WRITE_LIMIT.inFlightPerUser = 1;
      WRITE_LIMIT.requests = 1;
      const findSession = prisma.authSession.findUnique.bind(prisma.authSession);
      let resolving = false;
      let proceed = () => {};
      const paused = new Promise<void>((resolve) => (proceed = resolve));
      let lookupDone: Promise<unknown> | undefined;
      const spy = vi.spyOn(prisma.authSession, "findUnique").mockImplementationOnce(((
        args: Parameters<typeof findSession>[0],
      ) => {
        resolving = true;
        lookupDone = paused.then(() => findSession(args));
        return lookupDone;
      }) as never);
      let closed = false;
      app.server.once("request", (req) => {
        req.once("close", () => (closed = true));
      });
      const gone = await rawImport(100_000);
      gone.write("{");
      try {
        await vi.waitFor(() => expect(resolving).toBe(true), { interval: 10 });
        gone.destroy();
        await vi.waitFor(() => expect(closed).toBe(true), { interval: 10 });
        proceed();
        await lookupDone;
        await vi.waitFor(
          () => {
            acquireUploadSlot(LIMITED)();
          },
          { interval: 10 },
        );
      } finally {
        proceed();
        spy.mockRestore();
      }
      expect((await preview("gone")).statusCode).toBe(201);
    });
  });

  describe("servers", () => {
    test("the role routes use the management guild's roles, for global admins only", async () => {
      vi.mocked(discord.getGuildRoles).mockClear();
      const res = await send(ADMIN, `GET /servers/${CASUAL_SERVER_ID}/roles`);
      expect(res.statusCode).toBe(200);
      expect(discord.getGuildRoles).toHaveBeenCalledWith(
        EU_SERVER_ID,
        expect.anything(),
        expect.anything(),
      );
      expect(res.json().roles.map((r: { id: string }) => r.id)).toEqual([
        CREATOR_ROLE,
        MAPPED_ROLE,
      ]);
      expect(await send.status(CREATOR, `GET /servers/${CASUAL_SERVER_ID}/roles`)).toBe(403);
    });

    test("only games.create can be granted on Casual", async () => {
      const grant = (permission: string) =>
        send(ADMIN, `POST /servers/${CASUAL_SERVER_ID}/roles`, {
          discordRoleId: MAPPED_ROLE,
          permission,
        });
      for (const permission of ["games.edit", "games.delete", "server.admin"]) {
        const res = await grant(permission);
        expect(res.statusCode).toBe(400);
        expect(res.json().message).toMatch(/Only games\.create/);
      }
      expect((await grant("games.create")).statusCode).toBe(200);
    });
  });
});
