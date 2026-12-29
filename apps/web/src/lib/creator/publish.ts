import {
  type GameDefinition,
  type GameImportResponse,
  type GameLinksResponse,
  type GameLinkSummary,
  resolveGameDefinitionId,
  type ServersResponse,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { importGameDefinitionAPI } from "@/game-definition/api";
import { isShape, type Shape } from "@/lib/creator/geometry/shapes";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { gameLinkUrl } from "@/lib/manageGames";
import { countUsage } from "@/lib/usage";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

const API_BASE = import.meta.env.PUBLIC_API_BASE as string;

export type Target = Pick<ServersResponse["servers"][number], "id" | "name">;

/**
 * The servers the visitor may add games to; null when signed out. `recheck`
 * asks Discord again, for someone who just joined one.
 */
export async function loadTargets(recheck = false): Promise<Target[] | null> {
  const res = await fetch(`${API_BASE}/servers${recheck ? "?recheck=true" : ""}`, {
    credentials: "include",
  });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error("Couldn't reach Searchlight.");
  const { servers } = (await res.json()) as ServersResponse;
  return servers.filter((s) =>
    s.permissions.some((p) => p === "games.create" || p === "server.admin"),
  );
}

/** Goes to the login, which comes back to this map and the Finish dialog. */
export function signIn({ mapId }: CreatorDoc): void {
  try {
    // Ends offline play for whoever used this browser before (see offlineAccess.ts).
    localStorage.setItem("taibled-login-started", String(Date.now()));
  } catch {
    // Without storage nobody's games are kept here.
  }
  const back = `/create?map=${encodeURIComponent(mapId)}&finish=1`;
  window.location.assign(`${API_BASE}/auth/discord/login?returnTo=${encodeURIComponent(back)}`);
}

type Import = Pick<GameImportResponse, "gameId" | "gameKey" | "revision" | "revisionId">;

/** What happened, or what to ask first. */
export type AddResult =
  | { kind: "done"; game: Import }
  /** The maker has a game with this ID there; `isOther`: it looks like one about something else. */
  | { kind: "taken"; name: string; gameId: string; revisionId?: string; isOther: boolean }
  /** `revisionId` isn't the one this map goes on from: someone changed the game meanwhile. */
  | { kind: "changed"; name: string; gameId: string; revisionId?: string }
  /** The game is gone, or no longer the visitor's to change. */
  | { kind: "gone" };

const codeOf = (error: unknown) => (error as { code?: string }).code;

/** Sets of more regions than this take too long to check. */
const MOST_REGIONS = 400;

/** Marks the sets of regions that don't overlap, so the app can measure to their borders faster. */
async function withMarks(game: GameDefinition): Promise<GameDefinition> {
  const features = await Promise.all(
    (game.features ?? []).map(async (layer) => {
      const shapes = layer.data.features.map((f) => f.geometry);
      if (layer.noOverlaps || shapes.length > MOST_REGIONS || !shapes.every(isShape)) return layer;
      const regions = shapes.map((g) => turf.feature(g as Shape));
      const found = await requestGeometry({ kind: "regionOverlaps", regions }).catch(() => null);
      const isClean = found && !found.pieces.length && !found.hidden.length;
      return isClean ? { ...layer, noOverlaps: true } : layer;
    }),
  );
  return { ...game, ...(features.length > 0 && { features }) };
}

/**
 * Adds the game to a server as a new one. When the maker already has one with
 * its ID there, asks what to do, unless `another` says to pick a free ID. One
 * that is someone else's never matters: a free ID is picked.
 */
export async function addGame(
  definition: GameDefinition,
  serverId: string,
  { unlisted, another = false }: { unlisted: boolean; another?: boolean },
): Promise<AddResult> {
  const game = { ...(await withMarks(definition)), serverId };
  const id = resolveGameDefinitionId(game);
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? { ...game, id } : { ...game, id: `${id}-${n}` };
    try {
      const { existing, gameId } = await importGameDefinitionAPI(candidate, true, true);
      if (existing) {
        if (another) continue;
        return {
          kind: "taken",
          name: existing.name,
          gameId,
          revisionId: existing.currentRevisionId ?? undefined,
          isOther: existing.likelyMistake,
        };
      }
    } catch (error) {
      if (codeOf(error) === "GAME_ID_TAKEN") continue;
      throw error;
    }
    const added = await importGameDefinitionAPI(candidate, false, false, unlisted);
    countUsage("creator:import");
    return { kind: "done", game: added };
  }
}

/**
 * Replaces a game with this version of it, but only the revision with the id `replaced`,
 * which this version was made from or whose loss the user agreed to. Otherwise asks.
 */
export async function updateGame(
  definition: GameDefinition,
  gameId: string,
  replaced: string | undefined,
): Promise<AddResult> {
  const game = await withMarks(definition);
  const replace = (dryRun: boolean, expected?: string) =>
    importGameDefinitionAPI(game, dryRun, true, false, expected, gameId);
  try {
    const { existing, status } = await replace(true);
    const current = existing?.currentRevisionId ?? undefined;
    // The same content is there already when the answer to the last try got lost.
    if (existing && current !== replaced && status !== "unchanged") {
      return { kind: "changed", name: existing.name, gameId, revisionId: current };
    }
    const updated = await replace(false, current);
    countUsage("creator:import");
    return { kind: "done", game: updated };
  } catch (error) {
    const { status } = error as { status?: number };
    if (status === 403 || status === 404) return { kind: "gone" };
    // Changed in this very moment.
    if (codeOf(error) === "GAME_CHANGED") return updateGame(definition, gameId, replaced);
    throw error;
  }
}

/** A link that starts games with the map: one it has, or a new one. */
export async function linkTo(gameId: string): Promise<string> {
  const url = `${API_BASE}/games/${encodeURIComponent(gameId)}/links`;
  const request = async <T>(method: "GET" | "POST"): Promise<T> => {
    const res = await fetch(url, { method, credentials: "include" });
    if (!res.ok) throw new Error("Couldn't make a link.");
    return res.json();
  };
  const { links } = await request<GameLinksResponse>("GET");
  const { token } = links[0] ?? (await request<GameLinkSummary>("POST"));
  return gameLinkUrl(token);
}
