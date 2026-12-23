import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASUAL_SERVER_ID } from "@searchlight/shared";
import { type AnySSEEvent, subscribe } from "../lib/broadcaster.js";
import prisma from "../lib/prisma.js";
import { cleanup, createServer, createSession, createUsers, gameFile } from "../test/helpers.js";
import {
  ImportConflictError,
  ImportForbiddenError,
  importGameDefinition,
  ImportValidationError,
  pruneGame,
  replaceGameDefinition,
} from "./import-service.js";
import { preloadGameDefinitions } from "./preload.js";

const SERVER_ID = "test-import-svc-server";
const OTHER_SERVER_ID = "test-import-svc-other";
const KEY_PREFIX = "test-import-svc-";
const USER_ID = "test-import-svc-user";
const [USER_A, USER_B] = [`${KEY_PREFIX}user-a`, `${KEY_PREFIX}user-b`];

const definition = (id: string, name: string, serverId = SERVER_ID) =>
  gameFile({ id, name, serverId });
// A stub actor who may create games everywhere, and edit them if canEdit.
const actorFor = (userId: string, canEdit = false) => ({
  userId,
  canCreateGames: () => true,
  canEditGames: () => canEdit,
});
const casual = (key: string, name: string, userId = USER_ID) => ({
  raw: definition(key, name, CASUAL_SERVER_ID),
  actor: actorFor(userId),
  allowUpdate: true,
});
const update = (key: string, name: string) => ({ raw: definition(key, name), allowUpdate: true });
// The unique lookup of a game with this key on a real server.
const onServer = (gameKey: string) => ({
  serverId_ownerScope_gameKey: { serverId: SERVER_ID, ownerScope: "", gameKey },
});
const revisionsOf = (gameKey: string) =>
  prisma.gameRevision.findMany({
    where: { game: { gameKey } },
    orderBy: { revision: "asc" },
    select: { id: true, revision: true, checksum: true, definition: true },
  });
const numbers = async (key: string) => (await revisionsOf(key)).map((r) => r.revision);
const gameOf = (key: string) =>
  prisma.game.findFirstOrThrow({ where: { gameKey: key }, include: { revisions: true } });
const clean = () =>
  cleanup({
    users: [USER_ID, USER_A, USER_B, `${KEY_PREFIX}owner`],
    servers: [SERVER_ID, OTHER_SERVER_ID],
    games: { gameKey: { startsWith: KEY_PREFIX } },
  });

describe("import service", () => {
  beforeAll(async () => {
    await clean();
    await Promise.all([
      createServer(SERVER_ID),
      createServer(OTHER_SERVER_ID),
      // Casual Games is a fixed server: created if missing, never deleted.
      createServer(CASUAL_SERVER_ID, "Casual Games"),
      createUsers([USER_ID]),
    ]);
  });
  afterAll(clean);

  describe("importGameDefinition revisions", () => {
    test("re-importing content identical to an older revision re-activates it", async () => {
      const key = `${KEY_PREFIX}reactivate`;
      const a = await importGameDefinition({ raw: definition(key, "A") });
      const b = await importGameDefinition(update(key, "B"));
      expect([a.status, a.revision, b.status, b.revision]).toEqual(["created", 1, "updated", 2]);

      const again = await importGameDefinition(update(key, "A"));
      expect(again).toMatchObject({ status: "updated", revision: 1, checksum: a.checksum });
      const [rev1, rev2] = await revisionsOf(key);
      const game = await prisma.game.findUniqueOrThrow({ where: onServer(key) });
      expect(game).toMatchObject({ currentRevisionId: rev1.id, name: "A" });

      // New content still gets a fresh number, and revision 2 keeps its content.
      expect(await importGameDefinition(update(key, "C"))).toMatchObject({
        status: "updated",
        revision: 3,
      });
      const after = await revisionsOf(key);
      expect(after.map((r) => r.revision)).toEqual([1, 2, 3]);
      expect(after[1]).toEqual(rev2);
    });

    test("tells the game's open sessions when its current revision changes", async () => {
      const key = `${KEY_PREFIX}announce`;
      const { gameId } = await importGameDefinition({ raw: definition(key, "A") });
      const [rev1] = await revisionsOf(key);
      const session = await createSession(
        { id: gameId, serverId: SERVER_ID, currentRevisionId: rev1.id },
        USER_ID,
      );
      const events: AnySSEEvent[] = [];
      const unsubscribe = subscribe(session.id, (event) => events.push(event));
      await importGameDefinition(update(key, "A"));
      await importGameDefinition(update(key, "B"));
      unsubscribe();
      const [, rev2] = await revisionsOf(key);
      expect(events).toEqual([
        { type: "game.revision-changed", payloadJson: { gameRevisionId: rev2.id, revision: 2 } },
      ]);
    });

    test("concurrent updates each add their own revision and never rewrite one", async () => {
      const key = `${KEY_PREFIX}concurrent`;
      await importGameDefinition({ raw: definition(key, "Base") });
      const results = await Promise.all(
        ["X", "Y", "Z"].map((n) => importGameDefinition(update(key, n))),
      );
      const revisions = await revisionsOf(key);
      expect(revisions.map((r) => r.revision)).toEqual([1, 2, 3, 4]);
      for (const result of results) {
        expect(revisions.find((r) => r.revision === result.revision)?.checksum).toBe(
          result.checksum,
        );
      }
    });

    test("racing creations of the same new game add a revision instead of failing, also in a Casual creator's scope", async () => {
      const key = `${KEY_PREFIX}new-race`;
      const results = await Promise.all(
        ["P", "Q"].map((n) => importGameDefinition(update(key, n))),
      );
      expect(results.map((r) => r.status).sort()).toEqual(["created", "updated"]);
      expect(await numbers(key)).toEqual([1, 2]);

      const casualKey = `${KEY_PREFIX}casual-race`;
      const casuals = await Promise.all(
        ["P", "Q"].map((n) => importGameDefinition(casual(casualKey, n, USER_A))),
      );
      expect(casuals.map((r) => r.status).sort()).toEqual(["created", "updated"]);
      const games = await prisma.game.findMany({ where: { gameKey: casualKey } });
      expect(games.map((g) => g.ownerScope)).toEqual([USER_A]);
      // Revision 1 went: nothing uses it.
      expect(await numbers(casualKey)).toEqual([2]);
    });

    test("a lost creation race without allowUpdate is a conflict, not a database error", async () => {
      const key = `${KEY_PREFIX}new-race-conflict`;
      const results = await Promise.allSettled(
        ["P", "Q"].map((name) => importGameDefinition({ raw: definition(key, name) })),
      );
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(rejected.length).toBeLessThanOrEqual(1);
      for (const r of rejected) expect(r.reason).toBeInstanceOf(ImportConflictError);
    });

    test("the same id on another server is a different game", async () => {
      const key = `${KEY_PREFIX}owned`;
      const owned = await importGameDefinition({ raw: definition(key, "Owned") });
      const other = await importGameDefinition({
        raw: definition(key, "Other", OTHER_SERVER_ID),
        allowUpdate: true,
      });
      expect(other.status).toBe("created");
      expect(other.gameId).not.toBe(owned.gameId);
      expect(await prisma.game.count({ where: { gameKey: key } })).toBe(2);
      const game = await prisma.game.findUniqueOrThrow({
        where: onServer(key),
        include: { _count: { select: { revisions: true } } },
      });
      expect(game).toMatchObject({ name: "Owned", _count: { revisions: 1 } });
    });

    test("two Casual creators can use the same id", async () => {
      const key = `${KEY_PREFIX}casual-shared`;
      const create = (user: string, name: string) =>
        importGameDefinition({ ...casual(key, name, user), allowUpdate: false });
      const [a, b] = [await create(USER_A, "A"), await create(USER_B, "B")];
      expect([a.status, b.status]).toEqual(["created", "created"]);
      expect(b.gameId).not.toBe(a.gameId);
      for (const [result, user] of [
        [a, USER_A],
        [b, USER_B],
      ] as const) {
        expect(await prisma.game.findUniqueOrThrow({ where: { id: result.gameId } })).toMatchObject(
          { ownerScope: user, createdById: user },
        );
      }
      expect(await importGameDefinition(casual(key, "A v2", USER_A))).toMatchObject({
        status: "updated",
        gameId: a.gameId,
      });
    });

    test("refuses a revision-pinned import with GAME_CHANGED when the game was deleted after preview", async () => {
      const key = `${KEY_PREFIX}deleted-after-preview`;
      const created = await importGameDefinition({ raw: definition(key, "Before delete") });
      const preview = await importGameDefinition({ ...update(key, "After edit"), dryRun: true });
      const expectedCurrentRevisionId = preview.existing!.currentRevisionId!;
      expect(expectedCurrentRevisionId).toBeTruthy();
      await prisma.game.update({
        where: { id: created.gameId },
        data: { currentRevisionId: null },
      });
      await prisma.game.delete({ where: { id: created.gameId } });

      await expect(
        importGameDefinition({ ...update(key, "After edit"), expectedCurrentRevisionId }),
      ).rejects.toMatchObject({
        name: "ImportConflictError",
        code: "GAME_CHANGED",
        statusCode: 409,
      });
      expect(await prisma.game.findUnique({ where: onServer(key) })).toBeNull();
    });

    test("replaceGameDefinition refuses someone who can't update the game before validating, then wants an object", async () => {
      const { gameId } = await importGameDefinition({
        raw: definition(`${KEY_PREFIX}replace`, "Original"),
      });
      // As the replace route loads it.
      const game = await prisma.game.findUniqueOrThrow({
        where: { id: gameId },
        select: {
          id: true,
          gameKey: true,
          serverId: true,
          createdById: true,
          currentRevisionId: true,
        },
      });
      const attempt = replaceGameDefinition({ game, raw: {}, actor: actorFor("u") });
      await expect(attempt).rejects.toBeInstanceOf(ImportForbiddenError);
      await expect(attempt).rejects.not.toBeInstanceOf(ImportValidationError);
      for (const raw of ["hello", [1, 2], null]) {
        const err = await replaceGameDefinition({ game, raw, actor: actorFor("u", true) }).catch(
          (e: unknown) => e,
        );
        expect(err).toBeInstanceOf(ImportValidationError);
        expect(err).toMatchObject({
          statusCode: 400,
          errors: [{ path: "/", code: "SCHEMA_VALIDATION_ERROR", message: "Expected object" }],
        });
      }
    });
  });

  describe("revision pruning", () => {
    const sessionOn = async (key: string, revision: number) => {
      const game = await gameOf(key);
      const rev = game.revisions.find((r) => r.revision === revision)!;
      return createSession({ ...game, currentRevisionId: rev.id }, USER_ID);
    };
    // A fork link of the session, its snapshot on the given revision.
    const forkLinkOn = async (
      key: string,
      sessionId: string,
      revision: number,
      revoked = false,
    ) => {
      const game = await gameOf(key);
      await prisma.sessionLink.create({
        data: {
          token: `${key}-${revision}`,
          sessionId,
          createdById: USER_ID,
          linkType: "fork",
          revokedAt: revoked ? new Date() : null,
          snapshot: {
            create: {
              questions: [],
              gameRevisionId: game.revisions.find((r) => r.revision === revision)!.id,
            },
          },
        },
      });
    };

    test("an update of a Casual game deletes the older revisions nothing uses", async () => {
      const key = `${KEY_PREFIX}prune-casual`;
      await importGameDefinition(casual(key, "R1"));
      const session = await sessionOn(key, 1);
      await importGameDefinition(casual(key, "R2"));
      await forkLinkOn(key, session.id, 2);
      await importGameDefinition(casual(key, "R3"));
      await forkLinkOn(key, session.id, 3, true);
      await importGameDefinition(casual(key, "R4"));
      expect(await numbers(key)).toEqual([1, 2, 4]);

      await importGameDefinition(casual(key, "R5"));
      // 1: a session's; 2: an active fork link's; 3 (a revoked link's) and 4: unused.
      expect(await numbers(key)).toEqual([1, 2, 5]);
    });

    test("an official game keeps every revision, with no prune run", async () => {
      const key = `${KEY_PREFIX}prune-official`;
      // The prune's deletes, also within a transaction.
      const executeRaw = vi.spyOn(prisma, "$executeRaw");
      for (const name of ["A", "B", "C"]) await importGameDefinition(update(key, name));
      // As after a session delete.
      const { id } = await gameOf(key);
      await prisma.$transaction((tx) => pruneGame(tx, id));
      const statements = executeRaw.mock.calls.map(([sql]) => (sql as TemplateStringsArray).join("?"));
      expect(statements.filter((sql) => sql.includes("DELETE"))).toEqual([]);
      executeRaw.mockRestore();
      expect(await numbers(key)).toEqual([1, 2, 3]);
    });

    test("a re-activated revision keeps the highest, so its number isn't used again", async () => {
      const key = `${KEY_PREFIX}prune-numbers`;
      const first = await importGameDefinition(casual(key, "A"));
      await sessionOn(key, 1);
      await importGameDefinition(casual(key, "B"));
      const again = await importGameDefinition(casual(key, "A"));
      expect(again).toMatchObject({ revision: 1, checksum: first.checksum });
      expect(await numbers(key)).toEqual([1, 2]);
      expect(await importGameDefinition(casual(key, "C"))).toMatchObject({ revision: 3 });
      expect(await numbers(key)).toEqual([1, 3]);
    });

    test("an update of a deleted game is GAME_DELETED, before a stale preview's GAME_CHANGED", async () => {
      const key = `${KEY_PREFIX}prune-deleted`;
      const { gameId } = await importGameDefinition(casual(key, "A"));
      const game = await prisma.game.update({
        where: { id: gameId },
        data: { archivedAt: new Date() },
      });
      await expect(
        replaceGameDefinition({
          game,
          raw: definition(key, "B", CASUAL_SERVER_ID),
          actor: actorFor(USER_ID),
          expectedCurrentRevisionId: "not-current",
        }),
      ).rejects.toMatchObject({ code: "GAME_DELETED", statusCode: 409 });
    });
  });

  describe("preloadGameDefinitions", () => {
    let dir: string;
    beforeAll(async () => {
      dir = await mkdtemp(join(tmpdir(), "searchlight-preload-"));
    });
    afterAll(() => rm(dir, { recursive: true, force: true }));

    // A directory of its own; preload(files) writes the files there and preloads it, like an API start.
    const preloader = async () => {
      const gameDir = await mkdtemp(join(dir, "game-"));
      return async (files: Record<string, unknown> = {}) => {
        for (const [name, content] of Object.entries(files)) {
          const text = typeof content === "string" ? content : JSON.stringify(content);
          await writeFile(join(gameDir, name), text);
        }
        return preloadGameDefinitions(gameDir);
      };
    };
    // start(name) preloads the game's file with that name.
    const preloadGame = async (key: string) => {
      const preload = await preloader();
      return (name: string) => preload({ [`${key}.game.json`]: definition(key, name) });
    };
    const current = (key: string) =>
      prisma.game.findUniqueOrThrow({
        where: onServer(key),
        include: { currentRevision: { select: { revision: true, checksum: true } } },
      });
    const upload = (key: string, name: string) =>
      importGameDefinition({ ...update(key, name), source: "web" });

    test("logs and skips a failing file instead of aborting the remaining ones, and fails on a directory it can't read", async () => {
      const key = `${KEY_PREFIX}preload`;
      const summary = await (
        await preloader()
      )({
        "a-broken.game.json": "{ not json",
        "b-misnamed.game.json": definition(`${KEY_PREFIX}other-name`, "Misnamed"),
        [`${key}.game.json`]: definition(key, "Preloaded"),
      });
      expect(summary).toMatchObject({ total: 1, created: 1 });
      expect(summary.failures.map((f) => f.fileName)).toEqual([
        "a-broken.game.json",
        "b-misnamed.game.json",
      ]);
      expect(await prisma.game.findUnique({ where: onServer(key) })).not.toBeNull();
      await expect(preloadGameDefinitions(join(dir, "missing"))).rejects.toThrow("ENOENT");
    });

    test("an upload survives restarts until the file's content changes", async () => {
      const key = `${KEY_PREFIX}preload-upload`;
      const start = await preloadGame(key);
      const first = await start("Preloaded");
      expect(first).toMatchObject({ created: 1 });
      expect((await current(key)).preloadChecksum).toBe(first.results[0].checksum);
      expect(await upload(key, "Uploaded")).toMatchObject({ status: "updated", revision: 2 });

      // The next start finds the file unchanged and keeps the upload.
      const restart = await start("Preloaded");
      expect(restart).toMatchObject({
        unchanged: 0,
        updated: 0,
        kept: [{ fileName: `${key}.game.json`, revision: 2 }],
      });
      expect(await current(key)).toMatchObject({
        name: "Uploaded",
        currentRevision: { revision: 2 },
      });

      // New file content becomes the next revision, replacing the upload.
      const changed = await start("Preloaded v3");
      expect(changed).toMatchObject({ updated: 1, kept: [] });
      expect(await current(key)).toMatchObject({
        name: "Preloaded v3",
        preloadChecksum: changed.results[0].checksum,
        currentRevision: { revision: 3 },
      });
      expect(await start("Preloaded v3")).toMatchObject({ unchanged: 1, kept: [] });

      // Logged once per change: the restarts that changed nothing add nothing.
      const log = await prisma.auditLog.findMany({
        where: { targetId: (await current(key)).id },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      });
      expect(log.map((e) => [e.actorId, e.action, e.details])).toEqual([
        [null, "game.create", { revision: 1, source: "preload" }],
        [
          null,
          "game.revision",
          { revision: 2, source: "web", name: { from: "Preloaded", to: "Uploaded" } },
        ],
        [
          null,
          "game.revision",
          { revision: 3, source: "preload", name: { from: "Uploaded", to: "Preloaded v3" } },
        ],
      ]);
    });

    test("a rollback by upload to an older preloaded revision survives restarts", async () => {
      const key = `${KEY_PREFIX}preload-rollback`;
      const start = await preloadGame(key);
      await start("A");
      await start("B");
      expect(await current(key)).toMatchObject({ currentRevision: { revision: 2 } });
      // Uploading A again re-activates revision 1, which the preload created.
      expect(await upload(key, "A")).toMatchObject({ status: "updated", revision: 1 });
      const restart = await start("B");
      expect(restart.kept).toEqual([{ fileName: `${key}.game.json`, revision: 1 }]);
      expect(await current(key)).toMatchObject({ name: "A", currentRevision: { revision: 1 } });
    });

    test("reverting the file to older content re-activates that revision", async () => {
      const key = `${KEY_PREFIX}preload-revert`;
      const start = await preloadGame(key);
      const a = await start("A");
      await start("B");
      expect(await start("A")).toMatchObject({ updated: 1, kept: [] });
      const { checksum } = a.results[0];
      expect(await current(key)).toMatchObject({
        name: "A",
        preloadChecksum: checksum,
        currentRevision: { revision: 1, checksum },
      });
      expect(await numbers(key)).toEqual([1, 2]);
    });

    // A preload has no actor, so a Casual file could never find its creator's
    // game: it would add a copy on every start.
    test("a Casual file is refused and never duplicates its creator's game", async () => {
      const key = `${KEY_PREFIX}preload-casual`;
      await importGameDefinition({
        ...casual(key, "Owned", `${KEY_PREFIX}owner`),
        allowUpdate: false,
      });
      const preload = await preloader();
      const files = { [`${key}.game.json`]: definition(key, "Preloaded", CASUAL_SERVER_ID) };
      for (let start = 0; start < 2; start++) {
        expect(await preload(files)).toMatchObject({
          created: 0,
          failures: [{ fileName: `${key}.game.json` }],
        });
      }
      const games = await prisma.game.findMany({
        where: { gameKey: key },
        include: { _count: { select: { revisions: true } } },
      });
      expect(games).toMatchObject([{ name: "Owned", _count: { revisions: 1 } }]);
    });
  });
});
