import type { Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { isMost } from "@/lib/creator/import/groups";
import type { ImportedFolder, ImportedRawFeature } from "@/lib/creator/import/parsed";
import { median, middleOf } from "@/lib/creator/import/whereabouts";

/** Degrees of longitude from a place that still count as the same part of the world. */
const NEAR_DEGREES = 20;
/** Nobody plays further south or north. */
const INHABITED = [-56, 72];

export const isInhabited = (lat: number) => lat > INHABITED[0] && lat < INHABITED[1];

/**
 * Whether latitude and longitude are probably the wrong way round: only
 * switched do most pins lie in the open map, or anywhere near this device.
 */
export function looksSwapped(
  points: readonly Position[],
  isInMap: ((at: Position) => boolean) | null,
): boolean {
  const here = new Date().getTimezoneOffset() / -4;
  const isNear = isInMap ?? (([lng]: Position) => Math.abs(lng - here) < NEAR_DEGREES);
  return isMost(points, (at) => !isNear(at) && isInhabited(at[0]) && isNear([at[1], at[0]]));
}

/** Pins closer together than this many kilometers may all belong to one map. */
const NEAR_KM = 200;

/** The few pins that are much further away than all others, such as those at 0, 0. */
export function farPins(folders: readonly ImportedFolder[]): Set<ImportedRawFeature> {
  const pins = folders.flatMap(({ features }) =>
    features.flatMap((feature) =>
      feature.geometry.type === "Point" ? [{ feature, at: feature.geometry.coordinates }] : [],
    ),
  );
  if (pins.length < 4) return new Set();
  const middle = middleOf(pins.map(({ at }) => at));
  const distances = pins.map(({ at }) => turf.distance(middle, at, { units: "kilometers" }));
  const limit = Math.max(NEAR_KM, median(distances) * 20);
  const far = pins.filter((_, i) => distances[i] > limit);
  return new Set(far.length * 4 <= pins.length ? far.map(({ feature }) => feature) : []);
}
