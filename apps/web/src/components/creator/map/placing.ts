import { viewOf } from "@/components/creator/map/CanvasLayer";
import {
  candidateAt,
  candidatesFor,
  type ItemRef,
  moveAction,
  onlySelected,
  selectionOf,
  switchAction,
} from "@/components/creator/map/items";
import { $aim, $map, $naming, isPhone } from "@/components/creator/map/mapState";
import { latOf, lngOf, type View } from "@/components/creator/map/world";
import { CUSTOM_LAYER_COLORS, inferLayerColor, inferLayerIcon } from "@/lib/creator/presets";
import type { CreatorDoc, Layer } from "@/lib/creator/state/doc";
import { $doc, $ui, dispatch, NOTHING_SELECTED, select } from "@/lib/creator/state/store";

let lastQuestion: string | undefined;

export const NEW_STATION = "New station";
export const NEW_PLACE = "New place";
export const NEW_QUESTION = "New question";

const roundDegrees = (value: number) => Math.round(value * 1e6) / 1e6;

export const positionAt = (view: View, x: number, y: number): [lng: number, lat: number] => [
  roundDegrees(lngOf(view.left + x / view.scale)),
  roundDegrees(latOf(view.top + y / view.scale)),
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

/** Does what the tool says at the place aimed at: a new pin there, or the selected one moves there. */
export function dropPin(): void {
  const map = $map.get();
  const aim = $aim.get();
  const doc = $doc.get();
  const { tool, selection } = $ui.get();
  if (!map || !aim) return;
  const view = viewOf(map);
  const at = positionAt(view, aim.x, aim.y);
  // The next pin shows once the mouse moves on.
  if (!isPhone()) $aim.set(null);

  if (tool.id === "move") {
    const ref = onlySelected(selection);
    if (ref) dispatch(moveAction(ref, at));
    $ui.setKey("tool", { id: "select" });
    return;
  }
  const known = candidateAt(candidatesFor(doc, tool), view, aim);
  if (known) {
    const chosen = selectionOf(known);
    dispatch(switchAction(chosen, true));
    select(chosen);
    return;
  }
  const uid = crypto.randomUUID();
  const added: ItemRef = { uid };
  if (tool.id === "station") {
    const [lng, lat] = at;
    const station = { uid, name: NEW_STATION, lng, lat, enabled: true, custom: true };
    dispatch({ type: "stations/add", stations: [station] });
  } else if (tool.id === "place") {
    const place = {
      uid,
      name: NEW_PLACE,
      geometry: { type: "Point" as const, coordinates: at },
      enabled: true,
      pinned: true,
    };
    const layer = doc.layers.find((l) => l.id === tool.layerId);
    added.layerId = layer?.id;
    if (layer) dispatch({ type: "places/add", id: layer.id, places: [place] });
    else {
      const question = questionFor(doc, tool.name ?? NEW_QUESTION);
      added.layerId = question.id;
      dispatch({ type: "layer/add", layer: { ...question, items: [place], vertexCount: 1 } });
      placeInto(question.id);
    }
  } else return;
  select(selectionOf(added));
  $naming.set({});
}

/** Starts placing pins; places go to the open question, else to the last one used. */
export function startPlacing(id: "station" | "place"): void {
  const { panel } = $ui.get();
  const questions = $doc.get().layers.filter((l) => l.family === "points");
  const wanted = panel.id === "question" ? panel.layerId : lastQuestion;
  const layer = questions.find((l) => l.id === wanted) ?? questions[0];
  $ui.set({
    ...$ui.get(),
    selection: NOTHING_SELECTED,
    tool: id === "station" ? { id } : { id, layerId: layer?.id ?? null },
  });
}

/** Places go to this question from now on; without an id to a new one called `name`. */
export function placeInto(layerId: string | null, name?: string): void {
  lastQuestion = layerId ?? undefined;
  $ui.setKey("tool", { id: "place", layerId, name });
}
