import type { FeatureEnabledFor } from "@searchlight/shared";

import { MY_MAPS_MOBILE_MAX_LAYERS } from "@/lib/creator/kmlPlan";
import { isOutOfReach, splitOf } from "@/lib/creator/split";
import { type CreatorDoc, type Layer, reduce } from "@/lib/creator/state/doc";

/** The kinds of a new question that are worth asking on this map; none if all answers are alike. */
export function kindsThatSuit(doc: CreatorDoc, layer: Layer): FeatureEnabledFor[] {
  // With the places the limit and the play area leave out.
  const after = reduce(doc, { type: "layer/fetched", layer });
  const added = after.layers.find((l) => l.id === layer.id);
  const split = added && splitOf(after, added);
  if (!split) return layer.enabledFor;
  return layer.enabledFor.filter((kind) => {
    if (kind === "measuring") return true;
    return split.verdict !== "same" && !(kind === "tentacle" && isOutOfReach(after, added));
  });
}

/** The play area, stations, circles and all places take a layer of My Maps each. */
const MOST_SHAPES = MY_MAPS_MOBILE_MAX_LAYERS - 4;

/** Whether players can still see another question with borders or lines in Google Maps. */
export const hasRoomFor = ({ layers }: CreatorDoc, { family }: Layer): boolean =>
  family === "points" || layers.filter((l) => l.family !== "points").length < MOST_SHAPES;
