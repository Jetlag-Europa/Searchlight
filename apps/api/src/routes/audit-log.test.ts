import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

// Roles come from fresh membership caches, so Discord is only asked for role names.
vi.mock("../lib/discord-client.js", () => ({
  discord: {
    getGuildMember: vi.fn().mockResolvedValue(null),
    getGuildRoles: vi.fn().mockResolvedValue([
      { id: "r1", name: "Mods" },
      { id: "test-audit-server", name: "@everyone" },
    ]),
  },
}));

import { readFile } from "node:fs/promises";
import type { FastifyInstance } from "fastify";
import { CASUAL_SERVER_ID, type AuditLogFilters, type AuditLogResponse } from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { discord } from "../lib/discord-client.js";
import { importGameDefinition } from "../games/import-service.js";
import {
  buildApp,
  cacheMembership,
  cleanup,
  createServer,
  expectStatuses,
  gameFile,
  grantRole,
  sender,
  signIn,
  type Send,
} from "../test/helpers.js";
import { auditLogRoutes } from "./audit-log.js";
import { gameRoutes } from "./games.js";
import { serverRoutes } from "./servers.js";

const SERVER_ID = "test-audit-server";
const OTHER_SERVER_ID = "test-audit-other";
const ADMIN_ROLE = "test-audit-admin-role";
const MANAGER_ROLE = "test-audit-manager-role";
const GLOBAL_ADMIN = "test-audit-global";
const SERVER_ADMIN = "test-audit-server-admin";
const MANAGER = "test-audit-manager"; // games.create, no server.admin
const MEMBER = "test-audit-member";
const USERS = [GLOBAL_ADMIN, SERVER_ADMIN, MANAGER, MEMBER];
const GAME_KEY = "test-audit-game";
const GONE = "test-audit-gone"; // a server and a user without rows

const definition = (name: string) => gameFile({ id: GAME_KEY, name, serverId: SERVER_ID });
const clean = () =>
  cleanup({
    users: USERS,
    servers: [SERVER_ID, OTHER_SERVER_ID, GONE],
    games: { gameKey: { startsWith: GAME_KEY } },
  });

describe("/audit-log", () => {
  let app: FastifyInstance;
  let send: Send;
  const previousAdmins = env.ADMIN_DISCORD_IDS;

  beforeAll(async () => {
    await clean();
    env.ADMIN_DISCORD_IDS = GLOBAL_ADMIN;
    app = await buildApp({
      "/audit-log": auditLogRoutes,
      "/games": gameRoutes,
      "/servers": serverRoutes,
    });
    send = sender(app, await signIn(app, USERS));
    await createServer(SERVER_ID, "Audit Server");
    await createServer(OTHER_SERVER_ID, "Audit Other");
    await createServer(CASUAL_SERVER_ID, "Casual Games");
    await grantRole(SERVER_ID, ADMIN_ROLE, ["server.admin"]);
    await grantRole(SERVER_ID, MANAGER_ROLE, ["games.create"]);
    await cacheMembership([GLOBAL_ADMIN, MEMBER], SERVER_ID);
    await cacheMembership(SERVER_ADMIN, SERVER_ID, { roles: [ADMIN_ROLE] });
    await cacheMembership(MANAGER, SERVER_ID, { roles: [MANAGER_ROLE] });
    await cacheMembership(SERVER_ADMIN, OTHER_SERVER_ID, { isMember: false });
  });

  afterAll(async () => {
    env.ADMIN_DISCORD_IDS = previousAdmins;
    await app?.close();
    await clean();
  });

  const read = (userId: string, query = "") => send(userId, `GET /audit-log${query}`);
  const actions = async (userId: string, query: string) => {
    const res = await read(userId, query);
    expect(res.statusCode).toBe(200);
    return (res.json() as AuditLogResponse).entries.map((e) => e.action);
  };

  test("logs game and role changes, and keeps them once the game is deleted", async () => {
    const actor = { userId: SERVER_ADMIN, canCreateGames: () => true, canEditGames: () => true };
    const created = await importGameDefinition({ raw: definition("First"), actor });
    await importGameDefinition({ raw: definition("Second"), actor, allowUpdate: true });

    const roles = `/servers/${SERVER_ID}/roles`;
    const grant = (discordRoleId = "r1") =>
      send.status(SERVER_ADMIN, `POST ${roles}`, { discordRoleId, permission: "games.create" });
    const revoke = () => send.status(SERVER_ADMIN, `DELETE ${roles}/r1/permissions/games.create`);
    // The repeats change nothing and are not logged.
    expect([await grant(), await grant(), await revoke(), await revoke()]).toEqual([
      200, 200, 204, 204,
    ]);
    // Not a role of the server, and @everyone (the guild's id): refused, stored and logged nowhere.
    expect([await grant("1999999999999999999"), await grant(SERVER_ID)]).toEqual([400, 400]);
    expect(
      await prisma.rolePermission.count({
        where: { serverId: SERVER_ID, discordRoleId: { in: ["1999999999999999999", SERVER_ID] } },
      }),
    ).toBe(0);

    expect(await send.status(GLOBAL_ADMIN, `DELETE /games/${created.gameId}`)).toBe(204);

    const res = await read(SERVER_ADMIN, `?serverId=${SERVER_ID}`);
    expect(res.statusCode).toBe(200);
    const { entries, nextCursor } = res.json() as AuditLogResponse;
    expect(nextCursor).toBeNull();
    expect(entries.map((e) => [e.action, e.actorId, e.targetName])).toEqual([
      ["game.delete", GLOBAL_ADMIN, "Second"],
      ["role.revoke", SERVER_ADMIN, "Mods"],
      ["role.grant", SERVER_ADMIN, "Mods"],
      ["game.revision", SERVER_ADMIN, "Second"],
      ["game.create", SERVER_ADMIN, "First"],
    ]);
    expect(entries[3]).toMatchObject({
      serverName: "Audit Server",
      actorName: `@${SERVER_ADMIN}`,
      actorCard: {
        displayName: `${SERVER_ADMIN} name`,
        avatarUrl: "https://example.com/a.png",
        servers: ["Audit Server"],
      },
      targetId: created.gameId,
      details: { revision: 2, source: "api", name: { from: "First", to: "Second" } },
    });
    expect(entries[2].details).toEqual({ permission: "games.create" });
  });

  test("filters by action, actor and game, and lists what there is to filter by", async () => {
    const filters = await read(SERVER_ADMIN, `/filters?serverId=${SERVER_ID}`);
    expect(filters.statusCode).toBe(200);
    const { servers, actors, games } = filters.json() as AuditLogFilters;
    // Only the global log picks a server.
    expect(servers).toEqual([]);
    const global = (await read(GLOBAL_ADMIN, "/filters")).json() as AuditLogFilters;
    expect(global.servers).toContainEqual({ id: SERVER_ID, name: "Audit Server" });
    expect(actors).toHaveLength(2);
    expect(actors).toEqual(
      expect.arrayContaining([
        { id: SERVER_ADMIN, name: `@${SERVER_ADMIN}` },
        { id: GLOBAL_ADMIN, name: `@${GLOBAL_ADMIN}` },
      ]),
    );
    // The deleted game, by its latest name.
    expect(games).toEqual([
      { id: expect.any(String), name: "Second, deleted", serverId: SERVER_ID },
    ]);

    const filtered = (query: string) => actions(SERVER_ADMIN, `?serverId=${SERVER_ID}${query}`);
    expect(await filtered("&action=role.grant")).toEqual(["role.grant"]);
    expect(await filtered(`&actorId=${GLOBAL_ADMIN}`)).toEqual(["game.delete"]);
    expect(await filtered(`&targetId=${games[0].id}`)).toEqual([
      "game.delete",
      "game.revision",
      "game.create",
    ]);

    await expectStatuses(send, [
      [MEMBER, `GET /audit-log/filters?serverId=${SERVER_ID}`, 403],
      [SERVER_ADMIN, "GET /audit-log/filters", 403],
    ]);
  });

  test("a server's log is for its server admins; the whole log and Casual Games' for global admins", async () => {
    const log = "/audit-log";
    await expectStatuses(send, [
      [MEMBER, `GET ${log}?serverId=${SERVER_ID}`, 403],
      [SERVER_ADMIN, `GET ${log}?serverId=${OTHER_SERVER_ID}`, 403],
      [SERVER_ADMIN, `GET ${log}?serverId=${CASUAL_SERVER_ID}`, 403],
      [SERVER_ADMIN, `GET ${log}?serverId=test-audit-missing`, 403],
      [SERVER_ADMIN, `GET ${log}`, 403],
      [GLOBAL_ADMIN, `GET ${log}?serverId=${CASUAL_SERVER_ID}`, 200],
      [GLOBAL_ADMIN, `GET ${log}`, 200],
      [null, `GET ${log}`, 401],
    ]);
  });

  test("pages newest first, through entries made at the same moment", async () => {
    const createdAt = new Date();
    await prisma.auditLog.createMany({
      data: [1, 2, 3].map((n) => ({
        serverId: OTHER_SERVER_ID,
        action: "game.delete",
        targetId: `t${n}`,
        targetName: `T${n}`,
        details: {},
        createdAt,
      })),
    });
    const page = async (query: string) =>
      (
        await read(GLOBAL_ADMIN, `?serverId=${OTHER_SERVER_ID}&limit=2${query}`)
      ).json() as AuditLogResponse;

    const first = await page("");
    expect(first.entries).toHaveLength(2);
    const second = await page(`&before=${first.nextCursor}`);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.entries, ...second.entries].map((e) => e.id);
    expect(ids).toEqual([...ids].sort().reverse());
    expect(new Set(ids).size).toBe(3);
    expect(second.entries[0]).toMatchObject({ actorId: null, actorName: null });

    await expectStatuses(send, [
      [GLOBAL_ADMIN, "GET /audit-log?limit=101", 400],
      [GLOBAL_ADMIN, "GET /audit-log?before=nope", 400],
      // Another server's entry is no cursor here.
      [GLOBAL_ADMIN, `GET /audit-log?serverId=${SERVER_ID}&before=${first.nextCursor}`, 400],
    ]);
  });
  test("shows entries of servers and users that are gone, without their names", async () => {
    await prisma.auditLog.create({
      data: {
        serverId: GONE,
        actorId: GONE,
        action: "game.delete",
        targetId: GONE,
        targetName: "T",
        details: {},
      },
    });
    const { entries } = (await read(GLOBAL_ADMIN)).json() as AuditLogResponse;
    expect(entries.find((e) => e.targetId === GONE)).toMatchObject({
      serverName: null,
      actorName: null,
      actorCard: null,
    });
    const { actors } = (await read(GLOBAL_ADMIN, "/filters")).json() as AuditLogFilters;
    expect(actors).toContainEqual({ id: GONE, name: null });
  });

  describe("a game's history", () => {
    let casualGameId: string;
    let serverGameId: string;
    let roleEntryId: string;

    const entry = (serverId: string, targetId: string, action: string, minutesAgo: number) =>
      prisma.auditLog.create({
        data: {
          serverId,
          actorId: MEMBER,
          action,
          targetId,
          targetName: "History",
          details: {},
          createdAt: new Date(Date.now() - minutesAgo * 60_000),
        },
      });
    beforeAll(async () => {
      const game = (serverId: string, suffix: string, createdById: string | null) =>
        prisma.game.create({
          data: {
            gameKey: `${GAME_KEY}-${suffix}`,
            serverId,
            name: "History",
            unlisted: true,
            ownerScope: serverId === CASUAL_SERVER_ID ? createdById! : "",
            createdById,
          },
        });
      casualGameId = (await game(CASUAL_SERVER_ID, "casual", MEMBER)).id;
      serverGameId = (await game(SERVER_ID, "server", null)).id;
      await entry(CASUAL_SERVER_ID, casualGameId, "game.create", 3);
      await entry(CASUAL_SERVER_ID, casualGameId, "link.create", 2);
      // Audit targets are untyped: a role entry can carry a game's id.
      roleEntryId = (await entry(CASUAL_SERVER_ID, casualGameId, "role.grant", 1)).id;
      await entry(SERVER_ID, serverGameId, "game.create", 3);
      await entry(SERVER_ID, serverGameId, "game.listing", 2);
    });

    test("a Casual game's creator reads its game and link entries, without a Discord lookup", async () => {
      vi.mocked(discord.getGuildMember).mockClear();
      const game = `?targetId=${casualGameId}`;
      const both = ["link.create", "game.create"];
      expect(await actions(MEMBER, game)).toEqual(both);
      expect(await actions(MEMBER, `${game}&serverId=${CASUAL_SERVER_ID}`)).toEqual(both);
      expect(await actions(MEMBER, `${game}&action=link.create`)).toEqual(["link.create"]);
      expect(await actions(MEMBER, `${game}&action=role.grant`)).toEqual([]);
      expect(discord.getGuildMember).not.toHaveBeenCalled();
    });

    test("the game grant reaches that game only, on its own server", async () => {
      await expectStatuses(send, [
        [SERVER_ADMIN, `GET /audit-log?targetId=${casualGameId}`, 403],
        [MEMBER, `GET /audit-log?targetId=${casualGameId}&serverId=${SERVER_ID}`, 403],
        [MEMBER, `GET /audit-log?serverId=${CASUAL_SERVER_ID}`, 403],
        [MEMBER, `GET /audit-log?targetId=${GAME_KEY}-missing`, 403],
        [MEMBER, "GET /audit-log/filters", 403],
      ]);
    });

    test("a game's managers read its history; other members don't", async () => {
      expect(await actions(MANAGER, `?targetId=${serverGameId}`)).toEqual([
        "game.listing",
        "game.create",
      ]);
      await expectStatuses(send, [
        [MEMBER, `GET /audit-log?targetId=${serverGameId}`, 403],
        [MANAGER, `GET /audit-log?serverId=${SERVER_ID}`, 403],
      ]);
    });

    test("the cursor stays within the game's entries", async () => {
      const game = `?targetId=${casualGameId}`;
      const { nextCursor } = (await read(MEMBER, `${game}&limit=1`)).json();
      expect(await actions(MEMBER, `${game}&limit=1`)).toEqual(["link.create"]);
      expect(await actions(MEMBER, `${game}&before=${nextCursor}`)).toEqual(["game.create"]);
      expect(await send.status(MEMBER, `GET /audit-log${game}&before=${roleEntryId}`)).toBe(400);
    });
  });

  test("the history backfill adds each revision uploaded without an entry, once", async () => {
    const migration = "../../prisma/migrations/20261125120000_audit_log_backfill/migration.sql";
    const sql = await readFile(new URL(migration, import.meta.url), "utf8");
    const rollback = new Error("rollback");
    // Rolled back: the backfill covers every game, other test files' included.
    const run = prisma.$transaction(async (tx) => {
      const at = (day: number) => new Date(Date.UTC(2026, 9, day));
      const game = await tx.game.create({
        data: { gameKey: `${GAME_KEY}-backfill`, serverId: SERVER_ID, name: "Backfill" },
      });
      const revision = (revision: number, day: number) =>
        tx.gameRevision.create({
          data: {
            gameId: game.id,
            revision,
            checksum: `${GAME_KEY}-${revision}`,
            definition: { name: `Rev ${revision}` },
            source: "web",
            createdBy: MEMBER,
            createdAt: at(day),
          },
        });
      // First imported as revision 3, on day 1.
      const [r3, r4, , r6] = [
        await revision(3, 1),
        await revision(4, 2),
        await revision(5, 3),
        await revision(6, 4),
      ];
      const logged = (revision: number, createdAt: Date) =>
        tx.auditLog.create({
          data: {
            serverId: SERVER_ID,
            actorId: MEMBER,
            action: "game.revision",
            targetId: game.id,
            targetName: "Backfill",
            details: { revision, source: "web" },
            createdAt,
          },
        });
      // Revision 5's upload was logged; revision 3 was re-activated weeks later.
      const upload = await logged(5, new Date(at(3).getTime() + 50));
      const reactivation = await logged(3, at(30));
      // Uploaded just before audit logging went live, re-activated just after.
      const quick = await logged(6, new Date(at(4).getTime() + 30_000));

      await tx.$executeRawUnsafe(sql);
      await tx.$executeRawUnsafe(sql);
      const entries = await tx.auditLog.findMany({
        where: { targetId: game.id },
        orderBy: { createdAt: "asc" },
      });
      expect(entries.map((e) => [e.id, e.action, e.createdAt, e.details])).toEqual([
        [`backfill_${r3.id}`, "game.create", at(1), { revision: 3, source: "web" }],
        [`backfill_${r4.id}`, "game.revision", at(2), { revision: 4, source: "web" }],
        [upload.id, "game.revision", upload.createdAt, upload.details],
        [`backfill_${r6.id}`, "game.revision", at(4), { revision: 6, source: "web" }],
        [quick.id, "game.revision", quick.createdAt, quick.details],
        [reactivation.id, "game.revision", at(30), reactivation.details],
      ]);
      expect(entries[0]).toMatchObject({ actorId: MEMBER, targetName: "Rev 3" });
      throw rollback;
    });
    await expect(run).rejects.toBe(rollback);
  });
});
