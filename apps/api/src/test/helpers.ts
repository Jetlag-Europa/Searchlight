// Shared setup for the API's database tests: apps, users and logins, servers,
// games, sessions and cleanup. Each test file still owns its ids (prefix them
// with the file's name, e.g. "test-mything-"), so files can run in parallel.
import Fastify, {
  type FastifyInstance,
  type FastifyPluginAsync,
  type FastifyPluginCallback,
} from "fastify";
import fastifyCookie from "@fastify/cookie";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { ParticipantRole, Prisma } from "@prisma/client";
import { vi } from "vitest";
import prisma from "../lib/prisma.js";

const DAY = 86_400_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Plugin = FastifyPluginAsync<any> | FastifyPluginCallback<any>;

/**
 * A ready Fastify app with signed cookies and each prefix's route plugins.
 * `setup` runs before the routes, for what must come first (compression,
 * session renewal, hooks).
 *   const app = await buildApp({ "/games": [gameRoutes, gameImportRoutes] });
 */
export async function buildApp(
  routes: Record<string, Plugin | Plugin[]>,
  setup?: (app: FastifyInstance) => unknown,
): Promise<FastifyInstance> {
  const app = Fastify({ logger: false }).withTypeProvider<TypeBoxTypeProvider>();
  await app.register(fastifyCookie, { secret: process.env["SESSION_COOKIE_SECRET"]! });
  await setup?.(app);
  for (const [prefix, plugins] of Object.entries(routes)) {
    for (const plugin of [plugins].flat()) await app.register(plugin, { prefix });
  }
  await app.ready();
  return app;
}

/** Creates users with throwaway Discord tokens: username `<id>`, displayName `<id> name` unless `data` sets them. */
export async function createUsers(ids: string[], data: Partial<Prisma.UserCreateManyInput> = {}) {
  await prisma.user.createMany({
    data: ids.map((discordId) => ({
      discordId,
      username: discordId,
      displayName: `${discordId} name`,
      avatarUrl: "https://example.com/a.png",
      discordAccessToken: "tok",
      discordRefreshToken: "ref",
      discordTokenExpiresAt: new Date(Date.now() + DAY),
      ...data,
    })),
  });
}

/** Logs an existing user in (auth session `<userId>-auth`, a day long by default); returns its `session=` cookie. */
export async function login(
  app: FastifyInstance,
  userId: string,
  expiresAt = new Date(Date.now() + DAY),
) {
  const id = `${userId}-auth`;
  await prisma.authSession.upsert({
    where: { id },
    update: { expiresAt },
    create: { id, userId, expiresAt },
  });
  return `session=${app.signCookie(id)}`;
}

/**
 * Creates the users, logs each in, and returns `as(userId)`: inject() headers carrying their cookie.
 *   const as = await signIn(app, [ADMIN, PLAYER]);
 *   await app.inject({ url: "/games", headers: as(PLAYER) });
 */
export async function signIn(
  app: FastifyInstance,
  ids: string[],
  data: Partial<Prisma.UserCreateManyInput> = {},
) {
  await createUsers(ids, data);
  const cookies = new Map<string, string>();
  for (const id of ids) cookies.set(id, await login(app, id));
  return (userId: string) => {
    const cookie = cookies.get(userId);
    if (!cookie) throw new Error(`${userId} isn't signed in`);
    return { cookie };
  };
}

/** Creates a server unless it exists (shared ids like Casual Games may already be there). */
export function createServer(id: string, name = id, data: Partial<Prisma.ServerCreateInput> = {}) {
  return prisma.server.upsert({ where: { id }, update: {}, create: { id, name, ...data } });
}

/** Caches a fresh membership of each user in the server (default: member, no roles), so no lookup reaches Discord. */
export async function cacheMembership(
  userIds: string | string[],
  serverId: string,
  { isMember = true, roles = [] as string[], cachedAt = new Date() } = {},
) {
  for (const userId of [userIds].flat()) {
    const row = { isMember, roles, cachedAt };
    await prisma.serverMembershipCache.upsert({
      where: { userId_serverId: { userId, serverId } },
      update: row,
      create: { userId, serverId, ...row },
    });
  }
}

/** Grants the permissions on the server to holders of the Discord role. */
export function grantRole(serverId: string, discordRoleId: string, permissions: string[]) {
  return prisma.rolePermission.createMany({
    data: permissions.map((permission) => ({ serverId, discordRoleId, permission })),
  });
}

/**
 * Creates a game with revision 1 as its current revision. The definition
 * defaults to `{ id: gameKey, name, serverId }`; the name to the gameKey.
 *   const game = await createGame({ serverId: SERVER_ID, gameKey: "test-x-game" });
 */
export async function createGame({
  definition,
  ...data
}: Omit<Prisma.GameUncheckedCreateInput, "name"> & { name?: string; definition?: object }) {
  const name = data.name ?? data.gameKey;
  const game = await prisma.game.create({ data: { ...data, name } });
  const rev = await addRevision(
    game.id,
    definition ?? { id: data.gameKey, name, serverId: data.serverId },
  );
  return { ...game, currentRevisionId: rev.id };
}

/** Adds the game's next revision with this definition, by default as its current revision. */
export async function addRevision(gameId: string, definition: object, { current = true } = {}) {
  const revision = 1 + (await prisma.gameRevision.count({ where: { gameId } }));
  const rev = await prisma.gameRevision.create({
    data: { gameId, revision, checksum: `${gameId}-r${revision}`, definition },
  });
  if (current)
    await prisma.game.update({ where: { id: gameId }, data: { currentRevisionId: rev.id } });
  return rev;
}

/**
 * Creates a session on the game's current revision. `participants` maps
 * user ids to their role, accepted now.
 *   await createSession(game, CREATOR, { visibility: "shared", participants: { [VIEWER]: "viewer" } });
 */
export function createSession(
  game: { id: string; serverId: string; currentRevisionId: string | null },
  creatorId: string,
  {
    participants = {},
    ...data
  }: Partial<Omit<Prisma.GameSessionUncheckedCreateInput, "participants">> & {
    participants?: Record<string, ParticipantRole>;
  } = {},
) {
  return prisma.gameSession.create({
    data: {
      gameId: game.id,
      serverId: game.serverId,
      gameRevisionId: game.currentRevisionId!,
      creatorId,
      name: "Test Session",
      ...data,
      participants: {
        create: Object.entries(participants).map(([userId, role]) => ({
          userId,
          role,
          acceptedAt: new Date(),
        })),
      },
    },
  });
}

/**
 * A small valid game file to import: a square play area (bounds
 * [west, south, east, north], default the unit square) with one hiding zone at
 * its center. `map.bounds` is only set when `bounds` is passed.
 *   await app.inject({ method: "POST", url: "/games/import", payload: gameFile({ id, name, serverId }) });
 */
export function gameFile(
  fields: Record<string, unknown>,
  bounds?: [number, number, number, number],
) {
  const [west, south, east, north] = bounds ?? [0, 0, 1, 1];
  const center = [(west + east) / 2, (south + north) / 2];
  const ring = [
    [west, south],
    [east, south],
    [east, north],
    [west, north],
    [west, south],
  ];
  return {
    ...fields,
    map: {
      center,
      ...(bounds && { bounds }),
      playArea: {
        type: "FeatureCollection",
        features: [{ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] } }],
      },
    },
    hidingZones: {
      features: {
        type: "FeatureCollection",
        features: [{ type: "Feature", geometry: { type: "Point", coordinates: center } }],
      },
    },
  };
}

/**
 * Deletes what a test file made, children first: sessions (with their
 * content) of the users, of the servers or on the games, game links, the
 * games (`games` adds to those on `servers`), import tokens, role mappings
 * (of the servers or with `roles`), audit entries, memberships, logins, then
 * the servers and users. Run it before (leftovers of an interrupted run) and after.
 *   await cleanup({ users: USERS, servers: [SERVER_ID], games: { gameKey: { startsWith: "test-x-" } } });
 */
export async function cleanup({
  users = [],
  servers = [],
  games,
  roles = [],
}: {
  users?: string[];
  servers?: string[];
  games?: Prisma.GameWhereInput;
  roles?: string[];
}) {
  const game: Prisma.GameWhereInput = {
    OR: [{ serverId: { in: servers } }, ...(games ? [games] : [])],
  };
  const byUser = { userId: { in: users } };
  await prisma.gameSession.deleteMany({
    where: { OR: [{ creatorId: { in: users } }, { serverId: { in: servers } }, { game }] },
  });
  // Their rows in other people's sessions.
  await prisma.sessionParticipant.deleteMany({ where: byUser });
  await prisma.sessionLink.deleteMany({ where: { createdById: { in: users } } });
  await prisma.stroke.deleteMany({ where: byUser });
  await prisma.event.deleteMany({ where: byUser });
  await prisma.gameLink.deleteMany({ where: { OR: [{ createdById: { in: users } }, { game }] } });
  await prisma.game.updateMany({ where: game, data: { currentRevisionId: null } });
  await prisma.game.deleteMany({ where: game });
  await prisma.gameImportToken.deleteMany({ where: { serverId: { in: servers } } });
  await prisma.rolePermission.deleteMany({
    where: { OR: [{ serverId: { in: servers } }, { discordRoleId: { in: roles } }] },
  });
  await prisma.auditLog.deleteMany({
    where: { OR: [{ actorId: { in: users } }, { serverId: { in: servers } }] },
  });
  await prisma.serverMembershipCache.deleteMany({
    where: { OR: [byUser, { serverId: { in: servers } }] },
  });
  await prisma.authSession.deleteMany({ where: byUser });
  await prisma.server.deleteMany({ where: { id: { in: servers } } });
  await prisma.user.deleteMany({ where: { discordId: { in: users } } });
}

/**
 * Makes prisma.server.findMany see only these servers. Imports ask about
 * every server, and a membership cached on another file's server would stop
 * that file deleting it. vi.restoreAllMocks() undoes it.
 */
export function onlyServers(ids: string[]) {
  const findMany = prisma.server.findMany.bind(prisma.server);
  return vi
    .spyOn(prisma.server, "findMany")
    .mockImplementation(((args?: { where?: object }) =>
      findMany({ ...args, where: { AND: [args?.where ?? {}, { id: { in: ids } }] } })) as never);
}
