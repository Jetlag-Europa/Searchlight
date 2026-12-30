import type { UserCard } from "@searchlight/shared";

/** How the app names a Discord user. Null without a username. */
export const atUsername = (username: string | null | undefined): string | null =>
  username ? `@${username}` : null;

export const userCard = ({ displayName, avatarUrl }: UserCard): UserCard => ({
  displayName,
  avatarUrl,
});
