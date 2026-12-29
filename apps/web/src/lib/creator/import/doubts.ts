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
/** Many places far from the others are no mistake. */
const MOST_FAR = 1 / 3;

/** Where programs put what they have no coordinates for. */
const isNullIsland = ([lng, lat]: Position) => Math.abs(lng) < 0.001 && Math.abs(lat) < 0.001;

/** Tells the places where nearly all are from a few much further away; `null` without such. */
export function mainGroup(all: readonly Position[]): ((at: Position) => boolean) | null {
  const real = all.filter((at) => !isNullIsland(at));
  if (!real.length) return null;
  const middle = middleOf(real);
  const kmTo = (at: Position) => turf.distance(middle, at, { units: "kilometers" });
  const distances = real.map(kmTo);
  const limit = Math.max(NEAR_KM, median(distances) * 20);
  const far = distances.filter((km) => km > limit).length;
  if (far === 0 && real.length === all.length) return null;
  return far > real.length * MOST_FAR
    ? (at) => !isNullIsland(at)
    : (at) => !isNullIsland(at) && kmTo(at) <= limit;
}

/** Something in a file that is far away from everything else. */
export interface Stray {
  feature: ImportedRawFeature;
  /** With latitude and longitude switched it would be where the others are. */
  isTurned: boolean;
}

/** The few things in a file that can hardly belong to its map, such as pins at 0, 0. */
export function straysIn(folders: readonly ImportedFolder[]): Stray[] {
  const all = folders.flatMap(({ features }) =>
    features.map((feature) => ({
      feature,
      at: middleOf(turf.coordAll(feature.geometry) as Position[]),
    })),
  );
  const isNear = mainGroup(all.map(({ at }) => at));
  if (!isNear) return [];
  return all
    .filter(({ at }) => !isNear(at))
    .map(({ feature, at: [lng, lat] }) => ({
      feature,
      isTurned: Math.abs(lng) <= 90 && isNear([lat, lng]),
    }));
}
