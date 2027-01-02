import type { Game } from "@searchlight/shared";

import {
  clearCreatorOpenHandoff,
  readCreatorOpenHandoff,
  sanitizeDefinitionForCreatorCopy,
} from "@/lib/creator/handoff";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { openSaved } from "@/lib/creator/state/saving";
import { $ui, openDoc } from "@/lib/creator/state/store";
import { fetchGameDefinition } from "@/lib/manageGames";

/** Opens the current version of a hosted game, to change it. */
export async function openHosted(
  game: Pick<Game, "id" | "gameKey" | "name" | "currentRevisionId">,
): Promise<void> {
  const { definition, revisionId } = await fetchGameDefinition(game);
  openDoc(docFromGame(definition, { gameId: game.id, gameName: game.name, revisionId }));
}

/** Opens a fresh, detached copy of a hosted game (e.g. to create an accessible variant). */
export async function openHostedCopy(
  game: Pick<Game, "id" | "gameKey" | "name" | "currentRevisionId">,
): Promise<void> {
  const { definition } = await fetchGameDefinition(game);
  openDoc(docFromGame(sanitizeDefinitionForCreatorCopy(definition)));
}

/** Opens the game handed over from /games (`?open=`), or the map of the last visit (`?map=`). */
export async function openFromAddress(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const openId = params.get("open");
  const handoff = openId ? await readCreatorOpenHandoff(openId) : null;
  if (handoff) {
    const { mode, definition, replaceGameId, replaceRevisionId, sourceGameName } = handoff;
    // Only a game the user may change is updated in place; anything else opens as a copy.
    openDoc(
      mode === "edit" && replaceGameId
        ? docFromGame(definition, {
            gameId: replaceGameId,
            gameName: sourceGameName || definition.name,
            revisionId: replaceRevisionId,
          })
        : docFromGame(sanitizeDefinitionForCreatorCopy(definition)),
    );
    void clearCreatorOpenHandoff(openId);
    removeParam("open");
    return;
  }
  const mapId = params.get("map");
  const isOpen = mapId !== null && (await openSaved(mapId));
  if (!params.has("finish")) return;
  // Back from the login, to go on adding the map.
  if (isOpen) $ui.setKey("dialog", "finish");
  removeParam("finish");
}

/** So that a reload doesn't do it again. */
function removeParam(name: string): void {
  const url = new URL(window.location.href);
  url.searchParams.delete(name);
  window.history.replaceState(window.history.state, "", url);
}
