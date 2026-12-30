import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { FastifyInstance } from "fastify";
import prisma from "../lib/prisma.js";
import { registerCompression } from "../lib/compression.js";
import {
  addRevision,
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  expectStatuses,
  gameFile,
  grantRole,
  sender,
  signIn,
  type Send,
} from "../test/helpers.js";
import { gameRoutes } from "./games.js";
import { gameImportRoutes } from "./game-imports.js";
import { gameLinkManagementRoutes, gameLinkRoutes } from "./game-links.js";
import { sessionRoutes } from "./sessions.js";

const MANAGER = "test-glink-manager"; // games.create and games.edit
const PLAYER = "test-glink-player"; // server member without game permissions
const OUTSIDER = "test-glink-outsider"; // not in the server
const SERVER_ID = "test-glink-server";
const MANAGER_ROLE = "test-glink-manager-role";
const LISTED = "test-glink-listed";
const UNLISTED = "test-glink-unlisted";
const clean = () =>
  cleanup({
    users: [MANAGER, PLAYER, OUTSIDER],
    servers: [SERVER_ID],
    games: { id: { in: [LISTED, UNLISTED] } },
  });

describe("unlisted games and game links", () => {
  let app: FastifyInstance;
  let send: Send;

  beforeAll(async () => {
    await clean();
    app = await buildApp(
      {
        "/games": [gameRoutes, gameImportRoutes, gameLinkManagementRoutes],
        "/game-links": gameLinkRoutes,
        "/sessions": sessionRoutes,
      },
      registerCompression,
    );
    send = sender(app, await signIn(app, [MANAGER, PLAYER, OUTSIDER]));
    await createServer(SERVER_ID, "Game Link Server");
    await grantRole(SERVER_ID, MANAGER_ROLE, ["games.create", "games.edit"]);
    for (const [id, name, unlisted] of [
      [LISTED, "Listed", false],
      [UNLISTED, "Unlisted", true],
    ] as const) {
      await createGame({ id, gameKey: id, serverId: SERVER_ID, name, unlisted });
    }
  });

  // Fresh membership caches, so no request reaches Discord.
  beforeEach(async () => {
    await Promise.all([
      cacheMembership(MANAGER, SERVER_ID, { roles: [MANAGER_ROLE] }),
      cacheMembership(PLAYER, SERVER_ID),
      cacheMembership(OUTSIDER, SERVER_ID, { isMember: false }),
      prisma.game.update({ where: { id: UNLISTED }, data: { unlisted: true } }),
    ]);
  });

  afterAll(async () => {
    await app?.close();
    await clean();
  });

  const listGames = async (user: string, includeUnlisted = false) => {
    const query = includeUnlisted ? "&includeUnlisted=true" : "";
    const res = await send(user, `GET /games?serverId=${SERVER_ID}${query}`);
    expect(res.statusCode).toBe(200);
    return res.json().games.map((g: { id: string; unlisted: boolean }) => [g.id, g.unlisted]);
  };
  const createLink = async (gameId: string) => {
    const res = await send(MANAGER, `POST /games/${gameId}/links`);
    expect(res.statusCode).toBe(201);
    return res.json() as { id: string; token: string; createdByDisplayName: string };
  };
  const startFromLink = (token: string, user: string) =>
    send(user, `POST /game-links/${token}/sessions`, {
      name: "From link",
      visibility: "private",
    });
  const revoke = (gameId: string, linkId: string) =>
    send(MANAGER, `DELETE /games/${gameId}/links/${linkId}`);
  const linkIds = async (gameId: string) =>
    (await send(MANAGER, `GET /games/${gameId}/links`))
      .json()
      .links.map((l: { id: string }) => l.id);
  const setUnlisted = (user: string, gameId: string, unlisted: boolean) =>
    send(user, `PATCH /games/${gameId}`, { unlisted });

  test("unlisted games are left out of game lists, except the games page's for game managers", async () => {
    // The session picker's catalog, for everyone, and the games page.
    for (const [user, includeUnlisted] of [
      [PLAYER, false],
      [MANAGER, false],
      [PLAYER, true],
    ] as const) {
      expect(await listGames(user, includeUnlisted)).toEqual([[LISTED, false]]);
    }
    expect(await listGames(MANAGER, true)).toEqual([
      [LISTED, false],
      [UNLISTED, true],
    ]);
  });

  test("nobody starts sessions of an unlisted game directly; only game managers read its definitions or manage its links", async () => {
    const direct = { gameId: UNLISTED, name: "Direct", visibility: "private" };
    const { id } = await createLink(UNLISTED);
    await expectStatuses(send, [
      [PLAYER, "POST /sessions", 403, direct],
      [MANAGER, "POST /sessions", 403, direct],
      [PLAYER, `GET /games/${UNLISTED}/export`, 403],
      [MANAGER, `GET /games/${UNLISTED}/export`, 200],
      [PLAYER, `GET /games/${UNLISTED}/links`, 403],
      [PLAYER, `POST /games/${UNLISTED}/links`, 403],
      [PLAYER, `DELETE /games/${UNLISTED}/links/${id}`, 403],
    ]);
  });

  test("game managers can list and unlist a game; others cannot", async () => {
    expect((await setUnlisted(PLAYER, LISTED, true)).statusCode).toBe(403);
    const res = await setUnlisted(MANAGER, LISTED, true);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: LISTED, unlisted: true });
    expect(await listGames(PLAYER)).toEqual([]);

    expect((await setUnlisted(MANAGER, LISTED, false)).json()).toMatchObject({ unlisted: false });
    // A repeat changes nothing and is not logged.
    expect((await setUnlisted(MANAGER, LISTED, false)).json()).toMatchObject({ unlisted: false });
    expect(await listGames(PLAYER)).toEqual([[LISTED, false]]);
    const logged = await prisma.auditLog.findMany({
      where: { targetId: LISTED, action: "game.listing" },
      orderBy: { createdAt: "asc" },
    });
    expect(logged.map((e) => [e.actorId, e.details])).toEqual([
      [MANAGER, { unlisted: true }],
      [MANAGER, { unlisted: false }],
    ]);
  });

  test("a link starts sessions for anyone (game managers too), survives listing changes, and stops when revoked", async () => {
    const link = await createLink(UNLISTED);
    expect(link).toMatchObject({
      createdByDisplayName: `@${MANAGER}`,
      createdByCard: {
        displayName: `${MANAGER} name`,
        avatarUrl: "https://example.com/a.png",
        servers: ["Game Link Server"],
      },
    });
    expect((await send(null, `GET /game-links/${link.token}`)).json()).toEqual({
      valid: true,
      gameName: "Unlisted",
      serverName: "Game Link Server",
    });

    // None of them can start a session of the unlisted game directly.
    for (const user of [PLAYER, OUTSIDER, MANAGER]) {
      const res = await startFromLink(link.token, user);
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ gameId: UNLISTED, role: "creator", name: "From link" });
      const session = await prisma.gameSession.findUniqueOrThrow({ where: { id: res.json().id } });
      expect(session.gameLinkId).toBe(link.id);
      // The session's participant can load its pinned revision.
      const url = `/games/revisions/${session.gameRevisionId}?sessionId=${session.id}`;
      expect(await send.status(user, `GET ${url}`)).toBe(200);
    }

    // Listing or unlisting the game leaves the link alone.
    for (const unlisted of [false, true]) {
      await setUnlisted(MANAGER, UNLISTED, unlisted);
      expect((await startFromLink(link.token, OUTSIDER)).statusCode).toBe(201);
    }
    expect(await linkIds(UNLISTED)).toContain(link.id);

    expect((await revoke(UNLISTED, link.id)).statusCode).toBe(204);
    expect((await send(null, `GET /game-links/${link.token}`)).json()).toEqual({ valid: false });
    expect((await startFromLink(link.token, OUTSIDER)).statusCode).toBe(404);
    expect(await linkIds(UNLISTED)).not.toContain(link.id);
    // Revoking twice is a 404.
    expect((await revoke(UNLISTED, link.id)).statusCode).toBe(404);
    const logged = await prisma.auditLog.findMany({
      where: { details: { equals: { linkId: link.id } } },
      orderBy: { createdAt: "asc" },
    });
    expect(logged.map((e) => [e.action, e.actorId, e.targetId])).toEqual([
      ["link.create", MANAGER, UNLISTED],
      ["link.revoke", MANAGER, UNLISTED],
    ]);
  });

  test("the link list, which holds tokens, is never compressed", async () => {
    // Enough links for the list to pass the compression threshold.
    await Promise.all(Array.from({ length: 10 }, () => createLink(LISTED)));
    const list = await send(MANAGER, `GET /games/${LISTED}/links`, undefined, {
      "accept-encoding": "br, gzip",
    });
    expect(list.statusCode).toBe(200);
    expect(list.rawPayload.length).toBeGreaterThan(1024);
    expect(list.headers["content-encoding"]).toBeUndefined();
  });

  test("links are per game, and work for listed games too", async () => {
    const link = await createLink(LISTED);
    const res = await startFromLink(link.token, OUTSIDER);
    expect([res.statusCode, res.json().gameId]).toEqual([201, LISTED]);
    expect((await revoke(UNLISTED, link.id)).statusCode).toBe(404);
    expect((await startFromLink(link.token, OUTSIDER)).statusCode).toBe(201);
  });

  test("an unknown link is invalid", async () => {
    expect((await send(null, "GET /game-links/nope")).json()).toEqual({ valid: false });
    expect((await startFromLink("nope", PLAYER)).statusCode).toBe(404);
    expect(await send.status(null, "GET /game-links/nope/definition")).toBe(404);
  });

  test("an active link serves its current game definition without auth, supports ETag, and stops when revoked", async () => {
    const link = await createLink(UNLISTED);
    const opens = async () =>
      (await prisma.game.findUniqueOrThrow({ where: { id: UNLISTED } })).localOpens;
    const before = await opens();
    const url = `/game-links/${link.token}/definition`;
    const first = await send(null, `GET ${url}`);
    expect(first.statusCode).toBe(200);
    expect(first.headers["cache-control"]).toBe("no-cache");
    expect(first.headers.etag).toBeTruthy();
    expect(first.json()).toEqual({ id: UNLISTED, name: "Unlisted", serverId: SERVER_ID });

    // A matching ETag, strong or weakened by a proxy, is a 304.
    const cached = await send(null, `GET ${url}`, undefined, {
      "if-none-match": `W/${first.headers.etag}`,
    });
    expect([cached.statusCode, cached.headers["cache-control"]]).toEqual([304, "no-cache"]);
    // Both downloads count as local opens.
    expect(await opens()).toBe(before + 2);

    await revoke(UNLISTED, link.id);
    expect(await send.status(null, `GET ${url}`)).toBe(404);
  });

  test("a session started from a link can upgrade while the link is active", async () => {
    const link = await createLink(UNLISTED);
    const { id } = (await startFromLink(link.token, OUTSIDER)).json();
    await addRevision(UNLISTED, { id: UNLISTED });
    const upgrade = () => send(OUTSIDER, `POST /sessions/${id}/upgrade-revision`);
    const res = await upgrade();
    expect([res.statusCode, res.json().status, res.json().newRevision]).toEqual([
      200,
      "upgraded",
      2,
    ]);
    await revoke(UNLISTED, link.id);
    await addRevision(UNLISTED, { id: UNLISTED });
    expect((await upgrade()).statusCode).toBe(403);
  });

  test("an import can create a game unlisted, and leaves an existing game's listing alone", async () => {
    const gameKey = "test-glink-imported";
    await prisma.game.deleteMany({ where: { gameKey } });
    const file = (name: string) => gameFile({ id: gameKey, name, serverId: SERVER_ID });
    const create = await send(MANAGER, "POST /games/import?unlisted=true", file("Imported"));
    expect(create.statusCode, create.body).toBe(201);
    const id = create.json().gameId;
    expect((await prisma.game.findUniqueOrThrow({ where: { id } })).unlisted).toBe(true);
    // Links are addressed by the game's id only.
    expect(await send.status(MANAGER, `GET /games/${gameKey}/links`)).toBe(404);

    await prisma.game.update({ where: { id }, data: { unlisted: false } });
    const query = "?unlisted=true&allowUpdate=true";
    const update = await send(MANAGER, `POST /games/import${query}`, file("Imported v2"));
    expect(update.statusCode, update.body).toBe(200);
    expect((await prisma.game.findUniqueOrThrow({ where: { id } })).unlisted).toBe(false);
  });
});
