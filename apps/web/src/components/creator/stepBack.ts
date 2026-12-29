import { $editing, dropShape } from "@/components/creator/area/areaState";
import { backOutOfArea } from "@/components/creator/area/finishArea";
import { $import, leaveImport } from "@/components/creator/import/importState";
import { hasSelection } from "@/components/creator/map/items";
import { closeOnMap } from "@/components/creator/map/useMapKeys";
import { $doc, $ui } from "@/lib/creator/state/store";
import { isTypingIn } from "@/lib/openWhenFree";

const hasExtraShape = () => {
  const { area, shape } = $editing.get();
  return $ui.get().panel.id === "area" && area !== null && shape !== null;
};

/** How many things are open, one on top of the other. */
export function openCount(): number {
  const { panel, tool, selection, dialog } = $ui.get();
  const isInArea = panel.id === "area";
  return [
    panel.id !== "home",
    hasExtraShape(),
    // The editor of the play area picks its tool itself.
    !isInArea && tool.id !== "select",
    !isInArea && hasSelection(selection),
    $import.get() !== null,
    dialog !== null,
  ].filter(Boolean).length;
}

/** Closes what is on top. */
export function closeTop(): void {
  if ($ui.get().dialog) $ui.setKey("dialog", null);
  else if ($import.get()) leaveImport();
  else if (hasExtraShape()) dropShape();
  else if ($ui.get().panel.id === "area") backOutOfArea();
  else if (!closeOnMap()) $ui.setKey("panel", { id: "home" });
}

/** The address names the open map, so a reload brings it back. */
function nameMap(): void {
  const { playArea, mapId } = $doc.get();
  const url = new URL(window.location.href);
  if (url.searchParams.get("map") === (playArea && mapId)) return;
  if (playArea) url.searchParams.set("map", mapId);
  else url.searchParams.delete("map");
  window.history.replaceState(window.history.state, "", url);
}

const stepsOf = (state: unknown): number => (state as { open?: number } | null)?.open ?? 0;

/**
 * Lets the Back of the browser or phone close what is open, one thing at a time, before it
 * leaves the Creator: there is one step in the browser's history for each. They are made when
 * something opens, not when Back is pressed, as browsers skip steps made without a click.
 * Returns what stops it.
 */
export function stepBackThroughOpen(): () => void {
  /** Steps made, up to the one the browser is at. */
  let steps = stepsOf(window.history.state);
  let isQueued = false;
  /** The browser goes to another step a moment after it was told to. */
  let isGoing = false;

  const match = () => {
    isQueued = false;
    if (isGoing) return;
    const wanted = openCount();
    for (; steps < wanted; steps++) window.history.pushState({ open: steps + 1 }, "");
    if (steps === wanted) return;
    isGoing = true;
    window.history.go(wanted - steps);
  };
  // Once for all that one click changes.
  const queue = () => {
    if (!isQueued) queueMicrotask(match);
    isQueued = true;
  };
  const onStep = () => {
    steps = stepsOf(window.history.state);
    // Other steps may still have the address from before.
    nameMap();
    if (!isGoing) {
      // Leaving a field saves what was typed.
      if (isTypingIn(document.activeElement)) (document.activeElement as HTMLElement).blur();
      for (let open = openCount(); open > steps; open--) closeTop();
    }
    isGoing = false;
    // Forward opens nothing again: it goes back to where things are.
    queue();
  };

  nameMap();
  match();
  const stops = [$ui, $import, $editing].map((store) => store.listen(queue));
  stops.push($doc.listen(nameMap));
  window.addEventListener("popstate", onStep);
  return () => {
    stops.forEach((stop) => stop());
    window.removeEventListener("popstate", onStep);
  };
}
