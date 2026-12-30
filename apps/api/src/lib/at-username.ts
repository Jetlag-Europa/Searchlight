import type { Prisma } from "@prisma/client";
import type { UserCard } from "@searchlight/shared";

/** How the app names a Discord user. Null without a username. */
export const atUsername = (username: string | null | undefined): string | null =>
  username ? `@${username}` : null;

/** What naming a user and their card take. */
export const namedUser = {
  discordId: true,
  username: true,
  displayName: true,
  avatarUrl: true,
  membershipCaches: {
    where: { isMember: true },
    select: { server: { select: { name: true } } },
    orderBy: { server: { name: "asc" } },
  },
} satisfies Prisma.UserSelect;

export type NamedUser = Prisma.UserGetPayload<{ select: typeof namedUser }>;

export const userCard = ({ displayName, avatarUrl, membershipCaches }: NamedUser): UserCard => ({
  displayName,
  avatarUrl,
  servers: membershipCaches.map((m) => m.server.name),
});
