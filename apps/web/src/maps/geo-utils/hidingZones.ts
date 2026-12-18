import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import type { CompiledGame, CompiledHidingZone } from "@/game-definition/compile";
import type { StationCircle, StationPlace } from "@/maps/api";
import { keptOr, resultName, survivorsKey } from "@/maps/resultStore";

import { filterZoneIndexes, filterZonesInWorker } from "./geometryClient";
import { calculateFilterZoneIndexes } from "./zoneFilter";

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
  return stations.map((zone) => hidingZoneCircle(zone, scale));
}

/** One zone of {@link hidingZoneCircles}. */
function hidingZoneCircle(zone: CompiledHidingZone, scale: number): StationCircle {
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

const circlesByGame = new WeakMap<
  object,
  { scale: number; circles: (StationCircle | undefined)[] }
>();

/**
 * The zones at `indexes` of {@link hidingZoneCircles}, kept per compiled game
 * for the latest scale so a zone stays the same object across
 * recalculations. Each is drawn the first time it is asked for: a game can
 * have thousands of zones, and the page mostly shows the few left. Only one
 * scale is kept: each multiplier typed into a zone size change is another
 * set of zones. Callers must not mutate the result.
 */
function cachedZoneCircles(
  compiled: Pick<CompiledGame, "hidingZones">,
  scale: number,
  indexes: readonly number[],
): StationCircle[] {
  let cached = circlesByGame.get(compiled);
  if (cached?.scale !== scale) {
    cached = { scale, circles: [] };
    circlesByGame.set(compiled, cached);
  }
  const { circles } = cached;
  const stations = compiled.hidingZones.stations ?? [];
  return indexes.map((index) => (circles[index] ??= hidingZoneCircle(stations[index], scale)));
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

/** Some of a game's zones: those at `indexes`, drawn at `scale`. */
export interface ZoneSet {
  compiled: Pick<CompiledGame, "hidingZones">;
  scale: number;
  indexes: readonly number[];
}

/**
 * Which zones overlap every region, by their place in the list. Either a
 * function of the zones drawn on this thread (calculateFilterZoneIndexes, in
 * tests), or a filter that draws them itself from a {@link ZoneSet}: the page
 * has the geometry worker do it (filterZonesInWorker), as drawing thousands of
 * zones, and sending them over, took it tens of milliseconds.
 */
export type FilterZones =
  | ((
      circles: Feature<Polygon | MultiPolygon>[],
      regions: FeatureCollection<Polygon | MultiPolygon>[],
    ) => Promise<number[]> | number[])
  | {
      filterZoneSet: (
        zones: ZoneSet,
        regions: FeatureCollection<Polygon | MultiPolygon>[],
      ) => Promise<number[]>;
    };

/** Of `zones`, the places (into `zones.indexes`) of those `filterZones` keeps. */
export function filterZoneSet(
  filterZones: FilterZones,
  zones: ZoneSet,
  regions: FeatureCollection<Polygon | MultiPolygon>[],
): Promise<number[]> | number[] {
  if (typeof filterZones !== "function") return filterZones.filterZoneSet(zones, regions);
  const stations = zones.compiled.hidingZones.stations ?? [];
  return filterZones(
    zones.indexes.map((index) => hidingZoneCircle(stations[index], zones.scale)),
    regions,
  );
}

/** What the worker needs to filter a game's zones (see filterZonesInWorker). */
export interface GameZoneFilterRequest {
  kind: "filterGameZones";
  /** Names the game's zones for the worker's drawn circles. */
  key: string;
  zones: CompiledHidingZone[];
  scale: number;
  indexes: number[];
  regions: FeatureCollection<Polygon | MultiPolygon>[];
}

// The worker's circles of its last few zone sets, each drawn as first asked
// for, by key and scale.
const workerCircles = new Map<string, { count: number; circles: (StationCircle | undefined)[] }>();

/**
 * Which of the zones at `indexes` overlap every region (see FilterZones),
 * drawing each zone the first time it is asked for.
 */
export function calculateGameZoneFilter({
  key,
  zones,
  scale,
  indexes,
  regions,
}: GameZoneFilterRequest): number[] {
  const cacheKey = `${key}:${scale}`;
  let cached = workerCircles.get(cacheKey);
  workerCircles.delete(cacheKey);
  if (cached?.count !== zones.length) cached = { count: zones.length, circles: [] };
  workerCircles.set(cacheKey, cached);
  if (workerCircles.size > 4) workerCircles.delete(workerCircles.keys().next().value!);
  const { circles } = cached;
  return calculateFilterZoneIndexes(
    indexes.map((index) => (circles[index] ??= hidingZoneCircle(zones[index], scale))),
    regions,
  );
}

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
  const surviving = await survivingZoneIndexes(compiled, answered, filterZones, isCurrent);
  // The same zones as last time keep their objects, so the sidebar can
  // tell nothing changed and skip redrawing them.
  return surviving && cachedZoneCircles(compiled, currentScale, surviving);
}

/** Indexes into the game's zones of those {@link survivingHidingZones} keeps. */
export async function survivingZoneIndexes(
  compiled: Pick<CompiledGame, "hidingZones">,
  answered: readonly AnsweredRegion[],
  filterZones: FilterZones,
  isCurrent: () => boolean = () => true,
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
        countSurvivors(compiled, answered, filterZones),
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
 * every region and the game have a key, and the geometry workers count it.
 */
function keptSurvivorsKey(
  compiled: object,
  answered: readonly AnsweredRegion[],
  filterZones: FilterZones,
): string | undefined {
  const revision = resultName(compiled);
  const workers = filterZones === filterZoneIndexes || filterZones === filterZonesInWorker;
  if (!workers || revision === undefined) return undefined;
  return survivorsKey(
    revision,
    answered.map(({ region, zoneScale = 1 }) => ({ key: resultName(region), zoneScale })),
  );
}

async function countSurvivors(
  compiled: Pick<CompiledGame, "hidingZones">,
  answered: readonly AnsweredRegion[],
  filterZones: FilterZones,
): Promise<number[]> {
  const count = compiled.hidingZones.stations?.length ?? 0;
  let surviving = Array.from({ length: count }, (_, index) => index);
  const regionsByScale = new Map<number, FeatureCollection<Polygon | MultiPolygon>[]>();
  for (const { region, zoneScale = 1 } of answered) {
    const regions = regionsByScale.get(zoneScale) ?? [];
    regions.push(region!);
    regionsByScale.set(zoneScale, regions);
  }

  // Narrowed by each region in turn, at the zone size it was asked at.
  for (const [scale, regions] of regionsByScale) {
    for (const region of regions) {
      const known = overlapsKnown(region!, compiled, scale, filterZones);
      const unknown = surviving.filter((index) => !known.has(index));
      if (unknown.length) {
        const kept = await filterZoneSet(filterZones, { compiled, scale, indexes: unknown }, [
          region!,
        ]);
        const overlapping = new Set(kept.map((place) => unknown[place]));
        for (const index of unknown) known.set(index, overlapping.has(index));
      }
      surviving = surviving.filter((index) => known.get(index));
      if (surviving.length === 0) return surviving;
    }
  }
  return surviving;
}

// Which zones each region was found to overlap, by zone index, per game,
// zone size and filter. The region cache hands back the same region object while its
// question's answer stays the same, so after one question changes, only its
// new region is tested, and only against the zones the others leave; a zone
// another region rules out is never tested again.
const overlapsByRegion = new WeakMap<
  object,
  { compiled: object; scale: number; filter: FilterZones; overlaps: Map<number, boolean> }[]
>();

function overlapsKnown(
  region: object,
  compiled: object,
  scale: number,
  filter: FilterZones,
): Map<number, boolean> {
  let known = overlapsByRegion.get(region);
  if (!known) overlapsByRegion.set(region, (known = []));
  let entry = known.find(
    (item) => item.compiled === compiled && item.scale === scale && item.filter === filter,
  );
  if (!entry) known.push((entry = { compiled, scale, filter, overlaps: new Map() }));
  return entry.overlaps;
}
