import type { Bounds } from "@searchlight/shared";
import { useEffect } from "react";

import {
  findItem,
  hasSelection,
  itemsWhere,
  moveAction,
  onlySelected,
  removal,
  selectedKinds,
} from "@/components/creator/map/items";
import { fitArea } from "@/components/creator/map/MapControls";
import {
  $aim,
  $byKeyboard,
  $map,
  $naming,
  fitBounds,
  flyTo,
  shownNow,
} from "@/components/creator/map/mapState";
import {
  ARROWS,
  dropPin,
  isPlacing,
  moveAim,
  startPlacing,
} from "@/components/creator/map/placing";
import { dispatchWithUndo } from "@/components/creator/notify";
import { isUnnamed } from "@/lib/creator/state/defaults";
import {
  $doc,
  $letterKeys,
  $ui,
  dispatch,
  NOTHING_SELECTED,
  openPanel,
  select,
} from "@/lib/creator/state/store";
import { isTypingIn } from "@/lib/openWhenFree";

const METERS_PER_DEGREE = 111_320;

export function removeSelected(): void {
  const { selection } = $ui.get();
  if (!hasSelection(selection)) return;
  const { action, label } = removal($doc.get(), selection);
  select(NOTHING_SELECTED);
  dispatchWithUndo(action, label);
}

function selectVisible() {
  const bounds = $map.get()?.getBounds();
  if (bounds) {
    select(itemsWhere($doc.get(), shownNow(), (lng, lat) => bounds.contains([lat, lng])));
  }
}

function fitSelected() {
  const doc = $doc.get();
  const spots = selectedKinds($ui.get().selection).flatMap(({ layerId, uids }) =>
    uids.flatMap((uid) => findItem(doc, { uid, layerId })?.at ?? []),
  );
  const lngs = spots.filter((_, i) => i % 2 === 0);
  const lats = spots.filter((_, i) => i % 2 === 1);
  if (lngs.length === 1) flyTo([lngs[0], lats[0]]);
  else if (lngs.length > 1) {
    const min = (values: number[]) => values.reduce((a, b) => Math.min(a, b));
    const max = (values: number[]) => values.reduce((a, b) => Math.max(a, b));
    fitBounds([min(lngs), min(lats), max(lngs), max(lats)] satisfies Bounds);
  }
}

function nudge([east, north]: [number, number], meters: number) {
  const { selection } = $ui.get();
  const [first] = selectedKinds(selection);
  const found = first && findItem($doc.get(), { ...first, uid: first.uids[0] });
  if (!found) return;
  const step = meters / METERS_PER_DEGREE;
  const by: [number, number] = [
    (east * step) / Math.cos((found.at[1] * Math.PI) / 180),
    north * step,
  ];
  dispatch(moveAction($doc.get(), selection, { by }), { group: `nudge:${first.uids.join()}` });
}

/** Closes the card, then ends the tool; false when there is neither. */
export function closeOnMap(): boolean {
  const { selection, tool } = $ui.get();
  if (tool.id === "move") $ui.setKey("tool", { id: "select" });
  else if (hasSelection(selection)) select(NOTHING_SELECTED);
  else if (tool.id !== "select") $ui.setKey("tool", { id: "select" });
  else return false;
  return true;
}

function placeByKeyboard(id: "station" | "place") {
  startPlacing(id);
  $byKeyboard.set(true);
}

const LETTERS: Record<string, () => void> = {
  v: () => $ui.setKey("tool", { id: "select" }),
  l: () => $ui.setKey("tool", { id: "lasso" }),
  s: () => placeByKeyboard("station"),
  p: () => placeByKeyboard("place"),
  a: () => openPanel({ id: "area" }),
  "1": () => fitArea(),
  "0": fitSelected,
};

/** Whether the key is for what has the focus, not for the map. */
export const isOnControl = (e: KeyboardEvent) =>
  (e.target as Element).closest("button, a, [role]") !== null;

/** Whether the card of a pin without a name is open: letters are for its name then. */
function isNaming(): boolean {
  const ref = onlySelected($ui.get().selection);
  const found = ref && findItem($doc.get(), ref);
  return Boolean(found && isUnnamed(found.item));
}

/** What a key does on the map; false when nothing. */
function press(e: KeyboardEvent): boolean | void {
  if (e.altKey && e.key in ARROWS) return nudge(ARROWS[e.key], e.shiftKey ? 100 : 10);
  if (e.ctrlKey || e.metaKey) {
    return e.key.toLowerCase() === "a" && !e.shiftKey ? selectVisible() : false;
  }
  if (e.altKey) return false;
  if (e.key.length === 1 && isNaming()) {
    // The letter goes to the field that gets the focus now.
    $naming.set({});
    return false;
  }
  if (isPlacing()) {
    if (e.key in ARROWS || e.key === "Enter") $byKeyboard.set(true);
    // On to the next pin.
    if (e.key in ARROWS && $ui.get().tool.id !== "move") select(NOTHING_SELECTED);
    if (e.key in ARROWS) return moveAim(ARROWS[e.key], e.shiftKey ? 50 : 10);
    // With the card of the last pin open, Enter is for its name.
    const isAiming = $ui.get().tool.id === "move" || !hasSelection($ui.get().selection);
    if (e.key === "Enter" && isAiming && !isOnControl(e)) {
      return $aim.get() ? dropPin() : moveAim([0, 0], 0);
    }
  }
  switch (e.key) {
    case "Escape":
      return closeOnMap() || ($ui.get().panel.id !== "home" && openPanel({ id: "home" }));
    case "Delete":
    case "Backspace":
      return removeSelected();
    case "Enter":
      // On a button it presses the button.
      if (isOnControl(e)) return false;
      return $naming.set({});
    case "F2":
      return $naming.set({});
  }
  const act = $letterKeys.get() && LETTERS[e.key.toLowerCase()];
  return act ? act() : false;
}

/** The keys for the map and its tools. */
export function useMapKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { panel, dialog } = $ui.get();
      if (e.defaultPrevented || dialog || panel.id === "area" || !$doc.get().playArea) return;
      // Where it was pressed: a field that Enter saves has lost the focus by now.
      if (isTypingIn(e.target as Element)) return;
      if ((e.target as Element).closest?.("[role=dialog], [role=menu], [role=listbox]")) return;
      if (press(e) !== false) e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
