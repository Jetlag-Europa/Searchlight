import type { FeatureEnabledFor } from "@searchlight/shared";

import { playedKinds } from "@/lib/creator/assemble";
import { newDoc } from "@/lib/creator/build/settings";
import { categoryOf } from "@/lib/creator/catalogue";
import { showDistance } from "@/lib/creator/distance";
import type { CreatorAction, CreatorDoc, Layer } from "@/lib/creator/state/doc";

/** The kinds of question about a subject in a game of this size; undefined when they are usual already. */
function usualKinds(layer: Layer, size: CreatorDoc["size"]): FeatureEnabledFor[] | undefined {
  const sizes = categoryOf(layer.source?.key)?.tentaclesIn;
  const kinds = playedKinds(layer);
  // With fewer kinds, there are too few places or somebody chose them.
  if (!sizes || !kinds.includes("matching")) return undefined;
  const isUsual = sizes.includes(size);
  if (kinds.includes("tentacle") === isUsual) return undefined;
  return isUsual ? [...kinds, "tentacle"] : kinds.filter((k) => k !== "tentacle");
}

/** What a map would change to be as usual for the size of its game; null when it is. */
export function usualForSize(doc: CreatorDoc): { changes: string[]; action: CreatorAction } | null {
  if (!doc.playArea) return null;
  const { radius, radars } = newDoc(doc.name, doc.playArea, doc.unit, doc.size);
  const changes: string[] = [];
  const actions: CreatorAction[] = [];
  if (radius !== doc.radius) {
    changes.push(`Zones of ${showDistance(radius, doc.unit)}`);
    actions.push({ type: "set", patch: { radius } });
  }
  if (Array.isArray(radars) && String(radars) !== String(doc.radars)) {
    changes.push(`Radars up to ${showDistance(radars.at(-1)!, doc.unit)}`);
    actions.push({ type: "set", patch: { radars } });
  }
  const layers = doc.layers.flatMap((layer) => {
    const enabledFor = usualKinds(layer, doc.size);
    return enabledFor ? [{ layer, enabledFor }] : [];
  });
  for (const [verb, isAdded] of [
    ["Ask", true],
    ["Don't ask", false],
  ] as const) {
    const names = layers
      .filter(({ enabledFor }) => enabledFor.includes("tentacle") === isAdded)
      .map(({ layer }) => layer.name.toLowerCase());
    if (names.length) {
      changes.push(
        `${verb} which ${new Intl.ListFormat("en-GB", { type: "disjunction" }).format(names)} is closest`,
      );
    }
  }
  for (const { layer, enabledFor } of layers) {
    actions.push({ type: "layer/edit", id: layer.id, patch: { enabledFor } });
  }
  return changes.length > 0 ? { changes, action: { type: "all", actions } } : null;
}
