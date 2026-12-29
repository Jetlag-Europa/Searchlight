import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { sideOf } from "@/lib/creator/sources/areaShape";
import type { LngLat } from "@/lib/creator/sources/grid";
import type { Shape } from "@/lib/creator/sources/osmRegions";
import type { Place } from "@/lib/creator/state/doc";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

const shapeOf = (region: Place) => region.geometry as Shape;

/** The zones that are in none of the regions. */
export const zonesOutside = <T extends LngLat>(zones: readonly T[], regions: readonly Place[]) =>
  zones.filter(({ lng, lat }) => !regions.some((r) => pointInArea([lng, lat], shapeOf(r))));

/** Of the play area: smaller parts are where two outlines don't quite meet. */
const PART_WORTH_HAVING = 0.0005;
/** A region is taken as a whole when this much of it is in none of the others. */
const WHOLE = 0.9;

/** What of a region is in none of the others, without slivers that no zone is in. */
function partOutside(
  others: readonly Place[],
  region: Place,
  smallest: number,
  zones: readonly LngLat[],
): Shape | null {
  const part = polygonDifference([region, ...others].map(shapeOf))?.geometry as Shape | undefined;
  if (!part) return null;
  const polygons = part.type === "Polygon" ? [part.coordinates] : part.coordinates;
  const worth = polygons.filter((coordinates) => {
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
  coarser: readonly (() => Promise<readonly Place[]>)[],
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
      if (turf.area(part) > WHOLE * turf.area(shapeOf(region))) filled.push(region);
      else if (zonesOutside(outside, [{ ...region, geometry: part }]).length < outside.length) {
        const ref = `${region.ref}/rest`;
        const name = `Rest of ${region.name}`;
        filled.push({ ...region, uid: `region-${ref}`, ref, name, geometry: part });
      }
    }
  }
  return filled;
}
