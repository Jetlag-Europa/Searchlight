import {
  type GameDefinition,
  type PlayAreaFeatureCollection,
  validateGameDefinition,
} from "@searchlight/shared";
import * as turf from "@turf/turf";
import { computed } from "nanostores";

import { type CompiledGame, compileGameDefinition } from "@/game-definition/compile";
import { savedAccessibilityRule } from "@/lib/creator/accessibility";
import { assembleGameDefinition, playedKinds, validateCreatorLayers } from "@/lib/creator/assemble";
import { savedRule } from "@/lib/creator/departures";
import { kindOf, kindTierOf } from "@/lib/creator/modes";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";
import { withPublishedIds } from "@/lib/creator/state/publishedIds";
import { $doc } from "@/lib/creator/state/store";

export type AssembledGame =
  | { ok: true; definition: GameDefinition; compiled: CompiledGame }
  | { ok: false; errors: string[] };

/** The finished game, or what stops it from being one. */
export function assembleGame(doc: CreatorDoc): AssembledGame {
  if (!doc.playArea) return { ok: false, errors: ["No play area"] };
  if (!doc.extraZones.length && !doc.stations.some((s) => s.enabled)) {
    return { ok: false, errors: ["No stations"] };
  }
  const nameErrors = validateCreatorLayers(doc.layers);
  if (nameErrors.length > 0) return { ok: false, errors: nameErrors };
  const { stations, layers, takenIds } = withPublishedIds(doc);
  const definition = assembleGameDefinition({
    name: doc.name,
    id: doc.customId,
    size: doc.size,
    unit: doc.unit,
    hidingRadius: doc.radius,
    tierOverrides: doc.tiers,
    radars: doc.radars,
    thermometer: doc.thermometer,
    stationNameLength: doc.stationNameLength,
    playArea: doc.playArea,
    stations: stations.map((s) => ({ ...s, tier: tierOf(doc, s) })),
    extraHidingZones: doc.extraZones,
    preservedMetadata: doc.preserved,
    layers,
    departures: savedRule(doc.stationRules.departures),
    accessibility: savedAccessibilityRule(doc.stationRules.accessibility),
    accessibilityContext: {
      rule: doc.stationRules.accessibility,
      activeModes: doc.stationRules.modes,
      coveredModes: doc.accessibilityInfo?.coveredModes,
    },
    takenIds,
  });
  const validation = validateGameDefinition(definition);
  if (!validation.valid) {
    return { ok: false, errors: validation.errors.map((e) => `${e.path}: ${e.message}`) };
  }
  try {
    return { ok: true, definition, compiled: compileGameDefinition(definition) };
  } catch (err) {
    return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
  }
}

/** Worked out only while something listens: it takes 10-35 ms on a big map, so not per key press. */
export const $game = computed($doc, assembleGame);

/** What the size of a station's zone depends on. */
export type ZoneSizes = Pick<CreatorDoc, "radius" | "tiers" | "stationRules">;

/** The name of a station's zone size: its own, or that of its kind of transport; none for the usual one. */
export function tierOf({ tiers, stationRules }: ZoneSizes, station: Station): string | undefined {
  if (station.tier) return station.tier;
  const kind = kindOf(station, stationRules.modes);
  return kind && kindTierOf(tiers, kind);
}

/** A station's zone size in the map's unit. */
export function radiusOf(doc: ZoneSizes, station: Station): number {
  const tier = tierOf(doc, station);
  return (tier && doc.tiers[tier]) || doc.radius;
}

export const zoneCount = (doc: Pick<CreatorDoc, "stations" | "extraZones">): number =>
  doc.extraZones.length + doc.stations.reduce((n, s) => n + Number(s.enabled), 0);

export const enabledStations = (doc: Pick<CreatorDoc, "stations">) =>
  doc.stations.filter((s) => s.enabled);

/** Every question players can ask, each kind of a subject counted. */
export const questionCount = (doc: CreatorDoc): number =>
  doc.layers.reduce((n, l) => n + playedKinds(l).length, 0) +
  [doc.radars, doc.thermometer, doc.stationNameLength].filter(Boolean).length;

const areas = new WeakMap<PlayAreaFeatureCollection, number>();

/** The play area's size in km². */
export function areaKm2(area: PlayAreaFeatureCollection): number {
  let km2 = areas.get(area);
  if (km2 === undefined) {
    km2 = turf.area(area as Parameters<typeof turf.area>[0]) / 1e6;
    areas.set(area, km2);
  }
  return km2;
}
