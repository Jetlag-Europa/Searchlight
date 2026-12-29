import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { cropRegionToPlayAreaMask } from "@/lib/creator/geometry/crop";
import { buildPlayAreaMask } from "@/lib/creator/geometry/mask";
import {
  areaBox,
  type AreaQuery,
  areaQuery,
  areaWkt,
  defaultTolerance,
  FOR_REGIONS,
  sideOf,
} from "@/lib/creator/sources/areaShape";
import { COUNTRIES, OWN_REGIONS } from "@/lib/creator/sources/countries";
import type { LngLat } from "@/lib/creator/sources/grid";
import {
  askRegions,
  type ListedRegion,
  listRegions,
  type Region,
  type RegionSetId,
  type Shape,
  TOWNS,
  townSet,
} from "@/lib/creator/sources/osmRegions";
import { fromParts } from "@/lib/creator/sources/parts";
import { fillGaps, withDistinctNames, zonesOutside } from "@/lib/creator/sources/regionGaps";
import {
  countyLevel,
  regionWord,
  townLevel,
  withoutSharedStart,
} from "@/lib/creator/sources/regionNames";
import { mapInSlices } from "@/lib/creator/sources/slices";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Place } from "@/lib/creator/state/doc";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

/** A set of regions that divides the play area. */
export interface RegionSet {
  id: RegionSetId;
  name: string;
  /** How many there are in the play area. */
  count: number;
  /** Zones that are in none of them, unless they are too few to matter. */
  outside: number;
  /** The share of the zones that are in the largest one. */
  largest: number;
}

const areaOf = (shape: Shape) => turf.area({ type: "Feature", properties: {}, geometry: shape });

// ── Fitting them to the play area ──────────────────────────────────────────

interface FittedRegions {
  items: Place[];
  /** Share of the play area they cover; over 1 when they overlap. */
  covered: number;
}

/** Cuts the regions off at the border of the play area, without the slivers of neighbours. */
async function fitRegions(
  regions: readonly Region[],
  { playArea, englishNames, signal }: FetchContext,
): Promise<FittedRegions> {
  const mask = buildPlayAreaMask(playArea);
  const total = sideOf(playArea) ** 2;
  let sum = 0;
  const inside = await mapInSlices(regions, signal, (region) => {
    const geometry = cropRegionToPlayAreaMask(region.shape, mask);
    if (!geometry) return [];
    const area = areaOf(geometry);
    const isSliver = area < areaOf(region.shape) * 0.02 && area < total * 0.005;
    if (isSliver && geometry !== region.shape) return [];
    sum += area;
    return [{ ...region, name: (englishNames && region.nameEn) || region.name, geometry }];
  });
  const fitted = inside.flat();
  const uses = Map.groupBy(fitted, (r) => r.name);
  const names = withoutSharedStart(
    fitted.map(({ name, longName }) => (longName && uses.get(name)!.length > 1 ? longName : name)),
  );
  const items = fitted.map(
    ({ ref, geometry }, i): Place => ({
      uid: `region-${ref}`,
      ref,
      name: names[i],
      geometry,
      enabled: true,
    }),
  );
  return { items, covered: sum / total };
}

/** Looking at which sets there are and then adding one shouldn't cut them to size twice. */
const fittedSets = new WeakMap<PlayAreaFeatureCollection, Map<string, Promise<FittedRegions>>>();

function remembered(
  key: string,
  { playArea, englishNames }: FetchContext,
  load: () => Promise<FittedRegions>,
): Promise<FittedRegions> {
  let known = fittedSets.get(playArea);
  if (!known) fittedSets.set(playArea, (known = new Map()));
  const full = `${key} ${englishNames}`;
  let fitted = known.get(full);
  if (!fitted) {
    known.set(full, (fitted = load()));
    fitted.catch(() => known.delete(full));
  }
  return fitted;
}

/** The regions as they are mapped, cut to the play area. */
const loadMapped = (id: RegionSetId, ctx: FetchContext) =>
  remembered(`mapped ${id}`, ctx, () => fitSet(id, ctx));

/** They are filled up to cover the area when at least this share of the zones is in them. */
const LEAST_INSIDE = 0.25;

/** The regions, with coarser ones wherever there are none. */
const loadFitted = (id: RegionSetId, ctx: FetchContext) =>
  remembered(id, ctx, async () => {
    const mapped = await loadMapped(id, ctx);
    if (id.startsWith(TOWNS) || mapped.items.length === 0) return mapped;
    const zones = await zonesOf(ctx);
    const inside = zones.length - zonesOutside(zones, mapped.items).length;
    if (inside < zones.length * LEAST_INSIDE) return mapped;
    const listed = await listRegions(ctx.playArea, ctx.signal);
    // Districts mapped as places, or by an office, are finer than any admin level of towns.
    const level = Number(id) || FINEST;
    const coarser = [...new Set(listed.map((r) => r.level))]
      .filter((other) => other < level && other > COUNTRY)
      .sort((a, b) => b - a)
      .map((other) => async () => (await loadMapped(String(other), ctx)).items);
    const filled = await fillGaps(mapped.items, ctx.playArea, zones, coarser);
    // Eleven wards among a dozen towns would make a question about towns.
    if (filled.length > 2 * mapped.items.length) return mapped;
    const items = await withDistinctNames(filled, coarser);
    const covered = items.reduce((sum, i) => sum + areaOf(i.geometry as Shape), 0);
    return { items, covered: covered / sideOf(ctx.playArea) ** 2 };
  });

const COUNTRY = 2;
const FINEST = 10;

/** The hiding zones; none when they aren't known. */
const zonesOf = async (ctx: FetchContext) =>
  (await ctx.stations().catch(() => [])).filter((s) => s.enabled);

const askSet = (id: RegionSetId, query: AreaQuery, signal: AbortSignal): Promise<Region[]> =>
  OWN_REGIONS.get(id)?.load(query.box, signal) ?? askRegions(id, query, signal);

async function fitSet(id: RegionSetId, ctx: FetchContext): Promise<FittedRegions> {
  const { playArea, signal } = ctx;
  const askPart = (part: PlayAreaFeatureCollection) =>
    askSet(id, areaQuery(part, FOR_REGIONS), signal);
  // What a town is depends on the regions around it, so those can't be asked for in parts.
  const regions = id.startsWith(TOWNS)
    ? await askPart(playArea)
    : await fromParts(playArea, askPart, (region) => region.ref);
  return fitRegions(regions, ctx);
}

/** A set of regions, cut to the play area. */
export async function loadRegions(
  id: RegionSetId,
  ctx: FetchContext,
  toleranceMeters = defaultTolerance(ctx.playArea),
): Promise<Place[]> {
  const { items } = await loadFitted(id, ctx);
  const simpler = await requestGeometry({ kind: "simplifyRegions", items, toleranceMeters });
  ctx.signal.throwIfAborted();
  return simpler.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

// ── Which sets there are ───────────────────────────────────────────────────

const MOST_REGIONS = 3000;
/** Up to here the outlines are downloaded to look at them; above, sizes must do. */
const MOST_CHECKED = 400;
const COVERS = 0.9;
/** A station right on the border can end up just outside. */
const FEW = 0.01;
/** With more of the zones in no region, it isn't offered. */
const MOST_OUTSIDE = 0.4;
const OVERLAPS = 1.03;
/** Less than this can't hold all stations, however much of the area is sea. */
const LEAST_REACH = 0.1;

/** Zones that would have two answers. */
const countInTwo = (zones: readonly LngLat[], regions: readonly Place[]) =>
  zones.filter((z) => regions.filter((r) => zonesOutside([z], [r]).length === 0).length > 1).length;

const countryOf = (listed: readonly ListedRegion[]) =>
  listed
    .find((r) => r.iso)
    ?.iso?.split("-")[0]
    .toUpperCase();

/**
 * The sets of regions that divide the play area, coarse to fine. A set counts when
 * it has two regions or more that cover the area, or at least most of the zones.
 */
export async function findRegionSets(ctx: FetchContext): Promise<RegionSet[]> {
  const listed = await listRegions(ctx.playArea, ctx.signal);
  const country = countryOf(listed);
  // "CA-QC" and "CA", as Québec has words of its own.
  const codes = [...listed.flatMap((region) => region.iso ?? []), country ?? ""];
  const total = sideOf(ctx.playArea) ** 2;
  const zones = await zonesOf(ctx);
  const byLevel = Map.groupBy(listed, (r) => r.level);

  const check = async (id: RegionSetId, types: string[] = []): Promise<RegionSet[]> => {
    const { items, covered } = await loadFitted(id, ctx);
    if (items.length < 2 || covered > OVERLAPS) return [];
    // By the first region they are in; -1 for none.
    const regionOf = zones.map((zone) =>
      items.findIndex((i) => zonesOutside([zone], [i]).length === 0),
    );
    const zonesIn = Map.groupBy(regionOf, (index) => index);
    const missed = zonesIn.get(-1)?.length ?? 0;
    const outside = missed > zones.length * FEW ? missed : 0;
    if (zones.length > 0 ? outside > zones.length * MOST_OUTSIDE : covered < COVERS) return [];
    if (zones.length > 0 && countInTwo(zones, items) > zones.length * FEW) return [];
    const names = items.map((i) => i.name);
    const name = regionWord(id.replace(TOWNS, ""), codes, { names, types });
    zonesIn.delete(-1);
    const largest =
      Math.max(0, ...[...zonesIn.values()].map((z) => z.length)) / (zones.length || 1);
    return [{ id, name, count: items.length, outside, largest }];
  };

  const levels = [...byLevel]
    .filter(([level, regions]) => {
      const reach = regions.reduce((sum, r) => sum + Math.min(r.area, total), 0);
      return level > 2 && level < 12 && regions.length >= 2 && reach >= total * LEAST_REACH;
    })
    .sort(([a], [b]) => a - b)
    .map(([level, regions]): Promise<RegionSet[]> | RegionSet[] => {
      const types = regions.flatMap((r) => r.type ?? []);
      if (regions.length <= MOST_CHECKED) return check(String(level), types);
      if (regions.length > MOST_REGIONS) return [];
      const name = regionWord(String(level), codes, { types });
      return [{ id: String(level), name, count: regions.length, outside: 0, largest: 0 }];
    });
  const own = (COUNTRIES[country ?? ""]?.sets ?? [])
    .filter((set) => sideOf(ctx.playArea) < set.widest)
    .map((set) => check(set.id));
  const sets = (await Promise.all([...levels, ...own])).flat();

  // Berlin or Munich among the municipalities around them.
  const towns = townSet(country);
  if (byLevel.has(townLevel(country)) && !sets.some((s) => s.id === String(townLevel(country)))) {
    sets.push(...(await check(towns)));
  }

  // New York's counties are its boroughs: the finer level has the names people use.
  const distinct = sets.filter((set, i) => {
    const finer = sets.at(i + 1);
    return !finer || finer.count > set.count * 1.2 || finer.outside > set.outside;
  });
  if (distinct.some(isUseful)) return distinct;
  // Some cities, such as Amsterdam and Boston, have their districts mapped as places instead.
  const places = await Promise.all([check("suburb"), check("quarter"), check("neighbourhood")]);
  return [...distinct, ...places.flat()];
}

/** Nearly everyone giving the same answer isn't worth a question. */
const isUseful = ({ count, largest }: RegionSet) => count >= 3 && largest <= 0.75;

/**
 * The sets worth having in a first draft: `most` at most, those with about a dozen regions
 * first. Never one that leaves zones without an answer.
 */
export function draftSets(sets: readonly RegionSet[], most: number): RegionSet[] {
  const complete = sets.filter((s) => s.count <= 250 && s.outside === 0);
  const useful = complete.filter(isUseful);
  const offBy = (set: RegionSet) => Math.abs(Math.log(set.count / 12));
  const chosen = new Set(
    (useful.length > 0 ? useful : complete).toSorted((a, b) => offBy(a) - offBy(b)).slice(0, most),
  );
  return sets.filter((s) => chosen.has(s));
}

// ── Towns, to build a play area from ───────────────────────────────────────

/** The towns, districts or larger regions in and around the play area. */
export async function loadRegionsAround(
  ctx: FetchContext,
  which: "towns" | "districts" | "regions",
): Promise<Region[]> {
  const { playArea, signal } = ctx;
  const country = countryOf(await listRegions(playArea, signal));
  const around = { wkt: areaWkt(playArea, 0.1), box: areaBox(playArea, sideOf(playArea) / 10_000) };
  const ask = (set: RegionSetId) => askSet(set, around, signal);
  if (which === "towns") return ask(townSet(country));
  if (which === "regions") return ask(String(countyLevel(country)));
  const sets = (await findRegionSets(ctx)).filter((s) => s.id !== String(townLevel(country)));
  const [districts] = draftSets(sets, 1);
  return districts ? ask(districts.id) : [];
}
