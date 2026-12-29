import {
  clearCreatorOpenHandoff,
  readCreatorOpenHandoff,
  sanitizeDefinitionForCreatorCopy,
} from "@/lib/creator/handoff";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { readMap } from "@/lib/creator/state/savedMaps";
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
    window.history.replaceState(null, "", window.location.pathname);
    return;
  }
  const mapId = params.get("map");
  const saved = mapId ? await readMap(mapId) : null;
  if (saved) openDoc(saved);
  if (!params.has("finish")) return;
  // Back from the login, to go on adding the map.
  if (saved) $ui.setKey("dialog", "finish");
  params.delete("finish");
  window.history.replaceState(null, "", `?${params}`);
}
