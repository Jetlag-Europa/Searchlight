import type { FastifyBaseLogger } from "fastify";
import { Prisma } from "@prisma/client";
import { CASUAL_SERVER_ID } from "@searchlight/shared";
import prisma from "./prisma.js";
import { notFound } from "./http-errors.js";
import {
  assertServerMembership,
  getUserPermissions,
  isAdmin,
  userPassesDiscordRoleGate,
} from "./permissions.js";
import { VIRTUAL_SERVER_IDS } from "./virtual-servers.js";

// A game link by its token, with its game, unless it was revoked.
export async function findActiveLink(token: string) {
  const link = await prisma.gameLink.findUnique({
    where: { token },
    include: {
      game: {
        include: {
          server: { select: { name: true } },
          currentRevision: { select: { id: true, revision: true, checksum: true } },
        },
      },
    },
  });
  return link && !link.revokedAt ? link : null;
}

// First in a create's transaction: the game may have been deleted while the
// request was authorized (which can wait on Discord), and the lock holds off a
// delete until the commit.
export async function lockLiveGame(tx: Prisma.TransactionClient, gameId: string): Promise<void> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM "Game" WHERE id = ${gameId} AND "archivedAt" IS NULL FOR SHARE`;
  if (rows.length === 0) throw notFound("Game not found");
}

// Any of these on a game's server lets a user see its unlisted games on the
// games page, read their definitions, change listing and manage links.
// Starting sessions of an unlisted game takes a game link, for them too.
// Not on Casual Games, where each game is its creator's (see canManageGame).
const GAME_MANAGER_PERMISSIONS = ["games.create", "games.edit", "games.delete", "server.admin"];

function canManageGames(permissions: ReadonlySet<string>): boolean {
  return GAME_MANAGER_PERMISSIONS.some((p) => permissions.has(p));
}

// Casual games are always unlisted (imports create them so and they can't be
// listed); checks don't rely on the flag alone.
export function isUnlisted(game: { serverId: string; unlisted: boolean }): boolean {
  return game.unlisted || game.serverId === CASUAL_SERVER_ID;
}

/**
 * Whether the user manages the game: sees it while unlisted, reads its
 * definitions and manages its links. On Casual Games, games.create only lets
 * someone make games, so only global admins and the game's creator manage it;
 * the creator keeps that if they lose the role.
 */
export async function canManageGame(
  userId: string,
  game: { serverId: string; createdById: string | null },
  logger?: FastifyBaseLogger,
): Promise<boolean> {
  if (game.serverId === CASUAL_SERVER_ID) {
    return isAdmin(userId) || (game.createdById !== null && game.createdById === userId);
  }
  return canManageGames(await getUserPermissions(userId, game.serverId, true, logger));
}

/**
 * A Casual game's creator passes its role gates: a gate only decides who else
 * may use the game, and on Casual Games a game link stands in for it anyway.
 */
export function isOwnCasualGame(
  userId: string,
  game: { serverId: string; createdById: string | null },
): boolean {
  return (
    game.serverId === CASUAL_SERVER_ID && game.createdById !== null && game.createdById === userId
  );
}

/** Throws 403 unless the user may change the game's listing and links. */
export async function assertCanManageGame(
  userId: string,
  game: { serverId: string; createdById: string | null },
  logger?: FastifyBaseLogger,
): Promise<void> {
  if (!(await canManageGame(userId, game, logger))) {
    throw Object.assign(new Error("Forbidden"), { statusCode: 403 });
  }
}

function getDiscordRoleGate(visibility: unknown): { guildId: string; roleId: string } | null {
  if (typeof visibility !== "object" || visibility === null) return null;
  const visObj = visibility as Record<string, unknown>;
  if (
    visObj.kind === "discord-role" &&
    typeof visObj.guildId === "string" &&
    typeof visObj.roleId === "string"
  ) {
    return { guildId: visObj.guildId, roleId: visObj.roleId };
  }
  return null;
}

const MAX_KNOWN_VISIBILITIES = 10_000;
const knownVisibilities = new Map<string, unknown>();

/**
 * Each revision's `visibility`, by revision id. Reading it makes Postgres
 * decompress the whole multi-MB definition, and revisions never change, so
 * each is read once.
 */
export async function revisionVisibilities(
  revisionIds: (string | null | undefined)[],
): Promise<Map<string, unknown>> {
  const visibilities = new Map<string, unknown>();
  const unread: string[] = [];
  for (const id of new Set(revisionIds)) {
    if (!id) continue;
    if (knownVisibilities.has(id)) visibilities.set(id, knownVisibilities.get(id));
    else unread.push(id);
  }
  if (unread.length > 0) {
    const rows = await prisma.$queryRaw<{ id: string; visibility: unknown }[]>`
      SELECT id, definition->'visibility' AS visibility
      FROM "GameRevision"
      WHERE id IN (${Prisma.join(unread)})
    `;
    if (knownVisibilities.size + rows.length > MAX_KNOWN_VISIBILITIES) knownVisibilities.clear();
    for (const { id, visibility } of rows) {
      knownVisibilities.set(id, visibility);
      visibilities.set(id, visibility);
    }
  }
  return visibilities;
}

/**
 * Throws 403 unless the user may use the game: membership of its server
 * (virtual servers have no guild to check), managing the game if it is
 * unlisted (POST /sessions refuses unlisted games to everyone),
 * and the role gate of every given revision (not for the creator of a Casual
 * game, see isOwnCasualGame). Every way
 * of reaching a game's definitions or pinning a session to one of its
 * revisions goes through this check. Exceptions: a session's participants may
 * read the revision it is pinned to, forks copy their source's revision, and
 * a game link stands in for this check (see game-links.ts).
 */
export async function assertGameAccess(
  userId: string,
  game: { serverId: string; unlisted: boolean; createdById: string | null },
  revisionIds: (string | null | undefined)[],
  logger?: FastifyBaseLogger,
): Promise<void> {
  if (!VIRTUAL_SERVER_IDS.has(game.serverId)) {
    await assertServerMembership(userId, game.serverId, logger);
  }

  if (isUnlisted(game)) {
    if (!(await canManageGame(userId, game, logger))) {
      throw Object.assign(new Error("This game is unlisted"), { statusCode: 403 });
    }
  }

  if (isOwnCasualGame(userId, game)) return;
  for (const visibility of (await revisionVisibilities(revisionIds)).values()) {
    const gate = getDiscordRoleGate(visibility);
    if (gate) {
      const passes = await userPassesDiscordRoleGate(userId, gate.guildId, gate.roleId, logger);
      if (!passes) {
        throw Object.assign(new Error("Forbidden by role gate"), { statusCode: 403 });
      }
    }
  }
}
