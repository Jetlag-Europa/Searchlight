import type { GameDefinition, Position } from "@searchlight/shared";

import type { QualityIssue } from "@/game-definition/inspect";
import {
  addRest,
  asOutline,
  distanceOnly,
  enabledPlaces,
  makeLighter,
  removeOverlaps,
} from "@/lib/creator/checks/fixes";
import { count, type Tip } from "@/lib/creator/checks/tip";
import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import type { Shape } from "@/lib/creator/geometry/shapes";
import { placesFrom } from "@/lib/creator/import/items";
import { suggestSingularLayerName } from "@/lib/creator/import/names";
import { decodeImportedText } from "@/lib/creator/import/text";
import { splitOf } from "@/lib/creator/split";
import {
  type CreatorAction,
  type CreatorDoc,
  freeLayerName,
  type Layer,
} from "@/lib/creator/state/doc";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** What the checker's codes about a question mean for the map, and what fixes them. */
const ABOUT_LAYER: Record<string, (doc: CreatorDoc, layer: Layer) => Tip> = {
  "single-feature-matching": (_, layer) => single(layer),
  "single-feature-tentacle": (_, layer) => single(layer),
  "zones-outside-all-regions": (_, layer) => ({
    id: `no-zones:${layer.id}`,
    level: "problem",
    text: `No zone is in any ${layer.name}`,
    fix: { label: "Ask distance only", action: asOutline(layer) },
  }),
  "zones-outside-regions": (doc, layer) => {
    const answers = splitOf(doc, layer)?.answerOf ?? [];
    const uids = [...answers].flatMap(([uid, region]) => (region === null ? [uid] : []));
    return {
      id: `gaps:${layer.id}`,
      level: "tip",
      text: `${count(uids.length, "zone is", "zones are")} in no ${layer.name}`,
      fix: { label: "Add “Rest of the map”", action: () => addRest(doc, layer) },
      shows: { uids },
    };
  },
  "overlapping-regions": (doc, layer) => {
    const uids = zonesInTwo(doc, layer);
    return {
      id: `overlaps:${layer.id}`,
      level: "problem",
      text: `${count(uids.length, "zone is", "zones are")} in more than one ${layer.name}`,
      fix: { label: "Fix borders", action: () => removeOverlaps(layer) },
      shows: { uids },
    };
  },
  "no-overlaps-overlapping": (_, layer) => ({
    id: `overlaps:${layer.id}`,
    level: "problem",
    text: `${layer.name}: some borders overlap`,
    fix: { label: "Fix borders", action: () => removeOverlaps(layer) },
  }),
  "repeated-names": (_, layer) => ({
    id: `parts:${layer.id}`,
    level: "problem",
    text: `${layer.name}: some have the same name`,
    fix: {
      label: "Join them",
      action: { type: "layer/shapes", id: layer.id, items: placesFrom(enabledPlaces(layer)) },
    },
  }),
  "heavy-geometry": (_, layer) => ({
    id: `heavy:${layer.id}`,
    level: "tip",
    text: `${layer.name}: very detailed ${layer.family === "lines" ? "lines" : "borders"} make it slow`,
    fix: { label: "Make lighter", action: () => makeLighter(layer) },
  }),
  "plural-layer-name": ({ layers }, { id, name }) => {
    const free = freeLayerName(layers, suggestSingularLayerName(name), id);
    return {
      id: `plural:${id}`,
      level: "tip",
      text: `Players will read “Same ${name}?”`,
      fix: {
        label: `Rename to ${free}`,
        action: { type: "layer/edit", id, patch: { name: free } },
      },
    };
  },
  "layer-coordinates-swapped": (_, layer) => {
    const items = layer.items.map((p) => {
      const [lng, lat] = p.geometry.coordinates as Position;
      return { ...p, geometry: { type: "Point" as const, coordinates: [lat, lng] as Position } };
    });
    return {
      id: `swapped:${layer.id}`,
      level: "problem",
      text: `${layer.name}: latitude and longitude are the wrong way round`,
      fix: { label: "Switch them", action: { type: "layer/shapes", id: layer.id, items } },
    };
  },
};

function single(layer: Layer): Tip {
  return {
    id: `single:${layer.id}`,
    level: "problem",
    text: `Only one ${layer.name}, so everyone has the same`,
    fix: distanceOnly(layer),
    shows: { layerId: layer.id, uids: enabledPlaces(layer).map((p) => p.uid) },
  };
}

function zonesInTwo({ stations }: CreatorDoc, layer: Layer): string[] {
  const regions = enabledPlaces(layer).map((p) => p.geometry as Shape);
  return stations.flatMap(({ enabled, uid, lng, lat }) => {
    let found = 0;
    const isInTwo = enabled && regions.some((r) => pointInArea([lng, lat], r) && ++found > 1);
    return isInTwo ? [uid] : [];
  });
}

/** What its codes about the whole map mean. */
const ABOUT_MAP: Record<string, (doc: CreatorDoc) => Tip> = {
  "zones-outside-play-area": ({ stations, playArea }) => {
    const uids = stations
      .filter((s) => s.enabled && !pointInPlayAreaMask(s.lng, s.lat, playArea!))
      .map((s) => s.uid);
    const isAll = uids.length === stations.filter((s) => s.enabled).length;
    return {
      id: "zones-outside",
      level: "problem",
      text: isAll
        ? "Every zone is outside the play area"
        : `${count(uids.length, "zone is", "zones are")} outside`,
      // A play area that leaves out everything is more likely the wrong one.
      ...(!isAll && {
        fix: {
          label: "Remove",
          action: { type: "stations/on", uids, on: false },
          done: `${count(uids.length, "station", "stations")} removed`,
        },
      }),
      shows: { uids },
    };
  },
  "center-outside-play-area": opensElsewhere,
  "bounds-too-large": opensElsewhere,
  "escaped-name": (doc) => ({
    id: "codes",
    level: "problem",
    text: "Some names have codes in them, such as “&amp;”",
    fix: { label: "Clean them up", action: decodeNames(doc) },
  }),
  "large-file": ({ layers }) => {
    const shapes = layers.filter((l) => l.family !== "points");
    const [heaviest] = shapes.sort((a, b) => b.vertexCount - a.vertexCount);
    return {
      id: "large-file",
      level: "tip",
      text: "This is a very large game, slow to load on phones",
      ...(heaviest && {
        fix: { label: `Make ${heaviest.name} lighter`, action: () => makeLighter(heaviest) },
      }),
    };
  },
};

function opensElsewhere({ preserved }: CreatorDoc): Tip {
  const patch = { preserved: preserved && { ...preserved, bounds: undefined, center: undefined } };
  return {
    id: "view",
    level: "problem",
    text: "Players' maps would open in the wrong place",
    fix: { label: "Open on the play area", action: { type: "set", patch } },
  };
}

function decodeNames({ name, stations, layers }: CreatorDoc): CreatorAction {
  const actions: CreatorAction[] = [];
  const decoded = (text: string) => {
    const clean = decodeImportedText(text);
    return clean === text ? null : clean;
  };
  const mapName = decoded(name);
  if (mapName) actions.push({ type: "set", patch: { name: mapName } });
  for (const s of stations) {
    const clean = decoded(s.name);
    if (clean) actions.push({ type: "stations/edit", uids: [s.uid], patch: { name: clean } });
  }
  for (const { id, name: question, items } of layers) {
    const cleanQuestion = decoded(question);
    if (cleanQuestion) actions.push({ type: "layer/edit", id, patch: { name: cleanQuestion } });
    for (const p of items) {
      const clean = decoded(p.name);
      if (clean) actions.push({ type: "places/edit", id, uids: [p.uid], patch: { name: clean } });
    }
  }
  return { type: "all", actions };
}

/**
 * The game checker's findings in the words of the map: check-game.mjs decides
 * what is wrong with a game, here and on the import page. Its other notes are
 * about files written by hand; what it calls a defect always shows.
 */
export function issueTips(
  doc: CreatorDoc,
  definition: GameDefinition,
  issues: readonly QualityIssue[],
): Tip[] {
  const tips = new Map<string, Tip>();
  for (const { code = "", path, message, level, strict } of issues) {
    const name = definition.features?.[Number(/^\/features\/(\d+)/.exec(path)?.[1])]?.name;
    const layer = doc.layers.find((l) => l.name.trim() === name);
    const isWrong = strict || level === "error";
    const isHarmless = code === "heavy-geometry" && level === "note";
    const tip =
      ABOUT_MAP[code]?.(doc) ??
      (layer && !isHarmless ? ABOUT_LAYER[code]?.(doc, layer) : undefined) ??
      (isWrong ? { id: `check:${code}${path}`, level: "problem" as const, text: message } : null);
    if (!tip || tips.has(tip.id)) continue;
    tips.set(tip.id, isWrong ? { ...tip, level: "problem", isWrong } : tip);
  }
  return [...tips.values()];
}
