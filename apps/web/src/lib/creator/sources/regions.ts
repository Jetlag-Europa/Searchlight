import type {
  Bounds,
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import {
  buildPlayAreaMask,
  cropRegionToPlayAreaMask,
  pointInPlayAreaMask,
  shapeFromWays,
  simplifyPolygonLayerTopology,
} from "@/lib/creator/osmGeometry";
import { askOverpass, overpassBox } from "@/lib/creator/overpass";
import { askQlever, osmRef, parseWktGeometry, touching } from "@/lib/creator/qlever";
import {
  areaBox,
  areaWkt,
  defaultTolerance,
  FOR_REGIONS,
  isWide,
  sideOf,
} from "@/lib/creator/sources/areaShape";
import { firstAnswer } from "@/lib/creator/sources/net";
import { loadUkWards } from "@/lib/creator/sources/onsWards";
import {
  countyLevel,
  regionWord,
  townLevel,
  withoutSharedStart,
} from "@/lib/creator/sources/regionNames";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Place } from "@/lib/creator/state/doc";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

type Shape = PolygonGeometry | MultiPolygonGeometry;

/** A region with its whole outline, also where it leaves the play area. */
export interface Region {
  ref: string;
  name: string;
  nameEn?: string;
  /** Used instead when another one on the map has the same name. */
  longName?: string;
  /** Its admin level. */
  level?: number;
  shape: Shape;
}

/** What is known about a region without downloading its outline. */
interface ListedRegion {
  ref: string;
  level: number;
  /** Square meters. */
  area: number;
  /** "CH-ZH" */
  iso?: string;
  /** What it calls itself: "Kreis", "metropolitan_district". */
  type?: string;
}

/**
 * Which regions: an admin level ("9"), a kind of place ("suburb"), UK wards ("ward") or
 * towns also where a large one is more than a municipality ("towns:8", with their usual
 * level). It follows "regions:" in a source key.
 */
type RegionSetId = string;

/** A set of regions that divides the play area. */
export interface RegionSet {
  id: RegionSetId;
  name: string;
  /** How many there are in the play area. */
  count: number;
}

const areaOf = (shape: Shape) => turf.area({ type: "Feature", properties: {}, geometry: shape });

// ── Asking ─────────────────────────────────────────────────────────────────

async function listRegions(
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
  endpoint?: string,
): Promise<ListedRegion[]> {
  const fromQlever = async (s: AbortSignal): Promise<ListedRegion[]> => {
    const rows = await askQlever(
      `SELECT DISTINCT ?s ?level ?area ?iso ?border_type ?designation ?prefix WHERE {
?s a osm:relation ; osmkey:boundary "administrative" ; osmkey:admin_level ?level ; osmkey:name ?name ; rdf:area ?area . ${touching(areaWkt(playArea, FOR_REGIONS))}
OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:ISO3166-2> ?iso } OPTIONAL { ?s osmkey:border_type ?border_type }
OPTIONAL { ?s osmkey:designation ?designation } OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:name:prefix> ?prefix } }`,
      s,
    );
    return rows.map((r) => ({
      ref: osmRef(r.s),
      level: Number(r.level),
      area: Number(r.area),
      iso: r.iso,
      type: r.prefix ?? r.border_type ?? r.designation,
    }));
  };
  const fromOverpass = async (s: AbortSignal): Promise<ListedRegion[]> => {
    const [west, south, east, north] = areaBox(playArea);
    const box = overpassBox([west, south, east, north]);
    const admin = "[boundary=administrative][admin_level][name]";
    const elements = await askOverpass(
      `is_in(${(south + north) / 2},${(west + east) / 2})->.around;(rel${admin}(${box});rel(pivot.around)${admin};);out tags bb;`,
      s,
      endpoint,
    );
    return elements.map(({ id, tags = {}, bounds: b }) => ({
      ref: `relation/${id}`,
      level: Number(tags.admin_level),
      area: b ? turf.area(turf.bboxPolygon([b.minlon, b.minlat, b.maxlon, b.maxlat])) * 0.6 : 0,
      iso: tags["ISO3166-2"],
      type: tags["name:prefix"] ?? tags.border_type ?? tags.designation,
    }));
  };
  return isWide(playArea)
    ? firstAnswer(fromQlever, fromOverpass, signal)
    : firstAnswer(fromOverpass, fromQlever, signal);
}

const TOWNS = "towns:";
/** All towns in a country with towns at this admin level. */
export const townSet = (country: string | undefined): RegionSetId => TOWNS + townLevel(country);

/** A set, or some regions by themselves. */
type Which = RegionSetId | { refs: string[] };

/** How to select regions with each service. */
function selectorsOf(which: Which): { sparql: string; ql: string[] } {
  if (typeof which !== "string") {
    const ids = which.refs.map((ref) => ref.split("/")[1]);
    return {
      sparql: `VALUES ?s { ${ids.map((id) => `osmrel:${id}`).join(" ")} }`,
      ql: [`(id:${ids.join()})`],
    };
  }
  if (!which.startsWith(TOWNS)) {
    return /^\d+$/.test(which)
      ? {
          sparql: `?s osmkey:boundary "administrative" ; osmkey:admin_level ${which} .`,
          ql: [`[boundary=administrative][admin_level=${which}]`],
        }
      : { sparql: `?s osmkey:place "${which}" .`, ql: [`[place=${which}]`] };
  }
  const level = Number(which.slice(TOWNS.length));
  return {
    sparql: `?s osmkey:boundary "administrative" ; osmkey:admin_level ?level ; rdf:area ?area . FILTER(?level >= 4 && ?level <= ${level} && ?area < ${LARGEST_TOWN_M2})`,
    ql: [`[boundary=administrative][admin_level~"^[5-${level}]$"]`],
  };
}

const LARGEST_TOWN_M2 = 2e9;

/**
 * Towns among regions of their level and above: a county made of towns is none, but Munich
 * is a district and Berlin a state of its own.
 */
function onlyTowns(regions: Region[]): Region[] {
  const towns: { region: Region; inside: Position }[] = [];
  for (const region of regions.toSorted((a, b) => (b.level ?? 0) - (a.level ?? 0))) {
    if (towns.some((town) => pointInArea(town.inside, region.shape))) continue;
    const inside = turf.pointOnFeature(region.shape).geometry.coordinates as Position;
    towns.push({ region, inside });
  }
  return towns.map((town) => town.region);
}

/** The same area for each service. */
interface AreaQuery {
  wkt: string;
  box: Bounds;
}

/** The regions touching an area, with their outlines. */
export async function askRegions(
  which: Which,
  query: AreaQuery,
  signal: AbortSignal,
  endpoint?: string,
): Promise<Region[]> {
  const regions = await askWhich(which, query, signal, endpoint);
  return typeof which === "string" && which.startsWith(TOWNS) ? onlyTowns(regions) : regions;
}

function askWhich(
  which: Which,
  { wkt, box }: AreaQuery,
  signal: AbortSignal,
  endpoint?: string,
): Promise<Region[]> {
  const { sparql, ql } = selectorsOf(which);
  return firstAnswer(
    async (s) => {
      const rows = await askQlever(
        `SELECT DISTINCT ?s ?name ?name_en ?level ?wkt WHERE { ${sparql} ?s a osm:relation ; osmkey:name ?name . ${touching(wkt)}
OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:name:en> ?name_en } }`,
        s,
      );
      const regions = new Map<string, Region>();
      for (const { s: uri, name, name_en: nameEn, level, wkt: text } of rows) {
        const shape = parseWktGeometry(text ?? "");
        if (!name || (shape?.type !== "Polygon" && shape?.type !== "MultiPolygon")) continue;
        const ref = osmRef(uri);
        regions.set(ref, { ref, name, nameEn, level: Number(level), shape });
      }
      return [...regions.values()];
    },
    async (s) => {
      const [west, south, east, north] = box;
      const within = overpassBox(box);
      // Those with a border in the box, and those the box lies entirely within.
      const elements = await askOverpass(
        `is_in(${(south + north) / 2},${(west + east) / 2})->.around;(${ql.map((q) => `rel${q}[name](${within});rel(pivot.around)${q}[name];`).join("")});out geom;`,
        s,
        endpoint,
      );
      return elements.flatMap((el): Region[] => {
        const shape = shapeFromWays(el.members ?? []);
        const name = el.tags?.name;
        if (!shape || !name) return [];
        return [
          {
            ref: `relation/${el.id}`,
            name,
            nameEn: el.tags?.["name:en"],
            level: Number(el.tags?.admin_level),
            shape,
          },
        ];
      });
    },
    signal,
  );
}

// ── Fitting them to the play area ──────────────────────────────────────────

interface FittedRegions {
  items: Place[];
  /** Share of the play area they cover; over 1 when they overlap. */
  covered: number;
}

/** Cuts the regions off at the border of the play area, without the slivers of neighbours. */
function fitRegions(
  regions: readonly Region[],
  playArea: PlayAreaFeatureCollection,
  englishNames: boolean,
): FittedRegions {
  const mask = buildPlayAreaMask(playArea);
  const total = sideOf(playArea) ** 2;
  let sum = 0;
  const inside = regions.flatMap((region) => {
    const geometry = cropRegionToPlayAreaMask(region.shape, mask);
    if (!geometry) return [];
    const area = areaOf(geometry);
    const isSliver = area < areaOf(region.shape) * 0.02 && area < total * 0.005;
    if (isSliver && geometry !== region.shape) return [];
    sum += area;
    return [{ ...region, name: (englishNames && region.nameEn) || region.name, geometry }];
  });
  const uses = Map.groupBy(inside, (r) => r.name);
  const names = withoutSharedStart(
    inside.map(({ name, longName }) => (longName && uses.get(name)!.length > 1 ? longName : name)),
  );
  const items = inside.map(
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
  const listed = await listRegions(ctx.playArea, ctx.signal, ctx.customEndpoint);
  const refs = listed
    .filter(
      (r) =>
        r.level !== level &&
        Math.abs(r.level - level) <= 2 &&
        r.area < gapArea * 1.1 &&
        r.area > total * GAP_WORTH_FILLING,
    )
    .map((r) => r.ref);
  if (refs.length === 0 || refs.length > 20) return fitted;
  const gaps = polygonDifference([first.geometry, ...fitted.items.map((i) => i.geometry as Shape)]);
  if (!gaps) return fitted;
  const candidates = await askRegions({ refs }, areaQuery(ctx.playArea), ctx.signal);
  const gapMask: PlayAreaFeatureCollection = {
    type: "FeatureCollection",
    features: [{ type: "Feature", properties: null, geometry: gaps.geometry as Shape }],
  };
  const fits = candidates.filter(({ shape }) => {
    const inGap = cropRegionToPlayAreaMask(shape, gapMask);
    return inGap && areaOf(inGap) > areaOf(shape) * 0.9;
  });
  const extra = fitRegions(fits, ctx.playArea, ctx.englishNames);
  return { items: [...fitted.items, ...extra.items], covered: fitted.covered + extra.covered };
}

const areaQuery = (playArea: PlayAreaFeatureCollection): AreaQuery => ({
  wkt: areaWkt(playArea, FOR_REGIONS),
  box: areaBox(playArea),
});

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

async function fitSet(id: RegionSetId, ctx: FetchContext): Promise<FittedRegions> {
  const { playArea, signal } = ctx;
  const regions =
    id === "ward"
      ? await loadUkWards(areaBox(playArea), signal)
      : await askRegions(id, areaQuery(playArea), signal, ctx.customEndpoint);
  const fitted = fitRegions(regions, playArea, ctx.englishNames);
  return /^\d+$/.test(id) ? fillGaps(fitted, Number(id), ctx) : fitted;
}

/** A set of regions, cut to the play area. */
export async function loadRegions(
  id: RegionSetId,
  ctx: FetchContext,
  toleranceMeters = defaultTolerance(ctx.playArea),
): Promise<Place[]> {
  const { items } = await loadFitted(id, ctx);
  return simplifyPolygonLayerTopology(items, toleranceMeters).items.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

// ── Which sets there are ───────────────────────────────────────────────────

const MOST_REGIONS = 3000;
/** Up to here the outlines are downloaded to look at them; above, sizes must do. */
const MOST_CHECKED = 400;
const COVERS = 0.9;
const OVERLAPS = 1.03;
/** Wards are only worth asking for in a city or county. */
const WARD_AREA_SIDE = 60_000;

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
  const listed = await listRegions(ctx.playArea, ctx.signal, ctx.customEndpoint);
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
      return level > 2 && level < 12 && regions.length >= 2 && reach >= total * 0.5;
    })
    .sort(([a], [b]) => a - b)
    .map(([level, regions]): Promise<RegionSet[]> | RegionSet[] => {
      const types = regions.flatMap((r) => r.type ?? []);
      if (regions.length <= MOST_CHECKED) return check(String(level), types);
      if (regions.length > MOST_REGIONS) return [];
      const name = regionWord(String(level), country, types);
      return [{ id: String(level), name, count: regions.length }];
    });
  const wards = country === "GB" && Math.sqrt(total) < WARD_AREA_SIDE ? check("ward") : [];
  const sets = (await Promise.all([...levels, wards])).flat();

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
  const mask: PlayAreaFeatureCollection = {
    type: "FeatureCollection",
    features: items.map((i) => ({
      type: "Feature",
      properties: null,
      geometry: i.geometry as Shape,
    })),
  };
  const outside = stations.filter(({ lng, lat }) => !pointInPlayAreaMask(lng, lat, mask)).length;
  return stations.length > 0 && outside <= stations.length * 0.03;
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
  const country = countryOf(await listRegions(playArea, signal, ctx.customEndpoint));
  const around = { wkt: areaWkt(playArea, 0.1), box: areaBox(playArea, sideOf(playArea) / 10_000) };
  const ask = (set: Which) => askRegions(set, around, signal, ctx.customEndpoint);
  if (which === "towns") return ask(townSet(country));
  if (which === "regions") return ask(String(countyLevel(country)));
  const sets = (await findRegionSets(ctx)).filter((s) => s.id !== String(townLevel(country)));
  const [districts] = draftSets(sets, 1);
  if (!districts) return [];
  return districts.id === "ward" ? loadUkWards(around.box, signal) : ask(districts.id);
}
