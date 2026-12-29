import {
  clearCreatorOpenHandoff,
  readCreatorOpenHandoff,
  sanitizeDefinitionForCreatorCopy,
} from "@/lib/creator/handoff";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { openSaved } from "@/lib/creator/state/saving";
import { $ui, openDoc } from "@/lib/creator/state/store";

/** Opens the game handed over from /games (`?open=`), or the map of the last visit (`?map=`). */
export async function openFromAddress(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const openId = params.get("open");
  const handoff = openId ? await readCreatorOpenHandoff(openId) : null;
  if (handoff) {
    const { mode, definition, replaceGameId, sourceGameName } = handoff;
    // Only a game the user may change is updated in place; anything else opens as a copy.
    openDoc(
      mode === "edit" && replaceGameId
        ? docFromGame(definition, {
            gameId: replaceGameId,
            gameName: sourceGameName || definition.name,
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

/** So that a reload doesn't do it again. The address has the opened map's ID by now. */
function removeParam(name: string): void {
  const url = new URL(window.location.href);
  url.searchParams.delete(name);
  window.history.replaceState(null, "", url);
}
