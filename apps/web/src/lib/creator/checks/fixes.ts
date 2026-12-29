import type { FeatureEnabledFor, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import type { Fix } from "@/lib/creator/checks/tip";
import type { Shape } from "@/lib/creator/geometry/shapes";
import { simplifyLineLayerTopology } from "@/lib/creator/geometry/simplifyLines";
import { simplifyPolygonLayerTopology } from "@/lib/creator/geometry/simplifyRegions";
import type { CreatorAction, CreatorDoc, Layer, Place } from "@/lib/creator/state/doc";
import { openPanel } from "@/lib/creator/state/store";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

export const without = (layer: Layer, ...kinds: FeatureEnabledFor[]): CreatorAction => {
  const enabledFor = layer.enabledFor.filter((kind) => !kinds.includes(kind));
  return enabledFor.length
    ? { type: "layer/edit", id: layer.id, patch: { enabledFor } }
    : { type: "layer/remove", id: layer.id };
};

export const remove = (layer: Layer, label = "Remove question"): Fix => ({
  label,
  action: { type: "layer/remove", id: layer.id },
  done: `${layer.name} removed`,
});

export const distanceOnly = (layer: Layer): Fix =>
  layer.enabledFor.includes("measuring")
    ? { label: "Ask distance only", action: without(layer, "matching", "tentacle") }
    : remove(layer);

export const open = (layer: Layer) => () => openPanel({ id: "question", layerId: layer.id });

export const enabledPlaces = (layer: Layer): Place[] => layer.items.filter((p) => p.enabled);

/** Turns the play area outside every region into a region of its own. */
export function addRest(doc: CreatorDoc, layer: Layer): CreatorAction {
  const regions = enabledPlaces(layer).map((p) => p.geometry as Shape);
  const rest = doc
    .playArea!.features.map((f) => polygonDifference([f.geometry, ...regions]))
    .flatMap((left) => (left ? turf.flatten(left).features : []))
    // Not the hairlines between two borders drawn slightly differently, unless a zone is in one.
    .filter(
      (part) =>
        turf.area(part) > 10_000 ||
        doc.stations.some((s) => s.enabled && pointInArea([s.lng, s.lat], part.geometry)),
    )
    .map((part) => turf.truncate(part, { precision: 6 }).geometry.coordinates as Position[][]);
  const place: Place = {
    uid: crypto.randomUUID(),
    name: "Rest of the map",
    geometry: { type: "MultiPolygon", coordinates: rest },
    enabled: true,
    pinned: true,
  };
  return { type: "places/add", id: layer.id, places: rest.length ? [place] : [] };
}

/** Gives the ground that several regions claim to the first of them. */
export async function removeOverlaps(layer: Layer): Promise<CreatorAction> {
  const regions = enabledPlaces(layer);
  const cleaned = await requestGeometry({
    kind: "removeRegionOverlaps",
    regions: regions.map((p) => turf.feature(p.geometry as Shape)),
  });
  const shapes = new Map(regions.map((p, i) => [p.uid, cleaned[i].geometry as Shape]));
  const items = layer.items.map((p) => ({ ...p, geometry: shapes.get(p.uid) ?? p.geometry }));
  return { type: "layer/shapes", id: layer.id, items, noOverlaps: true };
}

/** How far lighter borders and lines may stray from the original. */
const LIGHTER_METERS = 10;

export function makeLighter(layer: Layer): CreatorAction {
  const simplify =
    layer.family === "polygons" ? simplifyPolygonLayerTopology : simplifyLineLayerTopology;
  const { items } = simplify(layer.items, LIGHTER_METERS);
  return { type: "layer/shapes", id: layer.id, items };
}

/** Asks how far its border is, for areas nobody hides in, such as lakes. */
export function asOutline(layer: Layer): CreatorAction {
  const items = layer.items.map((p) => {
    const line = turf.polygonToLine(p.geometry as Shape);
    const parts = turf.flattenReduce(
      line,
      (found: Position[][], { geometry }) =>
        geometry.type === "LineString" ? [...found, geometry.coordinates as Position[]] : found,
      [],
    );
    return { ...p, geometry: { type: "MultiLineString" as const, coordinates: parts } };
  });
  return {
    type: "all",
    actions: [
      {
        type: "layer/edit",
        id: layer.id,
        patch: { family: "lines", enabledFor: ["measuring"], noOverlaps: undefined },
      },
      { type: "layer/shapes", id: layer.id, items },
    ],
  };
}
