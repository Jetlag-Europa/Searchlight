import { viewOf } from "@/components/creator/map/CanvasLayer";
import {
  findItem,
  type ItemRef,
  moveAction,
  onlySelected,
  selectionOf,
  type Spot,
  spotAt,
  spotsFor,
  switchAction,
} from "@/components/creator/map/items";
import {
  $aim,
  $byKeyboard,
  $found,
  $map,
  $naming,
  $workedOn,
  announce,
  coveredEdges,
  flyTo,
  focusMap,
  freeCenter,
  isPhone,
} from "@/components/creator/map/mapState";
import { latOf, lngOf, type View } from "@/components/creator/map/world";
import { round6 } from "@/lib/creator/geometry/positions";
import { CUSTOM_LAYER_COLORS, inferLayerColor, inferLayerIcon } from "@/lib/creator/presets";
import { NEW_PLACE, NEW_QUESTION, NEW_STATION } from "@/lib/creator/state/defaults";
import type { CreatorDoc, Layer } from "@/lib/creator/state/doc";
import {
  $doc,
  $ui,
  dispatch,
  NOTHING_SELECTED,
  select,
  type Tool,
} from "@/lib/creator/state/store";

export const positionAt = (view: View, x: number, y: number): [lng: number, lat: number] => [
  round6(lngOf(view.left + x / view.scale)),
  round6(latOf(view.top + y / view.scale)),
];

const questionFor = (doc: CreatorDoc, name: string): Layer => ({
  id: crypto.randomUUID(),
  name,
  family: "points",
  enabledFor: ["matching", "measuring"],
  color: inferLayerColor(name, doc.layers.length % CUSTOM_LAYER_COLORS.length),
  icon: inferLayerIcon(name),
  items: [],
  vertexCount: 0,
});

/** Whether clicking the map puts a pin there. */
export const isPlacing = () => ["station", "place", "move"].includes($ui.get().tool.id);

/** Does what the tool says at the place aimed at: a new pin there, or the selected one moves there. */
export function dropPin(): void {
  const map = $map.get();
  const aim = $aim.get();
  const doc = $doc.get();
  const { tool, selection } = $ui.get();
  if (!map || !aim) return;
  const view = viewOf(map);
  const spot = spotAt(spotsFor(doc, tool, $found.get()), view, aim);
  const at: [number, number] = spot ? [spot.lng, spot.lat] : positionAt(view, aim.x, aim.y);
  $found.set(null);
  // The next pin shows once the mouse moves on.
  if (!isPhone()) $aim.set(null);

  if (tool.id === "move") {
    const ref = onlySelected(selection);
    if (ref) dispatch(moveAction(doc, selectionOf(ref), { at }));
    $ui.setKey("tool", { id: "select" });
    announce("Moved");
    return;
  }
  const placed = spot?.uid
    ? bringBack({ uid: spot.uid, layerId: spot.layerId })
    : addPin(doc, tool, at, spot?.name);
  if (!placed) return;
  // Aiming with the map again is more than a tap away, so here one pin is all.
  if (isPhone()) $ui.setKey("tool", { id: "select" });
  select(selectionOf(placed));
  if (!spot) $naming.set({});
  announce(`${findItem($doc.get(), placed)?.item.name} added`);
}

function bringBack(ref: ItemRef): ItemRef {
  dispatch(switchAction(selectionOf(ref), true));
  return ref;
}

function addPin(
  doc: CreatorDoc,
  tool: Tool,
  at: [lng: number, lat: number],
  name?: string,
): ItemRef | null {
  const uid = crypto.randomUUID();
  if (tool.id === "station") {
    const [lng, lat] = at;
    const station = { uid, name: name ?? NEW_STATION, lng, lat, enabled: true, custom: true };
    dispatch({ type: "stations/add", stations: [station] });
    return { uid };
  }
  if (tool.id !== "place") return null;
  const place = {
    uid,
    name: name ?? NEW_PLACE,
    geometry: { type: "Point" as const, coordinates: at },
    enabled: true,
    pinned: true,
  };
  const layer = doc.layers.find((l) => l.id === tool.layerId);
  if (layer) {
    $workedOn.set(layer.id);
    dispatch({ type: "places/add", id: layer.id, places: [place] });
    return { uid, layerId: layer.id };
  }
  const asked = tool.name ?? NEW_QUESTION;
  const question = questionFor(doc, asked);
  dispatch({ type: "layer/add", layer: { ...question, items: [place], vertexCount: 1 } });
  $workedOn.set(question.id);
  // Undo takes the question away again: the next place makes one like it.
  placeInto(question.id, asked);
  return { uid, layerId: question.id };
}

/**
 * Starts placing pins. Places go to the question `into`, or with `null` to a new one;
 * without it to the open question, else to the last one used.
 */
export function startPlacing(id: "station" | "place", into?: string | null): void {
  const { panel } = $ui.get();
  const questions = $doc.get().layers.filter((l) => l.family === "points");
  const wanted = panel.id === "question" ? panel.layerId : $workedOn.get();
  const layer = questions.find((l) => l.id === wanted) ?? questions[0];
  $ui.set({
    ...$ui.get(),
    selection: NOTHING_SELECTED,
    tool:
      id === "station" ? { id } : { id, layerId: into === undefined ? (layer?.id ?? null) : into },
  });
  startAiming(`Adding a ${id}`);
}

/** Lets the selected station or place be put somewhere else. */
export function startMoving(): void {
  const map = $map.get();
  const ref = onlySelected($ui.get().selection);
  const found = ref && findItem($doc.get(), ref);
  if (!map || !found) return;
  const [lng, lat] = found.at;
  $ui.setKey("tool", { id: "move" });
  startAiming("Moving", map.latLngToContainerPoint([lat, lng]));
}

/** Shows the pin, to be moved with the mouse or the arrow keys. */
export function startAiming(what: string, { x, y } = freeCenter()) {
  $aim.set({ x, y });
  if (isPhone()) centerAim();
  focusMap();
  // The browser shows the focus after a key was pressed, and doesn't after a click.
  $byKeyboard.set(document.activeElement?.matches(":focus-visible") ?? false);
  announce(`${what}. Arrow keys move the pin, Enter places it.`);
}

/** Brings what was in the middle to the middle of what is free now, and returns where that is. */
export function recenter(from: { x: number; y: number }): { x: number; y: number } {
  const to = freeCenter();
  $map.get()?.panBy([from.x - to.x, from.y - to.y], { animate: false });
  return to;
}

/** Brings the pin to the middle of what is free, along with the map under it. */
export function centerAim(): void {
  const from = $aim.get();
  if (from) $aim.set(recenter(from));
}

export const ARROWS: Record<string, [east: number, north: number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, 1],
  ArrowDown: [0, -1],
};

/** Moves the pin, or the map under it where the free part of the map ends. */
export function moveAim([east, north]: readonly [number, number], pixels: number): void {
  const map = $map.get();
  const from = $aim.get() ?? freeCenter();
  if (!map) return;
  const to = { x: from.x + east * pixels, y: from.y - north * pixels };
  const { left, top, right, bottom } = coveredEdges();
  const size = map.getSize();
  const isFree =
    to.x > left && to.x < size.x - right && to.y > top && to.y < size.y - bottom && !isPhone();
  if (!isFree) map.panBy([to.x - from.x, to.y - from.y], { animate: false });
  $aim.set(isFree ? to : from);
  const { x, y } = $aim.get()!;
  const over = spotAt(spotsFor($doc.get(), $ui.get().tool, $found.get()), viewOf(map), { x, y });
  if (over) announce(over.name);
}

/** Aims at an address or place that was searched for. */
export function aimAt(spot: Spot): void {
  $found.set(spot);
  flyTo([spot.lng, spot.lat], 16);
  $aim.set(freeCenter());
  announce(`${spot.name}. Enter places the pin.`);
}

/** Places go to this question from now on; without one to a new one called `name`. */
export function placeInto(layerId: string | null, name?: string): void {
  $ui.setKey("tool", { id: "place", layerId, name });
}
