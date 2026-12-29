import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { pointInside } from "@/lib/creator/areaOps";
import { sideOf } from "@/lib/creator/sources/areaShape";
import type { LngLat } from "@/lib/creator/sources/grid";
import type { Shape } from "@/lib/creator/sources/osmRegions";
import type { Place } from "@/lib/creator/state/doc";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** Coarser sets of regions, downloaded when needed. */
type Loaders = readonly (() => Promise<readonly Place[]>)[];

const shapeOf = (region: Place) => region.geometry as Shape;

/** The zones that are in none of the regions. */
export const zonesOutside = <T extends LngLat>(zones: readonly T[], regions: readonly Place[]) =>
  zones.filter(({ lng, lat }) => !regions.some((r) => pointInArea([lng, lat], shapeOf(r))));

/** Of the play area: smaller parts are where two outlines don't quite meet. */
const PART_WORTH_HAVING = 0.0005;
/** With this much of it in none of the others it keeps its name, else it is a rest. */
const NEARLY_ALL = 0.9;

/** What of a region is in none of the others, without slivers that no zone is in. */
function partOutside(
  others: readonly Place[],
  region: Place,
  smallest: number,
  zones: readonly LngLat[],
): Shape | null {
  const part = polygonDifference([region, ...others].map(shapeOf))?.geometry as Shape | undefined;
  if (!part) return null;
  const worth = polygonsOf(part).filter((coordinates) => {
    const polygon: Shape = { type: "Polygon", coordinates };
    return turf.area(polygon) > smallest || zones.some((z) => pointInArea([z.lng, z.lat], polygon));
  });
  return worth.length > 0 ? { type: "MultiPolygon", coordinates: worth } : null;
}

/**
 * Regions with coarser ones for the zones that are in none, the finest first, so that each has
 * an answer: a town without districts is one region, as is the rest of one that has just a few.
 */
export async function fillGaps(
  regions: readonly Place[],
  area: PlayAreaFeatureCollection,
  zones: readonly LngLat[],
  coarser: Loaders,
): Promise<Place[]> {
  const smallest = sideOf(area) ** 2 * PART_WORTH_HAVING;
  const filled = [...regions];
  for (const load of coarser) {
    const outside = zonesOutside(zones, filled);
    if (zones.length > 0 && outside.length === 0) break;
    for (const region of await load()) {
      const isWanted =
        zones.length === 0 || zonesOutside(outside, [region]).length < outside.length;
      const part = isWanted && partOutside(filled, region, smallest, outside);
      if (!part) continue;
      const isRest = turf.area(part) < NEARLY_ALL * turf.area(shapeOf(region));
      const missed = zonesOutside(outside, [{ ...region, geometry: part }]).length;
      if (isRest && missed === outside.length) continue;
      const ref = isRest ? `${region.ref}/rest` : region.ref;
      const name = isRest ? `Rest of ${region.name}` : region.name;
      filled.push({ ...region, uid: `region-${ref}`, ref, name, geometry: part });
    }
  }
  return filled;
}

/**
 * Regions that share a name get that of the coarser region they are in: "Zhongshan (Taipei)".
 * Those in the same one are parts of one region.
 */
export async function withDistinctNames(regions: Place[], coarser: Loaders): Promise<Place[]> {
  const isShared = (all: readonly Place[]) => {
    const uses = Map.groupBy(all, (r) => r.name);
    return (r: Place) => uses.get(r.name)!.length > 1;
  };
  let named = regions;
  for (const load of coarser) {
    if (!named.some(isShared(named))) return named;
    const around = await load();
    const parentOf = (region: Place) => {
      const inside = pointInside(shapeOf(region));
      return around.find((r) => pointInArea(inside, shapeOf(r)))?.name;
    };
    const needsMore = isShared(named);
    named = named.map((region) => {
      const parent = around.length > 1 && needsMore(region) && parentOf(region);
      return parent ? { ...region, name: `${region.name} (${parent})` } : region;
    });
    if (around.length > 1) break;
  }
  return [...Map.groupBy(named, (r) => r.name).values()].map(([first, ...others]) => {
    if (others.length === 0) return first;
    const coordinates = [first, ...others].map(shapeOf).flatMap(polygonsOf);
    return { ...first, geometry: { type: "MultiPolygon", coordinates } };
  });
}

const polygonsOf = (shape: Shape) =>
  shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
