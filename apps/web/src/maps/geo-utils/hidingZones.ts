import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import type { CompiledGame, CompiledHidingZone } from "@/game-definition/compile";
import type { StationCircle, StationPlace } from "@/maps/api";
import { keptOr, resultName, survivorsKey } from "@/maps/resultStore";

import { filterZoneIndexes } from "./geometryClient";

/** A zone's id, as the zone list and the disabled zones know it. */
export const zoneId = (zone: Pick<CompiledHidingZone, "id" | "coordinates">) => {
  const [lng, lat] = zone.coordinates;
  return String(zone.id) || `${lat},${lng}`;
};

/**
 * The game's hiding zones as the zone sidebar draws them. A station's zone is
 * a circle of its own radius, else its tier's, else the game's, times `scale`
 * (a curse can resize the zones); a polygon zone is its own area, whatever
 * the scale. Each carries its station (or a point inside the polygon) as its
 * properties.
 */
export function hidingZoneCircles(
  compiled: Pick<CompiledGame, "hidingZones">,
  scale = 1,
): StationCircle[] {
  const { stations = [] } = compiled.hidingZones;

  return stations.map((zone) => {
    const place: StationPlace = turf.point(zone.coordinates, {
      id: zoneId(zone),
      name: zone.name,
      ...(zone.tier ? { tier: zone.tier } : {}),
    });
    if (zone.area) return turf.feature(zone.area, place);

    return turf.circle(zone.coordinates, zone.radius.value * scale, {
      steps: 32,
      units: zone.radius.unit,
      properties: place,
    });
  });
}

/** How the zone sidebar shows the zones. */
export type ZoneDisplayStyle = "zones" | "stations" | "no-overlap" | "no-display";

/**
 * The layer the zone sidebar draws for the zones still in play: each zone or
 * each zone's station. The worker merges two or more zones for "no-overlap";
 * one zone is its own outline. With no zones (not worked out yet, all ruled
 * out, or all disabled by hand) there is nothing to draw, in every style.
 */
export function hidingZoneLayer(
  zones: StationCircle[],
  style: ZoneDisplayStyle,
): FeatureCollection {
  if (style === "no-display" || zones.length === 0) return turf.featureCollection([]);
  if (style === "stations") return turf.featureCollection(zones.map((zone) => zone.properties));
  return turf.featureCollection(zones);
}

const circlesByGame = new WeakMap<object, { scale: number; circles: StationCircle[] }>();

/**
 * {@link hidingZoneCircles}, kept per compiled game for the latest scale so a
 * zone stays the same object across recalculations. Only one scale is kept:
 * each multiplier typed into a zone size change is another full set of
 * zones. Callers must not mutate the result.
 */
function cachedHidingZoneCircles(
  compiled: Pick<CompiledGame, "hidingZones">,
  scale: number,
): StationCircle[] {
  const cached = circlesByGame.get(compiled);
  if (cached?.scale === scale) return cached.circles;
  const circles = hidingZoneCircles(compiled, scale);
  circlesByGame.set(compiled, { scale, circles });
  return circles;
}

/** Whether two zone lists hold the same zone objects, in any order. */
export function sameZones(a: readonly StationCircle[], b: readonly StationCircle[]): boolean {
  if (a.length !== b.length) return false;
  const zones = new Set(a);
  return b.every((zone) => zones.has(zone));
}

/** A question's still-possible region and the zone size it was asked at. */
export interface AnsweredRegion {
  region: FeatureCollection<Polygon | MultiPolygon> | null | undefined;
  zoneScale?: number;
}

export type FilterZones = (
  circles: Feature<Polygon | MultiPolygon>[],
  regions: FeatureCollection<Polygon | MultiPolygon>[],
) => Promise<number[]> | number[];

/**
 * The zones the hider can still be in, drawn at `currentScale`. A hider may
 * move within their zone, so a zone survives while it overlaps each
 * question's region on its own (see DissapearingAct), with the zone sized as
 * it was when that question was asked: a curse that resizes the zones changes
 * only what later answers say. A missing region eliminates everywhere.
 * Returns undefined once `isCurrent` turns false. A zone is the same object
 * every time for the same game and scale: don't mutate it.
 */
export async function survivingHidingZones(
  compiled: Pick<CompiledGame, "hidingZones">,
  answered: readonly AnsweredRegion[],
  currentScale: number,
  filterZones: FilterZones,
  isCurrent: () => boolean = () => true,
): Promise<StationCircle[] | undefined> {
  // The same zones as last time keep their objects, so the sidebar can
  // tell nothing changed and skip redrawing them.
  const current = cachedHidingZoneCircles(compiled, currentScale);
  const surviving = await survivingZoneIndexes(compiled, answered, filterZones, isCurrent, {
    scale: currentScale,
    circles: current,
  });
  return surviving?.map((index) => current[index]);
}

/**
 * Indexes into the game's zones of those {@link survivingHidingZones} keeps.
 * `known` passes zones already drawn at one scale, to reuse them.
 */
export async function survivingZoneIndexes(
  compiled: Pick<CompiledGame, "hidingZones">,
  answered: readonly AnsweredRegion[],
  filterZones: FilterZones,
  isCurrent: () => boolean = () => true,
  known?: { scale: number; circles: StationCircle[] },
): Promise<number[] | undefined> {
  const count = compiled.hidingZones.stations?.length ?? 0;
  if (count === 0 || answered.length === 0) {
    return Array.from({ length: count }, (_, index) => index);
  }
  if (answered.some(({ region }) => !region)) return [];
  // The zone list and every answer split's card ask about the same regions
  // after each refresh: they share one count.
  let shared = survivors.find(
    (entry) =>
      entry.compiled === compiled &&
      entry.filterZones === filterZones &&
      entry.answered.length === answered.length &&
      entry.answered.every(
        ({ region, zoneScale }, index) =>
          region === answered[index].region && zoneScale === (answered[index].zoneScale ?? 1),
      ),
  );
  if (!shared) {
    shared = {
      compiled,
      filterZones,
      answered: answered.map(({ region, zoneScale = 1 }) => ({ region, zoneScale })),
      surviving: keptOr(keptSurvivorsKey(compiled, answered, filterZones), () =>
        countSurvivors(compiled, answered, filterZones, known),
      ),
    };
    const entry = shared;
    survivors.unshift(entry);
    if (survivors.length > SURVIVOR_COUNTS) survivors.pop();
    entry.surviving.catch(() => {
      const index = survivors.indexOf(entry);
      if (index >= 0) survivors.splice(index, 1);
    });
  }
  const surviving = await shared.surviving;
  return isCurrent() ? [...surviving] : undefined;
}

// The last few counts: the map's, and those planning mode's cards ask for.
const SURVIVOR_COUNTS = 4;
const survivors: {
  compiled: object;
  filterZones: FilterZones;
  answered: { region: unknown; zoneScale: number }[];
  surviving: Promise<number[]>;
}[] = [];

/**
 * What a count is kept on the device under (see maps/resultStore.ts), if
 * every region and the game have a key, and it is the geometry worker's.
 */
function keptSurvivorsKey(
  compiled: object,
  answered: readonly AnsweredRegion[],
  filterZones: FilterZones,
): string | undefined {
  const revision = resultName(compiled);
  if (filterZones !== filterZoneIndexes || revision === undefined) return undefined;
  return survivorsKey(
    revision,
    answered.map(({ region, zoneScale = 1 }) => ({ key: resultName(region), zoneScale })),
  );
}

async function countSurvivors(
  compiled: Pick<CompiledGame, "hidingZones">,
  answered: readonly AnsweredRegion[],
  filterZones: FilterZones,
  known?: { scale: number; circles: StationCircle[] },
): Promise<number[]> {
  const count = compiled.hidingZones.stations?.length ?? 0;
  let surviving = Array.from({ length: count }, (_, index) => index);
  const regionsByScale = new Map<number, FeatureCollection<Polygon | MultiPolygon>[]>();
  for (const { region, zoneScale = 1 } of answered) {
    const regions = regionsByScale.get(zoneScale) ?? [];
    regions.push(region!);
    regionsByScale.set(zoneScale, regions);
  }

  // Narrowed by each zone size in turn.
  for (const [scale, regions] of regionsByScale) {
    const circles = scale === known?.scale ? known.circles : hidingZoneCircles(compiled, scale);
    const kept = await filterZones(
      surviving.map((index) => circles[index]),
      regions,
    );
    surviving = kept.map((index) => surviving[index]);
    if (surviving.length === 0) break;
  }
  return surviving;
}
