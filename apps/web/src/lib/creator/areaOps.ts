import type { PlayAreaFeatureCollection, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import { normalizeMatchName } from "@/lib/creator/names";
import { defaultTolerance } from "@/lib/creator/sources/areaShape";
import { polygonDifference, polygonIntersect, polygonUnion } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** The play area as one shape, for changing it. */
export type Area = Polygon | MultiPolygon;

/** What a new shape does to the area there is. */
export type AreaMode = "add" | "cut" | "only";

const polygonsOf = (area: Area): Position[][][] =>
  (area.type === "Polygon" ? [area.coordinates] : area.coordinates) as Position[][][];

const fromPolygons = (polygons: Position[][][]): Area | null =>
  polygons.length === 0
    ? null
    : polygons.length === 1
      ? { type: "Polygon", coordinates: polygons[0] }
      : { type: "MultiPolygon", coordinates: polygons };

const origins = new WeakMap<Area, PlayAreaFeatureCollection>();

export function areaOf(playArea: PlayAreaFeatureCollection): Area {
  const area = fromPolygons(playArea.features.flatMap((f) => polygonsOf(f.geometry as Area))) ?? {
    type: "MultiPolygon",
    coordinates: [],
  };
  origins.set(area, playArea);
  return area;
}

export const playAreaFrom = (area: Area, name: string): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { name },
      geometry: turf.truncate(area, { precision: 6, mutate: false }) as never,
    },
  ],
});

/** The play area an area was taken from, for which much is worked out already, or a new one. */
export const originOf = (area: Area): PlayAreaFeatureCollection =>
  origins.get(area) ?? playAreaFrom(area, "");

export const areaKm2 = (area: Area) => turf.area(area) / 1e6;

/** Narrower than this on average, it is where two outlines don't quite meet. */
const SLIVER_METERS = 60;

const isSliver = (ring: Position[]) => {
  const perimeter = turf.length(turf.lineString(ring), { units: "meters" });
  return (2 * turf.area(turf.polygon([ring]))) / perimeter < SLIVER_METERS;
};

/** Without the slivers that joining outlines from different sources leaves. */
const withoutSlivers = (area: Area | undefined): Area | null =>
  area
    ? fromPolygons(
        polygonsOf(area)
          .filter(([outer]) => !isSliver(outer))
          .map(([outer, ...holes]) => [outer, ...holes.filter((hole) => !isSliver(hole))]),
      )
    : null;

/** The area with `shape` added, cut out, or as all there is; null when nothing is left. */
export function combineAreas(area: Area | null, shape: Area, mode: AreaMode): Area | null {
  if (mode === "only" || (!area && mode === "add"))
    return withoutSlivers(polygonUnion([shape])?.geometry);
  if (!area) return null;
  const combined = mode === "add" ? polygonUnion([area, shape]) : polygonDifference([area, shape]);
  return withoutSlivers(combined?.geometry);
}

/** Whether a real part of `area` lies outside `known`. */
export function reachesBeyond(area: Area, known: Area): boolean {
  const shared = polygonIntersect([area, known]);
  return !shared || areaKm2(shared.geometry) < 0.99 * areaKm2(area);
}

/** With as much detail as an area of its size needs. */
export function simplifyArea(area: Area): Area {
  const tolerance = defaultTolerance(playAreaFrom(area, ""));
  const polygons = polygonsOf(area).map((rings) =>
    rings.map((ring) => simplifyPathMeters(ring, tolerance)).filter((ring) => ring.length > 3),
  );
  return fromPolygons(polygons) ?? area;
}

/** The shape with these corners, also when its lines cross; null when it has no inside. */
export function areaFromCorners(corners: readonly Position[]): Area | null {
  if (corners.length < 3) return null;
  const ring = [...corners, corners[0]];
  return polygonUnion([{ type: "Polygon", coordinates: [ring] }])?.geometry ?? null;
}

export const circleArea = (center: Position, km: number): Area =>
  turf.circle(center, km, { steps: 96, units: "kilometers" }).geometry;

/** The corners of an area simple enough to drag them one by one. */
export function draggableCorners(area: Area | null): Position[] | null {
  const polygons = area ? polygonsOf(area) : [];
  if (polygons.length !== 1 || polygons[0].length !== 1) return null;
  const corners = polygons[0][0].slice(0, -1);
  return corners.length <= 60 ? corners : null;
}

// ── Towns ──────────────────────────────────────────────────────────────────

const SAMPLES_PER_SIDE = 7;
const samples = new WeakMap<Area, Position[]>();

/** Some points spread over the inside of a town. */
function samplesIn(town: Area): Position[] {
  const known = samples.get(town);
  if (known) return known;
  const [west, south, east, north] = turf.bbox(town);
  const points: Position[] = [];
  for (let i = 0; i < SAMPLES_PER_SIDE; i++) {
    for (let j = 0; j < SAMPLES_PER_SIDE; j++) {
      const point: Position = [
        west + ((i + 0.5) / SAMPLES_PER_SIDE) * (east - west),
        south + ((j + 0.5) / SAMPLES_PER_SIDE) * (north - south),
      ];
      if (pointInArea(point, town)) points.push(point);
    }
  }
  if (!points.length) points.push(turf.pointOnFeature(town).geometry.coordinates as Position);
  samples.set(town, points);
  return points;
}

/** A point well inside a town, not on its border, where its neighbours are, too. */
export function pointInside(town: Area): Position {
  const points = samplesIn(town);
  return points[Math.floor(points.length / 2)];
}

/** Whether most of the town is in the area. */
export function isTownIn(area: Area | null, town: Area): boolean {
  if (!area) return false;
  const points = samplesIn(town);
  return points.filter((p) => pointInArea(p, area)).length > points.length / 2;
}

const TOUCH_KM = 0.15;

/** The towns that share a border with the area but aren't in it. */
export function neighborsOf<T extends { outline: Area }>(area: Area, towns: readonly T[]): T[] {
  const tolerance = TOUCH_KM / 111 / 3;
  const simple = turf.simplify(turf.feature(area), { tolerance, highQuality: false });
  const reach = turf.buffer(simple, TOUCH_KM, { units: "kilometers", steps: 2 });
  if (!reach) return [];
  return towns.filter(
    ({ outline }) => !isTownIn(area, outline) && polygonIntersect([reach, outline]) !== null,
  );
}

interface NamedTown {
  name: string;
  areaKm2: number;
}

const MORE = / \+ (\d+) \p{L}+$/u;

/**
 * The area's name once other towns are in it than `before`: "Boston + 3 towns".
 * `noun` is what they are, such as "town".
 */
export function renameArea(
  name: string,
  before: readonly NamedTown[],
  now: readonly NamedTown[],
  noun: string,
): string {
  const base = name.replace(MORE, "");
  const wanted = normalizeMatchName(base);
  const withMore = (main: string, count: number) =>
    count > 0 ? `${main} + ${count} ${noun}${count === 1 ? "" : "s"}` : main;

  // The one it is named after, in whatever language. None for a canton or a drawn shape.
  const main =
    before.find((t) => normalizeMatchName(t.name) === wanted) ??
    (before.length === 1 ? before[0] : undefined);
  if (main && now.includes(main)) return withMore(base, now.length - 1);
  if (!now.length) return base;
  // A canton is still that canton with most of its towns, whichever came or went.
  const kept = before.filter((town) => now.includes(town)).length;
  const isSame = kept === before.length || (now.length > 1 && kept > before.length / 2);
  if (!main && isSame) {
    const count = Number(MORE.exec(name)?.[1] ?? 0) + now.length - before.length;
    return withMore(base, count);
  }
  const largest = now.reduce((a, b) => (b.areaKm2 > a.areaKm2 ? b : a));
  // "Greater Manchester" is about Manchester, even if Warrington is larger.
  const lead =
    now.find((t) => ` ${wanted} `.includes(` ${normalizeMatchName(t.name)} `)) ?? largest;
  return withMore(lead.name, now.length - 1);
}
