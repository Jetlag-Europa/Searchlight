import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";
import { computed } from "nanostores";

import { type CompiledGame, compileGameDefinition } from "@/game-definition/compile";
import { assembleGameDefinition, validateCreatorLayers } from "@/lib/creator/assemble";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";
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
    stations: doc.stations,
    extraHidingZones: doc.extraZones,
    preservedMetadata: doc.preserved,
    layers: doc.layers,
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

/** A station's zone size in the map's unit. */
export const radiusOf = (doc: Pick<CreatorDoc, "radius" | "tiers">, station: Station): number =>
  (station.tier && doc.tiers[station.tier]) || doc.radius;

export const enabledStations = (doc: Pick<CreatorDoc, "stations">) =>
  doc.stations.filter((s) => s.enabled);
