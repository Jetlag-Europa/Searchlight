import {
  CASUAL_SERVER_ID,
  type Game,
  type GameDefinition,
  type GamesResponse,
  type MeResponse,
  type ServersResponse,
} from "@searchlight/shared";

const API_BASE = import.meta.env.PUBLIC_API_BASE as string;

// Unlike the session picker's catalog, this lists unlisted games too.
export const gamesUrl = (serverId: string) =>
  `${API_BASE}/games?serverId=${encodeURIComponent(serverId)}&includeUnlisted=true`;

/** Where whoever has a game link starts games. */
export const gameLinkUrl = (token: string) => `${window.location.origin}/play?token=${token}`;

const EDIT_PERMISSIONS = ["games.edit", "server.admin"];

/**
 * Same check as the API's (canUpdate in import-service.ts): games.edit or
 * server.admin, or on Casual Games the creator while they hold games.create.
 */
export const canUpdateGame = (game: Game, permissions: string[], userId: string | null): boolean =>
  EDIT_PERMISSIONS.some((p) => permissions.includes(p)) ||
  (game.serverId === CASUAL_SERVER_ID &&
    !!userId &&
    game.createdById === userId &&
    permissions.includes("games.create"));

/** The current version of a game, with its ID, and which revision that is. */
export async function fetchGameDefinition(
  game: Pick<Game, "id" | "gameKey" | "currentRevisionId">,
): Promise<{ definition: GameDefinition; revisionId?: string }> {
  const res = await fetch(`${API_BASE}/games/${encodeURIComponent(game.id)}/export`, {
    credentials: "include",
  });
  if (!res.ok) throw new Error(`Couldn't load game definition (${res.status})`);
  const raw = (await res.json()) as GameDefinition;
  return {
    definition: raw.id ? raw : { id: game.gameKey, ...raw },
    // An API from before the header: the game was listed earlier, so at worst this is an older one.
    revisionId: res.headers.get("X-Revision-Id") ?? game.currentRevisionId ?? undefined,
  };
}

export interface EditableGame {
  game: Game;
  serverName: string;
}

/** The games the visitor may change, latest first; null when signed out. */
export async function listEditableGames(): Promise<EditableGame[] | null> {
  const get = async <T>(url: string): Promise<T | null> => {
    const res = await fetch(url, { credentials: "include" });
    if (res.status === 401) return null;
    if (!res.ok) throw new Error(`${res.status}`);
    return res.json();
  };
  const [me, list] = await Promise.all([
    get<MeResponse>(`${API_BASE}/me`),
    get<ServersResponse>(`${API_BASE}/servers`),
  ]);
  if (!me || !list) return null;
  const editable = list.servers.filter(
    (s) =>
      EDIT_PERMISSIONS.some((p) => s.permissions.includes(p)) ||
      (s.id === CASUAL_SERVER_ID && s.permissions.includes("games.create")),
  );
  const perServer = await Promise.all(
    editable.map(async (server) => {
      const { games } = (await get<GamesResponse>(gamesUrl(server.id))) ?? { games: [] };
      return games
        .filter(
          (g) => g.currentRevisionId && canUpdateGame(g, server.permissions, me.user.discordId),
        )
        .map((game) => ({ game, serverName: server.name }));
    }),
  );
  return perServer
    .flat()
    .sort((a, b) => (b.game.updatedAt ?? "").localeCompare(a.game.updatedAt ?? ""));
}

const relativeTime = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "just now", "5 minutes ago", "yesterday" */
export function timeAgo(time: string | number): string {
  const minutes = Math.round((new Date(time).getTime() - Date.now()) / 60_000);
  if (minutes > -1) return "just now";
  if (minutes > -60) return relativeTime.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (hours > -24) return relativeTime.format(hours, "hour");
  return relativeTime.format(Math.round(hours / 24), "day");
}
