import type {
  Bounds,
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { type Land, landInBox } from "@/lib/creator/geometry/land";
import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import { cleanPolygon, expandBoundsKm, playAreaBounds } from "@/lib/creator/playArea";
import {
  areaBox,
  areaQuery,
  boxQuery,
  defaultTolerance,
  toleranceFor,
} from "@/lib/creator/sources/areaShape";
import { askWays } from "@/lib/creator/sources/lines";
import { askRegions } from "@/lib/creator/sources/osmRegions";
import { mapInSlices } from "@/lib/creator/sources/slices";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Place } from "@/lib/creator/state/doc";
import { polygonDifference, polygonIntersect } from "@/maps/geo-utils/polygonOps";
import { pointInArea, ringBbox } from "@/maps/geo-utils/ringRuns";

type Shape = PolygonGeometry | MultiPolygonGeometry;
type AskContext = Pick<FetchContext, "signal">;

export const COASTLINE = '["natural"="coastline"]';

/** The coasts of larger boxes are too much to download, such as Norway's. */
const LARGEST_BOX_M2 = 6e11;

const land = new WeakMap<PlayAreaFeatureCollection["features"], Promise<Shape | null>>();

/** The part of an area that is land; null without a coast, or when it can't be told. */
export function landOf(area: PlayAreaFeatureCollection, ctx: AskContext): Promise<Shape | null> {
  let known = land.get(area.features);
  if (!known) {
    land.set(area.features, (known = findLand(area, ctx)));
    known.catch(() => land.delete(area.features));
  }
  return known;
}

const findLand = async (
  area: PlayAreaFeatureCollection,
  ctx: AskContext,
): Promise<Shape | null> => {
  const coast = await loadCoast(area, defaultTolerance(area), ctx);
  return coast && shapeOf(coast, area);
};

/** Rings of land and sea, each with its box. */
type Coast = Record<keyof Land, { ring: Position[]; box: Bounds }[]>;

/** The coasts in the box around an area, as land and sea there; null without any. */
async function loadCoast(
  area: PlayAreaFeatureCollection,
  tolerance: number,
  ctx: AskContext,
): Promise<Coast | null> {
  const box = areaBox(area, 0.1);
  if (turf.area(turf.bboxPolygon(box)) > LARGEST_BOX_M2) return null;
  const pieces = await askWays(COASTLINE, boxQuery(box), { ...ctx, englishNames: false });
  const paths = await mapInSlices(pieces, ctx.signal, (piece) =>
    simplifyPathMeters(piece.path, tolerance / 2),
  );
  const found = landInBox(paths, box);
  const withBox = (ring: Position[]) => ({ ring, box: ringBbox(ring) as Bounds });
  return found && { land: found.land.map(withBox), sea: found.sea.map(withBox) };
}

const touch = ([w, s, e, n]: Bounds, [west, south, east, north]: Bounds) =>
  w < east && e > west && s < north && n > south;
const contains = ([w, s, e, n]: Bounds, [west, south, east, north]: Bounds) =>
  w <= west && s <= south && e >= east && n >= north;

/** What of an area is land. Only the coast near it is looked at: that of a country is long. */
function shapeOf({ land, sea }: Coast, area: PlayAreaFeatureCollection): Shape | null {
  const near = expandBoundsKm(playAreaBounds(area), 0.1);
  const rings = (all: Coast["land"]): MultiPolygonGeometry => ({
    type: "MultiPolygon",
    coordinates: all.flatMap(({ ring, box }) => {
      if (!touch(box, near)) return [];
      if (contains(near, box)) return [[ring]];
      const clipped = turf.bboxClip(turf.polygon([ring]), near).geometry;
      return clipped.coordinates.length > 0 ? [clipped.coordinates as Position[][]] : [];
    }),
  });
  const whole: MultiPolygonGeometry = {
    type: "MultiPolygon",
    coordinates: area.features.flatMap(({ geometry: g }) =>
      g.type === "Polygon" ? [g.coordinates] : g.coordinates,
    ),
  };
  const dry = polygonIntersect([whole, rings(land)]);
  const wet = rings(sea);
  const shape = dry && wet.coordinates.length > 0 ? polygonDifference([dry, wet]) : dry;
  return shape && cleanPolygon(shape.geometry);
}

/** Less sea than this stays: a harbour is part of its city. */
const MOST_SEA = 0.15;
const MOST_SEA_M2 = 1e8;
const SMALLEST_ISLAND_M2 = 100_000;
const LONGEST_WAIT_MS = 4000;

/**
 * Outlines without the sea that countries and coastal towns include up to their
 * border. They stay as they are when the coast isn't to be had soon.
 */
export async function withoutSea<T extends { shape: Shape }>(
  places: readonly T[],
  signal: AbortSignal,
): Promise<T[]> {
  try {
    const patience = AbortSignal.any([signal, AbortSignal.timeout(LONGEST_WAIT_MS)]);
    const shapes = places.map((p) => p.shape);
    // From the sum of their areas, as joining hundreds of towns takes longer than all the rest.
    const side = Math.sqrt(shapes.reduce((sum, shape) => sum + turf.area(shape), 0));
    const coast = await loadCoast(areaAround(shapes), toleranceFor(side), { signal: patience });
    if (!coast) return [...places];
    return await mapInSlices(places, signal, (place) => {
      const { shape } = place;
      const area = areaAround([shape]);
      const dry = shapeOf(coast, area);
      const sea = dry ? turf.area(shape) - turf.area(dry) : 0;
      if (!dry || sea < Math.min(MOST_SEA_M2, turf.area(shape) * MOST_SEA)) return place;
      const meters = Math.max(50, defaultTolerance(area));
      return { ...place, shape: withShore(dry, shape, meters) };
    });
  } catch {
    signal.throwIfAborted();
    return [...places];
  }
}

const areaAround = (shapes: readonly Shape[]): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: shapes.map((geometry) => ({ type: "Feature", properties: null, geometry })),
});

/** The land with a strip of water around it, so that piers and ferry stops are on the map too. */
function withShore(dry: Shape, whole: Shape, meters: number): Shape {
  const smallest = Math.min(SMALLEST_ISLAND_M2, turf.area(dry) / 1000);
  const islands = widened(dry, meters, smallest);
  const inside = islands && polygonIntersect([islands, whole]);
  return (inside && cleanPolygon(inside.geometry)) ?? whole;
}

/** With a border drawn more coarsely, but outside the real one. */
function widened(shape: Shape, meters: number, smallest: number): Shape | null {
  const polygons = shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
  const coarse = polygons.flatMap(([ring]) =>
    turf.area({ type: "Polygon", coordinates: [ring] }) >= smallest
      ? [[simplifyPathMeters(ring, meters)]]
      : [],
  );
  const wider = turf.buffer(turf.multiPolygon(coarse), 3 * meters, { units: "meters", steps: 2 });
  return wider ? (wider.geometry as Shape) : null;
}

/**
 * The landmasses with stations, for "Are we on the same landmass?". None when all
 * stations are on one. Named after their island; the largest other one is the mainland.
 */
export async function loadLandmasses(ctx: FetchContext): Promise<Place[]> {
  const dry = await landOf(ctx.playArea, ctx);
  if (dry?.type !== "MultiPolygon") return [];
  const stations = (await ctx.stations())
    .filter((s) => s.enabled)
    .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0));
  const parts = dry.coordinates.flatMap((rings) => {
    const shape: Shape = { type: "Polygon", coordinates: rings };
    const station = stations.find((s) => pointInArea([s.lng, s.lat], shape));
    return station ? [{ shape, station, area: turf.area(shape) }] : [];
  });
  if (parts.length < 2) return [];
  const islands = await askRegions("island", areaQuery(ctx.playArea, 0), ctx.signal);
  // Parts of one island can meet outside the play area, or be cut apart by its border.
  const masses = new Map<string, Shape[]>();
  for (const { shape, station } of parts.sort((a, b) => b.area - a.area)) {
    const island = islands.find((i) => pointInArea([station.lng, station.lat], i.shape));
    const islandName = (ctx.englishNames && island?.nameEn) || island?.name;
    const name = islandName ?? (masses.has(MAINLAND) ? `Around ${station.name}` : MAINLAND);
    masses.set(name, [...(masses.get(name) ?? []), shape]);
  }
  if (masses.size < 2) return [];
  const meters = Math.max(15, defaultTolerance(ctx.playArea) / 2);
  return [...masses].flatMap(([name, shapes]): Place[] => {
    const joined = shapes.flatMap((s) => (s.type === "Polygon" ? [s.coordinates] : s.coordinates));
    const geometry = widened({ type: "MultiPolygon", coordinates: joined }, meters, 0);
    const ref = `land/${name}`;
    return geometry ? [{ uid: ref, ref, name, geometry, enabled: true }] : [];
  });
}

const MAINLAND = "Mainland";
