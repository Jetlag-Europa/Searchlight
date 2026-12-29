import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

vi.mock("../lib/discord-client.js", () => ({
  discord: { getGuildMember: vi.fn().mockResolvedValue(null) },
}));

import type { FastifyInstance } from "fastify";
import zlib, { brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { CASUAL_SERVER_ID } from "@searchlight/shared";
import prisma from "../lib/prisma.js";
import { discord } from "../lib/discord-client.js";
import { registerCompression } from "../lib/compression.js";
import { revisionCache } from "../lib/revision-cache.js";
import {
  addRevision,
  buildApp,
  cacheMembership,
  cleanup,
  createGame,
  createServer,
  createSession,
  expectStatuses,
  gameFile,
  grantRole,
  onlyServers,
  sender,
  signIn,
  type Send,
} from "../test/helpers.js";
import { gameImportRoutes } from "./game-imports.js";
import { sessionRoutes } from "./sessions.js";
import { linkRoutes } from "./links.js";

const SERVER_A = "test-imports-server-a";
const SERVER_B = "test-imports-server-b";
const GATE_ROLE = "test-imports-gate-role";
const CREATOR_ROLE = "test-imports-creator-role";
const MEMBER = "test-imports-member"; // in server A, with the gate role
const NO_ROLE = "test-imports-norole"; // in server A, without it
const NONMEMBER = "test-imports-nonmember"; // in no server
const CREATOR = "test-imports-creator"; // games.create on server A
const KEY_PREFIX = "test-imports-";
const GAME_A_KEY = `${KEY_PREFIX}a`;

const file = (serverId: string, id = `${KEY_PREFIX}new`) =>
  gameFile({ id, name: "Imported Game", serverId });
const clean = () =>
  cleanup({
    users: [MEMBER, NO_ROLE, NONMEMBER, CREATOR],
    servers: [SERVER_A, SERVER_B],
    games: { gameKey: { startsWith: KEY_PREFIX } },
  });
const json = { "content-type": "application/json" };

describe("game imports and definition access", () => {
  let app: FastifyInstance;
  let send: Send;
  let gameA: Awaited<ReturnType<typeof createGame>>;
  let rev1Id: string;
  let rev2Id: string;
  let sharedSessionId: string;
  const importAs = (user: string | null, payload: unknown, query = "?dryRun=true") =>
    send(user, `POST /games/import${query}`, payload as object);

  beforeAll(async () => {
    await clean();
    app = await buildApp(
      { "/games": gameImportRoutes, "/sessions": sessionRoutes, "/links": linkRoutes },
      registerCompression,
    );
    send = sender(app, await signIn(app, [MEMBER, NO_ROLE, NONMEMBER, CREATOR]));
    // Imports ask about every registered server: only this file's are its to cache memberships on.
    onlyServers([SERVER_A, SERVER_B]);
    await createServer(SERVER_A);
    await createServer(SERVER_B);
    await cacheMembership(MEMBER, SERVER_A, { roles: [GATE_ROLE] });
    await cacheMembership(NO_ROLE, SERVER_A);
    await cacheMembership(CREATOR, SERVER_A, { roles: [CREATOR_ROLE] });
    await grantRole(SERVER_A, CREATOR_ROLE, ["games.create"]);

    // Game A: revisions 1 and 2 (current), both gated on GATE_ROLE.
    const gated = (name: string) => ({
      id: GAME_A_KEY,
      name,
      serverId: SERVER_A,
      visibility: { kind: "discord-role", guildId: SERVER_A, roleId: GATE_ROLE },
    });
    gameA = await createGame({ serverId: SERVER_A, gameKey: GAME_A_KEY, definition: gated("A") });
    rev1Id = gameA.currentRevisionId;
    rev2Id = (await addRevision(gameA.id, gated("A v2"))).id;
    // Shared with NONMEMBER, pinned to revision 1.
    const session = await createSession({ ...gameA, currentRevisionId: rev1Id }, CREATOR, {
      visibility: "shared",
      participants: { [NONMEMBER]: "member" },
    });
    sharedSessionId = session.id;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app?.close();
    await clean();
  });

  describe("POST /games/import", () => {
    test("checks the login and that the caller is in some server before reading the body, which may be up to 10 MiB", async () => {
      // Bigger than Fastify's 1 MiB default: reaches the auth check, not a 413.
      const big = JSON.stringify({ padding: "x".repeat(8 * 1024 * 1024) });
      const anonymous = await send(null, "POST /games/import?dryRun=true", big, json);
      expect(anonymous.statusCode).toBe(401);
      const broken = (user: string | null = null) =>
        send(user, "POST /games/import?dryRun=true", "{ not json", json);
      expect((await broken()).statusCode).toBe(401);
      const outsider = await broken(NONMEMBER);
      expect(outsider.statusCode).toBe(403);
      expect(outsider.json()).toMatchObject({
        code: "FORBIDDEN",
        message: "To upload games, join one of the JetLag Discord servers that use Searchlight.",
      });
      expect((await broken(CREATOR)).statusCode).toBe(400);

      // `{"padding":""}` is 14 bytes.
      const padded = (bytes: number) => JSON.stringify({ padding: "x".repeat(bytes - 14) });
      const post = (bytes: number) =>
        send(CREATOR, "POST /games/import?dryRun=true", padded(bytes), json);
      expect((await post(10 * 1024 * 1024)).statusCode).toBe(400);
      expect((await post(10 * 1024 * 1024 + 1)).statusCode).toBe(413);
    });

    test("refuses a server the caller can't import on before validating, and an unregistered one as SERVER_NOT_FOUND", async () => {
      const elsewhere = await importAs(CREATOR, { ...file(SERVER_B), map: "invalid" });
      expect(elsewhere.statusCode).toBe(403);
      expect(elsewhere.json().errors).toBeUndefined();
      const unregistered = await importAs(CREATOR, file("unregistered-server-id"));
      expect(unregistered.statusCode).toBe(400);
      expect(unregistered.json().errors[0].code).toBe("SERVER_NOT_FOUND");
    });

    test("caps the validation errors it returns", async () => {
      const def = file(SERVER_A);
      // The play area's ring, left open.
      const ring = def.map.playArea.features[0].geometry.coordinates[0].slice(0, -1);
      const openRing = { type: "Polygon", coordinates: [ring] };
      def.hidingZones.features.features = Array(150).fill({ type: "Feature", geometry: openRing });
      const res = await importAs(CREATOR, def);
      expect(res.statusCode).toBe(400);
      expect(res.json().errors).toHaveLength(100);
      expect(res.json().message).toMatch(/150 error/);
    });

    test("lets a member of some server import to Casual Games, without looking up its id", async () => {
      await createServer(CASUAL_SERVER_ID, "Casual Games");
      vi.mocked(discord.getGuildMember).mockClear();
      expect((await importAs(NO_ROLE, file(CASUAL_SERVER_ID))).statusCode).toBe(201);
      // The virtual server's id is no Discord guild id.
      expect(discord.getGuildMember).not.toHaveBeenCalledWith(
        CASUAL_SERVER_ID,
        expect.anything(),
        expect.anything(),
      );
    });

    test("returns 409 GAME_CHANGED when expectedCurrentRevisionId targets a missing game", async () => {
      const def = file(SERVER_A, `${KEY_PREFIX}missing`);
      for (const query of ["?dryRun=true&", "?"]) {
        const res = await importAs(CREATOR, def, `${query}expectedCurrentRevisionId=rev-gone`);
        expect([res.statusCode, res.json().code]).toEqual([409, "GAME_CHANGED"]);
      }
      expect(await prisma.game.count({ where: { gameKey: `${KEY_PREFIX}missing` } })).toBe(0);
    });

    test("replacing a game (POST /games/:gameId/import) is refused for games.create alone and for those who can't import", async () => {
      // games.create imports new games; changing an existing one takes games.edit.
      await expectStatuses(
        send,
        [CREATOR, MEMBER, NONMEMBER].map((user) => [
          user,
          `POST /games/${gameA.id}/import?dryRun=true`,
          403,
          file(SERVER_B),
        ]),
      );
    });

    describe("with games.edit", () => {
      beforeAll(() => grantRole(SERVER_A, CREATOR_ROLE, ["games.edit"]));
      afterAll(() =>
        prisma.rolePermission.deleteMany({
          where: { serverId: SERVER_A, permission: "games.edit" },
        }),
      );

      test("replacing previews an update of that game, whatever server the file names", async () => {
        const res = await send(
          CREATOR,
          `POST /games/${gameA.id}/import?dryRun=true`,
          file(SERVER_B),
        );
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json()).toMatchObject({
          status: "updated",
          gameId: gameA.id,
          gameKey: GAME_A_KEY,
        });
      });

      test("import answers and the export name the revision that is current then", async () => {
        const def = file(SERVER_A, `${KEY_PREFIX}ids`);
        const importIt = async (radars: boolean, query = "") =>
          (await importAs(CREATOR, { ...def, radars }, `?allowUpdate=true${query}`)).json();
        const exported = async () =>
          (await send(CREATOR, `GET /games/${created.gameId}/export`)).headers["x-revision-id"];
        expect(await importIt(true, "&dryRun=true")).not.toHaveProperty("revisionId");
        const created = await importIt(true);
        const { currentRevisionId } = await prisma.game.findUniqueOrThrow({
          where: { id: created.gameId },
        });
        expect([created.status, created.revisionId]).toEqual(["created", currentRevisionId]);
        expect(await exported()).toBe(created.revisionId);

        const trial = await importIt(false, "&dryRun=true");
        expect(trial).not.toHaveProperty("revisionId");
        expect(trial.existing.currentRevisionId).toBe(created.revisionId);
        const updated = await importIt(false);
        expect([updated.status, updated.revisionId === created.revisionId]).toEqual([
          "updated",
          false,
        ]);
        expect(await exported()).toBe(updated.revisionId);
        for (const query of ["", "&dryRun=true"]) {
          expect(await importIt(false, query)).toMatchObject({
            status: "unchanged",
            revisionId: updated.revisionId,
          });
        }
        // An older version sent again is current again, as the revision it was.
        expect(await importIt(true)).toMatchObject({
          status: "updated",
          revisionId: created.revisionId,
        });
      });

      test("only accepts a boolean true for body allowUpdate", async () => {
        const game = file(SERVER_A, GAME_A_KEY);
        for (const allowUpdate of ["false", 1]) {
          const res = await importAs(CREATOR, { game, allowUpdate });
          expect([res.statusCode, res.json().code], String(allowUpdate)).toEqual([
            409,
            "GAME_EXISTS",
          ]);
        }
        const allowed = await importAs(CREATOR, { game, allowUpdate: true });
        expect([allowed.statusCode, allowed.json().status]).toEqual([200, "updated"]);
      });
    });
  });

  describe("definition access", () => {
    test("export and revisions are for members passing the game's role gate; a session shares only its pinned revision", async () => {
      const game = `/games/${gameA.id}`;
      const shared = `sessionId=${sharedSessionId}`;
      // A number is the status; a name means 200 with that definition.
      const rows: [string, string | null, number | string][] = [
        [`${game}/export`, null, 401],
        [`${game}/export`, NONMEMBER, 403],
        [`${game}/export?sessionId=invalid-session-id`, NONMEMBER, 403],
        [`${game}/export`, NO_ROLE, 403],
        [`${game}/export`, MEMBER, "A v2"],
        [`${game}/export?${shared}`, NONMEMBER, 403],
        [`${game}/revisions/1`, null, 401],
        [`${game}/revisions/1`, NO_ROLE, 403],
        [`${game}/revisions/1`, NONMEMBER, 403],
        [`${game}/revisions/1`, MEMBER, "A"],
        [`${game}/revisions/2147483648`, MEMBER, 404],
        [`${game}/revisions/${rev1Id}`, MEMBER, "A"],
        [`${game}/revisions/${rev1Id}?${shared}`, NONMEMBER, "A"],
        [`/games/revisions/${rev2Id}`, null, 401],
        [`/games/revisions/${rev2Id}`, NO_ROLE, 403],
        [`/games/revisions/${rev2Id}`, MEMBER, "A v2"],
        [`/games/revisions/${rev1Id}?${shared}`, NONMEMBER, "A"],
        [`/games/revisions/${rev2Id}?${shared}`, NONMEMBER, 403],
        [`${game}/revisions/2?${shared}`, NONMEMBER, 403],
        [`${game}/revisions/${rev2Id}?${shared}`, NONMEMBER, 403],
      ];
      const got = await Promise.all(
        rows.map(async ([url, user]) => {
          const res = await send(user, `GET ${url}`);
          return [url, user, res.statusCode === 200 ? res.json().name : res.statusCode];
        }),
      );
      expect(got).toEqual(rows);
    });

    test("export returns 304 for a matching strong or proxy-weakened ETag", async () => {
      const etag = (await send(MEMBER, `GET /games/${gameA.id}/export`)).headers.etag as string;
      expect(etag).toMatch(/^".+"$/);
      for (const ifNoneMatch of [etag, `W/${etag}`, `"other", W/${etag}`]) {
        const res = await send(MEMBER, `GET /games/${gameA.id}/export`, undefined, {
          "if-none-match": ifNoneMatch,
        });
        expect(res.statusCode).toBe(304);
      }
    });

    test("a revision deleted while it is being read is not found, not an empty 200", async () => {
      const queryRaw = prisma.$queryRaw.bind(prisma);
      // Gone between the lookup and the definition's load, as by a prune.
      const spy = vi
        .spyOn(prisma, "$queryRaw")
        .mockImplementation(((sql: TemplateStringsArray, ...values: unknown[]) =>
          sql.join().includes("definition::text")
            ? Promise.resolve([])
            : queryRaw(sql, ...values)) as never);
      await expectStatuses(send, [
        [MEMBER, `GET /games/revisions/${rev2Id}`, 404],
        [MEMBER, `GET /games/${gameA.id}/revisions/2`, 404],
      ]);
      spy.mockRestore();
    });

    test("a game without a definition in the database has none to export", async () => {
      const bare = await prisma.game.create({
        data: { gameKey: `${KEY_PREFIX}nodef`, serverId: SERVER_A, name: "No Definition" },
      });
      const res = await send(MEMBER, `GET /games/${bare.id}/export`);
      expect([res.statusCode, res.json().error]).toEqual([404, "Game definition not found"]);
      // Nor sessions.
      const session = await send(MEMBER, "POST /sessions", { gameId: bare.id, name: "S" });
      expect(session.statusCode).toBe(400);
      expect(session.json().message).toMatch(/revision/i);
    });

    test("export names a non-ASCII game key with an RFC 5987 file name", async () => {
      const key = `${KEY_PREFIX}東京`;
      const game = await createGame({ serverId: SERVER_A, gameKey: key, name: "Tokyo" });
      const res = await send(MEMBER, `GET /games/${game.id}/export`);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.headers["content-disposition"]).toContain(
        `filename*=UTF-8''${encodeURIComponent(key)}.game.json`,
      );
    });

    test("a game's key doesn't address its revisions or sessions", async () => {
      const key = `${KEY_PREFIX}owner`;
      const game = await createGame({ serverId: SERVER_A, gameKey: key, name: "Owner" });
      await expectStatuses(send, [
        [MEMBER, `GET /games/${key}/revisions/1`, 404],
        [MEMBER, "POST /sessions", 404, { gameId: key, name: "By key" }],
      ]);
      expect((await send(MEMBER, `GET /games/${game.id}/export`)).json().name).toBe("Owner");
    });

    test("export by the file's id, for the previous web build, works while the id names one game that isn't deleted, and checks access", async () => {
      const exportByKey = (user = MEMBER) => send(user, `GET /games/${GAME_A_KEY}/export`);
      const one = await exportByKey();
      expect(one.statusCode, one.body).toBe(200);
      expect(one.headers["content-disposition"]).toContain(`${GAME_A_KEY}.game.json`);
      expect((await exportByKey(NONMEMBER)).statusCode).toBe(403);

      const twin = { gameKey: GAME_A_KEY, serverId: SERVER_B, name: "Twin" };
      const deleted = await prisma.game.create({ data: { ...twin, archivedAt: new Date() } });
      expect((await exportByKey()).statusCode).toBe(200);
      await prisma.game.update({ where: { id: deleted.id }, data: { archivedAt: null } });
      expect((await exportByKey()).statusCode).toBe(404);
      await prisma.game.delete({ where: { id: deleted.id } });
    });
  });

  describe("compressed revisions", () => {
    let game: Awaited<ReturnType<typeof createGame>>;
    // Well over the 1 KB compression threshold.
    const definition = {
      id: `${KEY_PREFIX}large`,
      name: "Large Game",
      serverId: SERVER_A,
      stations: Array.from({ length: 200 }, (_, i) => ({ id: `station-${i}`, name: `S${i}` })),
    };
    const get = (url: string, headers: Record<string, string> = {}) =>
      send(MEMBER, `GET ${url}`, undefined, headers);
    const urls = () => [
      `/games/revisions/${game.currentRevisionId}`,
      `/games/${game.id}/revisions/1`,
    ];

    beforeAll(async () => {
      game = await createGame({ serverId: SERVER_A, gameKey: definition.id, definition });
    });

    test("revisions are sent with brotli or gzip when accepted, with the same ETag and body, and revalidate with a proxy's weak ETag", async () => {
      const etag = `"${game.id}-r1"`;
      for (const url of urls()) {
        const plain = await get(url, {});
        expect([plain.statusCode, plain.headers["content-encoding"], plain.headers.etag]).toEqual([
          200,
          undefined,
          etag,
        ]);
        expect(plain.json()).toEqual(definition);

        const br = await get(url, { "accept-encoding": "br, gzip" });
        expect([br.statusCode, br.headers["content-encoding"], br.headers.etag]).toEqual([
          200,
          "br",
          etag,
        ]);
        expect(br.headers.vary).toContain("accept-encoding");
        expect(brotliDecompressSync(br.rawPayload).toString()).toBe(plain.body);

        const gzip = await get(url, { "accept-encoding": "gzip" });
        expect(gzip.headers["content-encoding"]).toBe("gzip");
        expect(gunzipSync(gzip.rawPayload).toString()).toBe(plain.body);

        const cached = await get(url, {
          "accept-encoding": "br, gzip",
          "if-none-match": `W/${etag}`,
        });
        expect([cached.statusCode, cached.rawPayload.length]).toEqual([304, 0]);
      }
    });

    test("later downloads that take br get the revision brotli'd once at quality 11", async () => {
      await revisionCache.pending;
      const plain = await get(urls()[0]);
      const best = zlib.brotliCompressSync(plain.body, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: plain.rawPayload.length,
        },
      });
      const etag = `"${game.id}-r1"`;
      for (const url of [...urls(), `/games/${game.id}/export`]) {
        const res = await get(url, { "accept-encoding": "gzip, br" });
        expect(res.statusCode, url).toBe(200);
        expect(res.headers["content-encoding"], url).toBe("br");
        expect(res.headers.etag, url).toBe(etag);
        expect(res.headers.vary, url).toContain("accept-encoding");
        expect(res.rawPayload.equals(best), url).toBe(true);
        // Without br, the plugin compresses it as before.
        const gzip = await get(url, { "accept-encoding": "gzip" });
        expect(gunzipSync(gzip.rawPayload).toString(), url).toBe(plain.body);
      }
    });

    test("a revision is brotli'd only once, also across restarts", async () => {
      await revisionCache.pending;
      const compressedOf = async (id: string) =>
        (await prisma.gameRevision.findUnique({ where: { id }, select: { compressed: true } }))!
          .compressed;
      const kept = brotliDecompressSync((await compressedOf(game.currentRevisionId))!);
      expect(JSON.parse(kept.toString())).toEqual(definition);

      // One not in memory is sent as the database has it.
      const other = await createGame({ serverId: SERVER_A, gameKey: `${KEY_PREFIX}kept` });
      const compressed = zlib.brotliCompressSync("{}");
      const where = { id: other.currentRevisionId };
      await prisma.gameRevision.update({ where, data: { compressed } });
      const res = await get(`/games/revisions/${where.id}`, { "accept-encoding": "br" });
      expect(res.rawPayload.equals(compressed)).toBe(true);
    });

    test("POST /games/import accepts gzip-compressed bodies and rejects corrupt or oversized gzip", async () => {
      const gzipHeaders = { ...json, "content-encoding": "gzip" };
      const ok = await send(
        CREATOR,
        "POST /games/import?dryRun=true",
        gzipSync(JSON.stringify(file(SERVER_A))),
        gzipHeaders,
      );
      expect(ok.statusCode, ok.body).toBe(201);

      const corrupt = await send(
        CREATOR,
        "POST /games/import?dryRun=true",
        Buffer.from("not-valid-gzip"),
        gzipHeaders,
      );
      expect(corrupt.statusCode).toBe(400);

      // Zip bomb: small compressed payload (~12 KB) that expands past 10 MiB.
      const bomb = gzipSync(Buffer.alloc(10 * 1024 * 1024 + 1024, 0x20));
      const tooBig = await send(CREATOR, "POST /games/import?dryRun=true", bomb, gzipHeaders);
      expect(tooBig.statusCode).toBe(413);
    });

    test("the export is compressed and still an attachment", async () => {
      const res = await get(`/games/${game.id}/export`, { "accept-encoding": "br" });
      expect([res.statusCode, res.headers["content-encoding"]]).toEqual([200, "br"]);
      expect(res.headers["content-disposition"]).toContain(`${definition.id}.game.json`);
      expect(JSON.parse(brotliDecompressSync(res.rawPayload).toString())).toEqual(definition);
    });
  });

  describe("sessions pin a revision", () => {
    const start = (user: string, gameRevisionId?: string) =>
      send(user, "POST /sessions", {
        gameId: gameA.id,
        name: "Pinned",
        visibility: "private",
        gameRevisionId,
      });

    test("POST /sessions pins the current revision, or a given one, for those passing the gate", async () => {
      const current = await start(MEMBER);
      expect(current.statusCode).toBe(201);
      expect(current.json()).toMatchObject({ gameRevisionId: rev2Id, sessionRevision: 2 });
      const older = await start(MEMBER, rev1Id);
      expect(older.statusCode).toBe(201);
      expect(older.json()).toMatchObject({
        gameRevisionId: rev1Id,
        sessionRevision: 1,
        currentRevision: 2,
        hasNewerRevision: true,
      });
      for (const res of [current, older]) {
        const row = await prisma.gameSession.findUniqueOrThrow({ where: { id: res.json().id } });
        expect(row.gameRevisionId).toBe(res.json().gameRevisionId);
      }
      expect((await start(NONMEMBER, rev2Id)).statusCode).toBe(403);
      expect((await start(NO_ROLE)).statusCode).toBe(403);
    });

    test("upgrade-revision moves the session to the current revision, if its creator can read it", async () => {
      const created = await start(MEMBER, rev1Id);
      const res = await send(MEMBER, `POST /sessions/${created.json().id}/upgrade-revision`);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        status: "upgraded",
        newRevision: 2,
        gameRevisionId: rev2Id,
      });

      // e.g. a non-member who received a fork of a session pinned to revision 1.
      const forked = await createSession({ ...gameA, currentRevisionId: rev1Id }, NONMEMBER, {
        participants: { [NONMEMBER]: "creator" },
      });
      const refused = await send(NONMEMBER, `POST /sessions/${forked.id}/upgrade-revision`);
      expect(refused.statusCode).toBe(403);
      const after = await prisma.gameSession.findUniqueOrThrow({ where: { id: forked.id } });
      expect(after.gameRevisionId).toBe(rev1Id);
    });

    test("a fork link keeps the revision the session had, also once the session upgrades", async () => {
      const link = await send(CREATOR, `POST /sessions/${sharedSessionId}/links`, {
        linkType: "fork",
      });
      expect(link.statusCode).toBe(201);
      const { token } = link.json();
      const saved = await prisma.sessionLink.findUniqueOrThrow({
        where: { token },
        include: { snapshot: true },
      });
      expect(saved.snapshot?.gameRevisionId).toBe(rev1Id);

      await prisma.gameSession.update({
        where: { id: sharedSessionId },
        data: { gameRevisionId: rev2Id },
      });
      const redeem = await send(MEMBER, `POST /links/${token}/redeem`);
      expect(redeem.statusCode).toBe(200);
      const fork = await prisma.gameSession.findUniqueOrThrow({
        where: { id: redeem.json().sessionId },
      });
      expect(fork.gameRevisionId).toBe(rev1Id);
    });
  });
});
