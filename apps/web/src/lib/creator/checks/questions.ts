import type { FeatureEnabledFor, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { layerSlugOf, validateCreatorLayers } from "@/lib/creator/assemble";
import { loadLayer, type RegionLevel } from "@/lib/creator/build/build";
import { mergeImportedByName, suggestSingularLayerName } from "@/lib/creator/importFile";
import { normalizeMatchName } from "@/lib/creator/names";
import {
  buildPlayAreaMask,
  pointInPlayAreaMask,
  simplifyLineLayerTopology,
  simplifyPolygonLayerTopology,
} from "@/lib/creator/osmGeometry";
import { tryPlayAreaBounds } from "@/lib/creator/playArea";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { Tip } from "@/lib/creator/readiness";
import { type Split, splitOf } from "@/lib/creator/split";
import {
  type CreatorAction,
  type CreatorDoc,
  freeLayerName,
  type Layer,
  type Place,
  reduce,
  type Station,
} from "@/lib/creator/state/doc";
import { dispatch, openPanel } from "@/lib/creator/state/store";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

type Shape = Extract<Place["geometry"], { type: "Polygon" | "MultiPolygon" }>;

const MOST_PLACES = 200;
const KEPT_PLACES = 100;
const SAME_PLACE_METERS = 300;
/** Share of zones with a place in reach below which "Which is closest?" is seldom worth asking. */
const FEW_IN_REACH = 0.15;
/** Corners in borders or lines from which their questions get slow, and how close together is no use. */
const MOST_CORNERS = 20_000;
const DENSE_METERS = 50;
const LIGHTER_METERS = 10;
/** Share of zones two sets of regions put in the same groups before they ask the same thing. */
const SAME_REGIONS_SHARE = 0.8;
/** A radar this large compared to the map's diagonal nearly always says yes. */
const WIDEST_RADAR_SHARE = 0.75;

const without = (layer: Layer, ...kinds: FeatureEnabledFor[]): CreatorAction => {
  const enabledFor = layer.enabledFor.filter((kind) => !kinds.includes(kind));
  return enabledFor.length
    ? { type: "layer/edit", id: layer.id, patch: { enabledFor } }
    : { type: "layer/remove", id: layer.id };
};
const remove = (layer: Layer, label = "Remove question"): NonNullable<Tip["fix"]> => ({
  label,
  action: { type: "layer/remove", id: layer.id },
  done: `${layer.name} removed`,
});
const distanceOnly = (layer: Layer): NonNullable<Tip["fix"]> =>
  layer.enabledFor.includes("measuring")
    ? { label: "Ask distance only", action: without(layer, "matching", "tentacle") }
    : remove(layer);

const open = (layer: Layer) => () => openPanel({ id: "question", layerId: layer.id });

/** Places that are another one mapped twice: on the same spot, or with the same name close by. */
function doublesOf(places: Place[]): string[] {
  const spots = new Set<string>();
  const byName = new Map<string, Position[]>();
  return places.flatMap((p) => {
    const at = p.geometry.coordinates as Position;
    const same = byName.get(normalizeMatchName(p.name)) ?? [];
    const isNear = (other: Position) =>
      turf.distance(other, at, { units: "meters" }) < SAME_PLACE_METERS;
    if (spots.has(at.join()) || same.some(isNear)) return [p.uid];
    spots.add(at.join());
    byName.set(normalizeMatchName(p.name), [...same, at]);
    return [];
  });
}

/** Zones with a place in reach of "Which is closest?". */
function zonesInReach(doc: CreatorDoc, places: Place[], split: Split): number {
  const reach = doc.size === "large" ? 25_000 : 2_000;
  const at = new Map(places.map((p) => [p.uid, p.geometry.coordinates as Position]));
  return doc.stations.filter((s) => {
    const nearest = at.get(split.answerOf.get(s.uid) ?? "");
    return nearest && turf.distance(nearest, [s.lng, s.lat], { units: "meters" }) <= reach;
  }).length;
}

const list = (names: string[]) => new Intl.ListFormat("en").format(names);

/** Something wrong with single places, over all questions: they are switched off in one go. */
function placesTip(
  id: string,
  layers: Layer[],
  pick: (places: Place[], layer: Layer) => string[],
  text: (count: number) => string,
  label: string,
): Tip | null {
  const found = layers.flatMap((layer) => {
    if (layer.family !== "points") return [];
    const uids = pick(
      layer.items.filter((p) => p.enabled),
      layer,
    );
    return uids.length ? [{ layer, uids }] : [];
  });
  if (!found.length) return null;
  const count = found.reduce((sum, { uids }) => sum + uids.length, 0);
  const [{ layer, uids }] = found;
  return {
    id,
    level: "tip",
    text: `${found.length === 1 ? `${layer.name}: ` : ""}${text(count)}`,
    fix: {
      label,
      action: {
        type: "all",
        actions: found.map((f) => ({ type: "places/on", id: f.layer.id, uids: f.uids, on: false })),
      },
      done: count === 1 ? "1 place removed" : `${count} places removed`,
    },
    ...(found.length === 1 && { shows: { layerId: layer.id, uids } }),
  };
}

const doublesTip = (layers: Layer[]) =>
  placesTip(
    "doubles",
    layers,
    doublesOf,
    (n) => (n === 1 ? "1 place is mapped twice" : `${n} places are mapped twice`),
    "Remove doubles",
  );

/** By the rules places outside the play area don't exist, but the app would count them. */
const outsideTip = ({ playArea }: CreatorDoc, layers: Layer[]) =>
  placesTip(
    "outside",
    layers,
    (places, { source }) => {
      const area = playArea && buildPlayAreaMask(playArea, source?.marginKm);
      const isOutside = ([lng, lat]: Position) => area && !pointInPlayAreaMask(lng, lat, area);
      return places.filter((p) => isOutside(p.geometry.coordinates as Position)).map((p) => p.uid);
    },
    (n) => (n === 1 ? "1 place is outside the play area" : `${n} places are outside the play area`),
    "Remove",
  );

/** Questions whose places are out of reach of "Which is closest?" for most zones. */
function farTip(doc: CreatorDoc, layers: Layer[]): Tip | null {
  if (doc.size === "small") return null;
  const far = layers.filter((layer) => {
    if (!layer.enabledFor.includes("tentacle")) return false;
    const split = splitOf(doc, layer);
    const places = layer.items.filter((p) => p.enabled);
    return (
      split && places.length > 1 && zonesInReach(doc, places, split) < split.total * FEW_IN_REACH
    );
  });
  if (!far.length) return null;
  return {
    id: "far",
    level: "tip",
    text: `${list(far.map((l) => l.name))}: too far apart for “Which is closest?”`,
    fix: {
      label: "Don't ask it",
      action: { type: "all", actions: far.map((l) => without(l, "tentacle")) },
    },
  };
}

function manyTip(doc: CreatorDoc, layer: Layer, count: number): Tip {
  const limit: CreatorAction = { type: "layer/edit", id: layer.id, patch: { limit: KEPT_PLACES } };
  const after = reduce(doc, limit).layers.find((l) => l.id === layer.id)!;
  // Places chosen by hand stay whatever the limit.
  const works = after.items.filter((p) => p.enabled).length <= KEPT_PLACES;
  return {
    id: `many:${layer.id}`,
    level: "tip",
    text: `${layer.name}: ${count.toLocaleString("en")} places is a lot`,
    fix: works
      ? { label: `Keep the best ${KEPT_PLACES}`, action: limit }
      : { label: "Choose", action: open(layer) },
  };
}

/** Turns the play area outside every region into a region of its own. */
function addRest(doc: CreatorDoc, layer: Layer, regions: Place[]): void {
  const area = doc.playArea!.features.map((f) => f.geometry);
  const rest = area
    .map((a) => polygonDifference([a, ...regions.map((p) => p.geometry as Shape)]))
    .flatMap((left) => (left ? turf.flatten(left).features : []))
    // Not the hairlines between two borders drawn slightly differently.
    .filter((part) => turf.area(part) > 10_000)
    .map((part) => turf.truncate(part, { precision: 6 }).geometry.coordinates as Position[][]);
  if (!rest.length) return;
  const place: Place = {
    uid: crypto.randomUUID(),
    name: "Rest of the map",
    geometry: { type: "MultiPolygon", coordinates: rest },
    enabled: true,
    pinned: true,
  };
  dispatch({ type: "places/add", id: layer.id, places: [place] });
}

/** Gives the ground that several regions claim to the first of them. */
async function removeOverlaps(layer: Layer, regions: Place[]): Promise<void> {
  const cleaned = await requestGeometry({
    kind: "removeRegionOverlaps",
    regions: regions.map((p) => turf.feature(p.geometry as Shape)),
  });
  const shapes = new Map(regions.map((p, i) => [p.uid, cleaned[i].geometry as Shape]));
  const items = layer.items.map((p) => ({ ...p, geometry: shapes.get(p.uid) ?? p.geometry }));
  dispatch({ type: "layer/shapes", id: layer.id, items, noOverlaps: true });
}

function regionTips(doc: CreatorDoc, layer: Layer, regions: Place[], split: Split): Tip[] {
  const tips: Tip[] = [];
  const named = new Set(regions.map((p) => p.name));
  if (named.size < regions.length) {
    const raw = regions.map(({ name, geometry }) => ({
      name,
      geometry,
      family: "polygons" as const,
    }));
    tips.push({
      id: `parts:${layer.id}`,
      level: "problem",
      text: `${layer.name}: some regions share a name`,
      fix: {
        label: "Join them",
        action: { type: "layer/shapes", id: layer.id, items: mergeImportedByName(raw, "polygons") },
      },
    });
  }
  const inNone = doc.stations.filter((s) => split.answerOf.get(s.uid) === null).map((s) => s.uid);
  if (inNone.length === split.total) {
    tips.push({
      id: `no-zones:${layer.id}`,
      level: "problem",
      text: `No zone is in any ${layer.name}`,
      fix: distanceOnly(layer),
    });
    return tips;
  }
  if (inNone.length) {
    tips.push({
      id: `gaps:${layer.id}`,
      level: "tip",
      text: `${inNone.length} ${inNone.length === 1 ? "zone is" : "zones are"} in no ${layer.name}`,
      fix: { label: "Add “Rest of the map”", action: () => addRest(doc, layer, regions) },
      shows: { uids: inNone },
    });
  }
  const inTwo = layer.noOverlaps ? [] : zonesInTwo(doc.stations, regions);
  if (inTwo.length) {
    tips.push({
      id: `overlaps:${layer.id}`,
      level: "problem",
      text: `${inTwo.length} ${inTwo.length === 1 ? "zone is" : "zones are"} in more than one ${layer.name}`,
      fix: { label: "Fix borders", action: () => void removeOverlaps(layer, regions) },
      shows: { uids: inTwo },
    });
  }
  return tips;
}

const zonesInTwo = (stations: Station[], regions: Place[]) =>
  stations
    .filter((s) => {
      if (!s.enabled) return false;
      let found = 0;
      for (const { geometry } of regions) {
        if (pointInArea([s.lng, s.lat], geometry as Shape) && ++found > 1) return true;
      }
      return false;
    })
    .map((s) => s.uid);

/** Nearly the same answer for every zone: ask about smaller regions, or only the distance. */
function sameAnswerTip(
  doc: CreatorDoc,
  layer: Layer,
  split: Split,
  levels: RegionLevel[],
): Tip | null {
  if (split.verdict !== "same") return null;
  const current = levels.find((l) => l.key === layer.source?.key);
  const finer =
    current &&
    levels.find(
      (l) => l.count > current.count && !doc.layers.some((other) => other.source?.key === l.key),
    );
  const biggest = split.groups[0];
  return {
    id: `same:${layer.id}`,
    level: biggest.count === split.total ? "problem" : "tip",
    text:
      biggest.count === split.total
        ? `${layer.name} is always the same`
        : `${layer.name} is nearly always the same`,
    fix: finer
      ? {
          label: `Use ${finer.name}`,
          action: () =>
            void loadLayer(finer.key).then(
              (loaded) => loaded && dispatch({ type: "layer/remove", id: layer.id }),
            ),
        }
      : distanceOnly(layer),
  };
}

/** Whether the borders or lines have far more corners than anyone can see. */
function isTooDetailed(layer: Layer): boolean {
  if (layer.family === "points" || layer.vertexCount <= MOST_CORNERS) return false;
  const meters = layer.items.reduce(
    (sum, p) => sum + turf.length(turf.feature(p.geometry), { units: "meters" }),
    0,
  );
  return meters / layer.vertexCount < DENSE_METERS;
}

function makeLighter(layer: Layer): void {
  const simplify =
    layer.family === "polygons" ? simplifyPolygonLayerTopology : simplifyLineLayerTopology;
  const { items } = simplify(layer.items, LIGHTER_METERS);
  dispatch({ type: "layer/shapes", id: layer.id, items });
}

function layerTips(doc: CreatorDoc, layer: Layer, levels: RegionLevel[]): Tip[] {
  const { id, name, family, enabledFor } = layer;
  const on = layer.items.filter((p) => p.enabled);
  if (!on.length) {
    const unsure = layer.items.filter((p) => p.off === "extra").map((p) => p.uid);
    return [
      unsure.length
        ? {
            id: `none:${id}`,
            level: "problem",
            text: `${name}: only ${unsure.length} that ${unsure.length === 1 ? "looks" : "look"} odd`,
            fix: { label: "Use anyway", action: { type: "places/on", id, uids: unsure, on: true } },
            shows: { layerId: id, uids: unsure },
          }
        : {
            id: `none:${id}`,
            level: "problem",
            text: `${name}: none on the map`,
            fix: remove(layer),
          },
    ];
  }
  const tips: Tip[] = [];
  const split = splitOf(doc, layer);
  const matching = enabledFor.includes("matching");
  if (on.length === 1 && family !== "lines" && (matching || enabledFor.includes("tentacle"))) {
    tips.push({
      id: `single:${id}`,
      level: "problem",
      text: `Only one ${name}, so everyone has the same`,
      fix: distanceOnly(layer),
      shows: { layerId: id, uids: [on[0].uid] },
    });
  } else {
    const same = matching && split && sameAnswerTip(doc, layer, split, levels);
    if (family === "points" && on.length > MOST_PLACES) tips.push(manyTip(doc, layer, on.length));
    if (family === "polygons" && matching && split) {
      tips.push(...regionTips(doc, layer, on, split));
    }
    if (same && !tips.some((t) => t.id === `no-zones:${id}`)) tips.push(same);
  }
  if (isTooDetailed(layer)) {
    tips.push({
      id: `heavy:${id}`,
      level: "tip",
      text: `${name}: very detailed ${family === "lines" ? "lines" : "borders"} make it slow`,
      fix: { label: "Make lighter", action: () => makeLighter(layer) },
    });
  }
  const singular = suggestSingularLayerName(name);
  if (singular !== name) {
    const free = freeLayerName(doc.layers, singular, id);
    tips.push({
      id: `plural:${id}`,
      level: "tip",
      text: `Players will read “Same ${name}?”`,
      fix: {
        label: `Rename to ${free}`,
        action: { type: "layer/edit", id, patch: { name: free } },
      },
    });
  }
  return tips;
}

/** The share of zones two sets of regions put in the same groups. */
function sameGroupsShare(a: Split, b: Split): number {
  const pairs = new Map<string, number>();
  for (const [uid, answer] of a.answerOf) {
    const pair = `${answer}|${b.answerOf.get(uid)}`;
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1);
  }
  // Each region of either set counts with the other set's region it shares most zones with.
  const share = (side: 0 | 1) => {
    const most = new Map<string, number>();
    for (const [pair, count] of pairs) {
      const key = pair.split("|")[side];
      most.set(key, Math.max(most.get(key) ?? 0, count));
    }
    return [...most.values()].reduce((sum, n) => sum + n, 0) / a.total;
  };
  return Math.min(share(0), share(1));
}

function sameRegionTips(doc: CreatorDoc, layers: Layer[]): Tip[] {
  const sets = layers
    .filter((l) => l.family === "polygons" && l.enabledFor.includes("matching"))
    .flatMap((layer) => {
      const split = splitOf(doc, layer);
      return split && split.verdict !== "same" ? [{ layer, split }] : [];
    });
  return sets.flatMap(({ layer, split }, i) => {
    const twin = sets.slice(0, i).find((o) => sameGroupsShare(o.split, split) > SAME_REGIONS_SHARE);
    if (!twin) return [];
    return [
      {
        id: `twin:${layer.id}`,
        level: "tip" as const,
        text: `${twin.layer.name} and ${layer.name} are nearly the same`,
        fix: remove(layer, `Remove ${layer.name}`),
      },
    ];
  });
}

function nameTips(doc: CreatorDoc, layers: Layer[]): Tip[] {
  if (!validateCreatorLayers(layers).length) return [];
  const taken = new Set<string>();
  return layers.flatMap((layer) => {
    const slug = layerSlugOf(layer.name);
    if (slug && !taken.has(slug)) {
      taken.add(slug);
      return [];
    }
    return [
      {
        id: `name:${layer.id}`,
        level: "blocker" as const,
        text: slug
          ? `Two questions are called ${layer.name}`
          : `“${layer.name}” needs a letter from a to z or a digit`,
        fix: slug
          ? {
              label: "Rename one",
              action: {
                type: "layer/edit" as const,
                id: layer.id,
                patch: { name: freeLayerName(doc.layers, layer.name, layer.id) },
              },
            }
          : { label: "Rename", action: open(layer) },
      },
    ];
  });
}

function radarTip(doc: CreatorDoc): Tip | null {
  const bounds = doc.playArea && tryPlayAreaBounds(doc.playArea);
  if (!bounds || !Array.isArray(doc.radars)) return null;
  const [west, south, east, north] = bounds;
  const diagonal = turf.distance([west, south], [east, north], { units: "meters" });
  const radars = doc.radars.filter(
    (r) => convertDistanceUnit(r, doc.unit, "meters") < diagonal * WIDEST_RADAR_SHARE,
  );
  const tooWide = doc.radars.length - radars.length;
  if (!tooWide) return null;
  return {
    id: "radar",
    level: "tip",
    text:
      tooWide === 1
        ? "1 radar is as large as the map"
        : `${tooWide} radars are as large as the map`,
    fix: {
      label: "Remove",
      action: { type: "set", patch: { radars: radars.length ? radars : false } },
    },
  };
}

export function questionTips(doc: CreatorDoc, levels: RegionLevel[]): Tip[] {
  const layers = doc.layers.filter((l) => l.enabledFor.length > 0);
  const tips = [
    ...nameTips(doc, layers),
    ...layers.flatMap((layer) => layerTips(doc, layer, levels)),
    ...sameRegionTips(doc, layers),
  ];
  for (const tip of [
    outsideTip(doc, layers),
    radarTip(doc),
    doublesTip(layers),
    farTip(doc, layers),
  ]) {
    if (tip) tips.push(tip);
  }
  const tentacles = layers.filter((l) => l.enabledFor.includes("tentacle"));
  if (doc.size === "small" && tentacles.length) {
    tips.push({
      id: "small-tentacles",
      level: "tip",
      text: "Small games don't ask “Which is closest?”",
      fix: {
        label: "Turn it off",
        action: { type: "all", actions: tentacles.map((l) => without(l, "tentacle")) },
      },
    });
  }
  if (!layers.length && doc.radars === false && !doc.thermometer) {
    tips.push({
      id: "no-questions",
      level: "problem",
      text: "No questions yet",
      fix: { label: "Add", action: () => openPanel({ id: "add" }) },
    });
  }
  return tips;
}
