import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { cropRegionToPlayAreaMask } from "@/lib/creator/geometry/crop";
import { buildPlayAreaMask } from "@/lib/creator/geometry/mask";
import type { Shape } from "@/lib/creator/geometry/shapes";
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
import { SAME_REGIONS_SHARE, sameGroupsShare } from "@/lib/creator/split";
import type { Place } from "@/lib/creator/state/doc";
import { groupedBy } from "@/lib/newerBrowsers";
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
  /** One of them that people know: the one with the most zones. Empty until they are downloaded. */
  example: string;
  /** Which one each zone is in, by its place in the list; -1 for none. */
  answers: readonly number[];
}

const areaOf = (shape: Shape) => turf.area({ type: "Feature", properties: {}, geometry: shape });

// ── Fitting them to the play area ──────────────────────────────────────────

interface FittedRegions {
  items: Place[];
  /** Share of the play area they cover; over 1 when they overlap. */
  covered: number;
}

/** Borders of neighbours are drawn a little into the area: so small a part of both is none. */
const SLIVER_OF_REGION = 0.02;
const SLIVER_OF_AREA = 0.005;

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
    const isSliver =
      area < areaOf(region.shape) * SLIVER_OF_REGION && area < total * SLIVER_OF_AREA;
    if (isSliver && geometry !== region.shape) return [];
    sum += area;
    return [{ ...region, name: (englishNames && region.nameEn) || region.name, geometry }];
  });
  const fitted = inside.flat();
  const uses = groupedBy(fitted, (r) => r.name);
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
/** Kyoto's eleven wards among a dozen towns around it would make a question about towns. */
const MOST_FILLED = 2;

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
    if (filled.length > MOST_FILLED * mapped.items.length) return mapped;
    const items = await withDistinctNames(filled, coarser);
    const covered = items.reduce((sum, i) => sum + areaOf(i.geometry as Shape), 0);
    return { items, covered: covered / sideOf(ctx.playArea) ** 2 };
  });

/** Admin levels: whole countries, and the finest that is a set of its own. */
const COUNTRY = 2;
const FINEST = 10;

/** The hiding zones; none when they aren't known. */
const zonesOf = async (ctx: FetchContext) =>
  (await ctx.stations().catch(() => [])).filter((s) => s.enabled);

const askSet = (id: RegionSetId, query: AreaQuery, signal: AbortSignal): Promise<Region[]> =>
  OWN_REGIONS.get(id)?.load(query.box, signal) ?? askRegions(id, query, signal);

/** The regions of a set that are in the play area, with their whole outlines. */
function askInside(id: RegionSetId, { playArea, signal }: FetchContext): Promise<Region[]> {
  const askPart = (part: PlayAreaFeatureCollection) =>
    askSet(id, areaQuery(part, FOR_REGIONS), signal);
  // What a town is depends on the regions around it, so those can't be asked for in parts.
  return id.startsWith(TOWNS)
    ? askPart(playArea)
    : fromParts(playArea, askPart, (region) => region.ref);
}

const fitSet = async (id: RegionSetId, ctx: FetchContext): Promise<FittedRegions> =>
  fitRegions(await askInside(id, ctx), ctx);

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

/** More would take the browser minutes to cut. */
const MOST_REGIONS = 3000;
/** Up to here the outlines are downloaded to look at them; above, sizes must do. */
const MOST_CHECKED = 400;
/** What share of the area they cover when no zones are known: the rest may be sea. */
const COVERS = 0.9;
/** Borders drawn twice overlap a little. */
const OVERLAPS = 1.03;
/** Up to this share of the zones may miss, as a station right on the border can end up outside. */
const FEW = 0.01;
/** With more of the zones in no region, it isn't offered. */
const MOST_OUTSIDE = 0.4;
/** Finer ones are blocks and estates. */
const LAST_LEVEL = 11;
/** Regions covering less can't hold all stations, however much of the area is sea. */
const LEAST_REACH = 0.1;
/** Without zones to compare, sets that differ less in number are the same regions. */
const SAME_COUNT = 1.2;

const countryOf = (listed: readonly ListedRegion[]) =>
  listed
    .find((r) => r.iso)
    ?.iso?.split("-")[0]
    .toUpperCase();

/** Whether two sets would be the same question: New York's counties are its boroughs. */
const areAlike = (a: RegionSet, b: RegionSet): boolean =>
  a.answers.length > 0 && b.answers.length > 0
    ? sameGroupsShare(a.answers.map((answer, i) => [answer, b.answers[i]])) > SAME_REGIONS_SHARE
    : Math.max(a.count, b.count) <= Math.min(a.count, b.count) * SAME_COUNT;

/** Without doubles. Of two, one the map has stays, then the more complete, then the finer one. */
function withoutDoubles(sets: readonly RegionSet[], onMap: readonly RegionSetId[]): RegionSet[] {
  const rank = (set: RegionSet) => (onMap.includes(set.id) ? -1 : set.outside);
  const kept: RegionSet[] = [];
  for (const set of sets.toReversed().sort((a, b) => rank(a) - rank(b))) {
    if (onMap.includes(set.id) || !kept.some((other) => areAlike(set, other))) kept.push(set);
  }
  return sets.filter((set) => kept.includes(set));
}

/**
 * The sets of regions that divide the play area, coarse to fine. A set counts when
 * it has two regions or more that cover the area, or at least most of the zones. Those
 * that are `onMap` stay as long as they do, whatever else there is.
 */
export async function findRegionSets(
  ctx: FetchContext,
  onMap: readonly RegionSetId[] = [],
): Promise<RegionSet[]> {
  const listed = await listRegions(ctx.playArea, ctx.signal);
  const country = countryOf(listed);
  // "CA-QC" and "CA", as Québec has words of its own.
  const codes = [...listed.flatMap((region) => region.iso ?? []), country ?? ""];
  const total = sideOf(ctx.playArea) ** 2;
  const zones = await zonesOf(ctx);
  const byLevel = groupedBy(listed, (r) => r.level);

  const check = async (id: RegionSetId, types: string[] = []): Promise<RegionSet[]> => {
    const { items, covered } = await loadFitted(id, ctx);
    if (items.length < 2 || covered > OVERLAPS) return [];
    const inside = zones.map((zone) =>
      items.flatMap((item, i) => (zonesOutside([zone], [item]).length === 0 ? [i] : [])),
    );
    const missed = inside.filter((regions) => regions.length === 0).length;
    const outside = missed > zones.length * FEW ? missed : 0;
    if (zones.length > 0 ? outside > zones.length * MOST_OUTSIDE : covered < COVERS) return [];
    if (inside.filter((regions) => regions.length > 1).length > zones.length * FEW) return [];
    const names = items.map((i) => i.name);
    const answers = inside.map(([first = -1]) => first);
    const counts = items.map((_, i) => answers.filter((answer) => answer === i).length);
    const most = Math.max(...counts);
    const sizes = most > 0 ? counts : items.map((i) => areaOf(i.geometry as Shape));
    // Coarser regions that fill gaps are called something else.
    const own = new Set((await loadMapped(id, ctx)).items.map((i) => i.uid));
    const ownSizes = sizes.map((size, i) => (own.has(items[i].uid) ? size : -1));
    return [
      {
        id,
        name: regionWord(id.replace(TOWNS, ""), codes, { names, types }),
        count: items.length,
        outside,
        largest: most / (zones.length || 1),
        example: names[ownSizes.indexOf(Math.max(...ownSizes))],
        answers,
      },
    ];
  };

  const levels = [...byLevel]
    .filter(([level, regions]) => {
      const reach = regions.reduce((sum, r) => sum + Math.min(r.area, total), 0);
      return (
        level > COUNTRY &&
        level <= LAST_LEVEL &&
        regions.length >= 2 &&
        reach >= total * LEAST_REACH
      );
    })
    .sort(([a], [b]) => a - b)
    .map(([level, regions]): Promise<RegionSet[]> | RegionSet[] => {
      const id = String(level);
      const types = regions.flatMap((r) => r.type ?? []);
      if (regions.length <= MOST_CHECKED) return check(id, types);
      if (regions.length > MOST_REGIONS) return [];
      return [
        {
          ...{ id, name: regionWord(id, codes, { types }), count: regions.length },
          ...{ outside: 0, largest: 0, example: "", answers: [] },
        },
      ];
    });
  const own = (COUNTRIES[country ?? ""]?.sets ?? [])
    .filter((set) => sideOf(ctx.playArea) < set.widest)
    .map((set) => check(set.id));
  const sets = (await Promise.all([...levels, ...own])).flat();

  // Berlin or Munich among the municipalities around them.
  const towns = String(townLevel(country));
  if (byLevel.has(Number(towns)) && !sets.some((s) => s.id === towns)) {
    sets.push(...(await check(townSet(country))));
  }
  // Some cities, such as Amsterdam and Boston, have their districts mapped as places instead.
  const areDistricts = !withoutDoubles(sets, onMap).some(isUseful);
  const others = onMap.filter((id) => !sets.some((s) => s.id === id));
  const places = [...new Set([...(areDistricts ? KINDS_OF_PLACE : []), ...others])];
  sets.push(...(await Promise.all(places.map((id) => check(id)))).flat());
  // The finer of two that go by one word: Prague has ten districts and 57.
  return withoutDoubles(sets, onMap).map((set, i, all) =>
    all.slice(0, i).some((other) => other.name === set.name)
      ? { ...set, name: `Small ${set.name}` }
      : set,
  );
}

const KINDS_OF_PLACE: readonly RegionSetId[] = ["suburb", "quarter", "neighbourhood"];

/** Two or three regions, or one with nearly everyone in it, aren't worth a question. */
const isUseful = ({ count, largest }: RegionSet) => count >= 3 && largest <= 0.75;

/** Up to here a list of regions can still be read. */
const MOST_DRAFTED = 250;
/** Halves the possibilities a few times without being too fine to remember. */
const BEST_COUNT = 12;

/**
 * The sets worth having in a first draft: `most` at most, those with about a dozen regions
 * first. Never one that leaves zones without an answer.
 */
export function draftSets(sets: readonly RegionSet[], most: number): RegionSet[] {
  const complete = sets.filter((s) => s.count <= MOST_DRAFTED && s.outside === 0);
  const useful = complete.filter(isUseful);
  const offBy = (set: RegionSet) => Math.abs(Math.log(set.count / BEST_COUNT));
  const chosen = new Set(
    (useful.length > 0 ? useful : complete).toSorted((a, b) => offBy(a) - offBy(b)).slice(0, most),
  );
  return sets.filter((s) => chosen.has(s));
}

// ── Towns, to build a play area from ───────────────────────────────────────

/** How far around the play area, compared to its side. */
const AROUND = 0.1;

/** The towns, districts or larger regions `inside` the play area, and with those `around` it. */
export async function loadRegionsAround(
  ctx: FetchContext,
  which: "towns" | "districts" | "regions",
  onMap: readonly RegionSetId[],
): Promise<{ inside: Promise<Region[]>; around: Promise<Region[]> }> {
  const { playArea, signal } = ctx;
  const country = countryOf(await listRegions(playArea, signal));
  const byKind = { towns: townSet(country), regions: String(countyLevel(country)) };
  const id = which === "districts" ? await districtSet(ctx, country, onMap) : byKind[which];
  if (!id) return { inside: Promise.resolve([]), around: Promise.resolve([]) };
  const km = (sideOf(playArea) * AROUND) / 1000;
  const around = { wkt: areaWkt(playArea, AROUND), box: areaBox(playArea, km) };
  return { inside: askInside(id, ctx), around: askSet(id, around, signal) };
}

/** The set whose regions are the districts: the finest on the map, or what a new one would get. */
async function districtSet(
  ctx: FetchContext,
  country: string | undefined,
  onMap: readonly RegionSetId[],
): Promise<RegionSetId | undefined> {
  const isFiner = (id: RegionSetId) => !id.startsWith(TOWNS) && !(Number(id) <= townLevel(country));
  const known = onMap.filter(isFiner);
  if (known.length > 0) return known.at(-1);
  const sets = await findRegionSets(ctx, onMap);
  return draftSets(
    sets.filter((s) => s.id !== String(townLevel(country))),
    1,
  )[0]?.id;
}
