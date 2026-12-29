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
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** A set of regions that divides the play area. */
export interface RegionSet {
  id: RegionSetId;
  name: string;
  /** How many there are in the play area. */
  count: number;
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

const GAP_WORTH_FILLING = 0.0005;
/** With more to choose from, the gap is rather sea than an odd borough. */
const MOST_FILLERS = 60;

/**
 * Fills holes with regions of other levels: the City of London is a county
 * of its own between boroughs.
 */
async function fillGaps(
  fitted: FittedRegions,
  level: number,
  ctx: FetchContext,
): Promise<FittedRegions> {
  const total = sideOf(ctx.playArea) ** 2;
  const gapArea = (1 - fitted.covered) * total;
  if (fitted.items.length === 0 || gapArea < total * GAP_WORTH_FILLING) return fitted;
  const [first] = buildPlayAreaMask(ctx.playArea).features;
  const listed = await listRegions(ctx.playArea, ctx.signal);
  const refs = listed
    .filter(
      (r) =>
        r.level !== level &&
        Math.abs(r.level - level) <= 2 &&
        r.area < gapArea * 1.1 &&
        r.area > total * GAP_WORTH_FILLING,
    )
    .map((r) => r.ref);
  if (refs.length === 0 || refs.length > MOST_FILLERS) return fitted;
  const gaps = polygonDifference([first.geometry, ...fitted.items.map((i) => i.geometry as Shape)]);
  if (!gaps) return fitted;
  const candidates = await askRegions({ refs }, areaQuery(ctx.playArea, FOR_REGIONS), ctx.signal);
  const gapMask: PlayAreaFeatureCollection = {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: null, geometry: gaps.geometry as Shape }],
  };
  const fits = candidates.filter(({ shape }) => {
    const inGap = cropRegionToPlayAreaMask(shape, gapMask);
    return inGap && areaOf(inGap) > areaOf(shape) * 0.9;
  });
  const extra = await fitRegions(fits, ctx);
  return { items: [...fitted.items, ...extra.items], covered: fitted.covered + extra.covered };
}

/** Looking at which sets there are and then adding one shouldn't cut them to size twice. */
const fittedSets = new WeakMap<PlayAreaFeatureCollection, Map<string, Promise<FittedRegions>>>();

function loadFitted(id: RegionSetId, ctx: FetchContext): Promise<FittedRegions> {
  let known = fittedSets.get(ctx.playArea);
  if (!known) fittedSets.set(ctx.playArea, (known = new Map()));
  const key = `${id} ${ctx.englishNames}`;
  let fitted = known.get(key);
  if (!fitted) {
    known.set(key, (fitted = fitSet(id, ctx)));
    fitted.catch(() => known.delete(key));
  }
  return fitted;
}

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
  const fitted = await fitRegions(regions, ctx);
  return /^\d+$/.test(id) ? fillGaps(fitted, Number(id), ctx) : fitted;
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
const OVERLAPS = 1.03;
/** Less than this can't hold all stations, however much of the area is sea. */
const LEAST_REACH = 0.1;

const countryOf = (listed: readonly ListedRegion[]) =>
  listed
    .find((r) => r.iso)
    ?.iso?.split("-")[0]
    .toUpperCase();

/**
 * The sets of regions that divide the play area, coarse to fine. A set counts when
 * it has two regions or more that cover the area, or at least all the stations.
 */
export async function findRegionSets(ctx: FetchContext): Promise<RegionSet[]> {
  const listed = await listRegions(ctx.playArea, ctx.signal);
  const country = countryOf(listed);
  const total = sideOf(ctx.playArea) ** 2;
  const byLevel = Map.groupBy(listed, (r) => r.level);

  const check = async (id: RegionSetId, types: string[] = []): Promise<RegionSet[]> => {
    const { items, covered } = await loadFitted(id, ctx);
    if (items.length < 2 || covered > OVERLAPS) return [];
    if (covered < COVERS && !(await coversStations(items, ctx))) return [];
    return [{ id, name: regionWord(id.replace(TOWNS, ""), country, types), count: items.length }];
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
      const name = regionWord(String(level), country, types);
      return [{ id: String(level), name, count: regions.length }];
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
  const distinct = sets.filter((set, i) => !sets[i + 1] || sets[i + 1].count > set.count * 1.2);
  if (distinct.some((set) => set.count >= MIN_USEFUL)) return distinct;
  // Some cities, such as Amsterdam, have their districts mapped as places instead.
  const places = await Promise.all([check("suburb"), check("quarter"), check("neighbourhood")]);
  return [...distinct, ...places.flat()];
}

const MIN_USEFUL = 3;

async function coversStations(items: readonly Place[], ctx: FetchContext): Promise<boolean> {
  const stations = (await ctx.stations()).filter((s) => s.enabled);
  const shapes = items.map((i) => i.geometry as Shape);
  const outside = stations.filter(
    ({ lng, lat }) => !shapes.some((s) => pointInArea([lng, lat], s)),
  );
  return stations.length > 0 && outside.length <= stations.length * 0.03;
}

/** The sets worth having in a first draft: `most` at most, those with about a dozen regions first. */
export function draftSets(sets: readonly RegionSet[], most: number): RegionSet[] {
  const useful = sets.filter((s) => s.count >= MIN_USEFUL && s.count <= 250);
  const offBy = (set: RegionSet) => Math.abs(Math.log(set.count / 12));
  const chosen = new Set(
    (useful.length > 0 ? useful : sets.filter((s) => s.count <= 250))
      .toSorted((a, b) => offBy(a) - offBy(b))
      .slice(0, most),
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
