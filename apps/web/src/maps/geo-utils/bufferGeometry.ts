import * as turf from "@turf/turf";
import {
  booleanOpWithPolyTree,
  ClipType,
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  type Path64,
  type Paths64,
  PolyTree64,
  union,
} from "clipper2-ts";
import type {
  BBox,
  Feature,
  FeatureCollection,
  Geometry,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";

import { traceBuffer } from "./bufferOutline";
import { bufferDeviation, featuresReaching } from "./bufferReach";
import {
  azimuthalEquidistant,
  densifyDrawn,
  distanceToGeometries,
  geodesicDistance,
  MIN_RADIUS,
  type Projection,
  type Shapes,
  shapesOf,
} from "./geodesy";
import {
  polygonDifference,
  polygonIntersect,
  polygonUnion,
  signedArea,
  treeToPolygons,
} from "./polygonOps";

export type LengthUnit =
  | "millimeters"
  | "centimeters"
  | "meters"
  | "kilometers"
  | "inches"
  | "feet"
  | "yards"
  | "miles";

export type BufferRequest = {
  geometry: FeatureCollection;
} & (
  | {
      kind: "radius";
      distance: number;
      unit: LengthUnit;
      maxDeviation?: number;
      origin?: [number, number];
    }
  | {
      kind: "nearest";
      lat: number;
      lng: number;
      within?: BBox;
    }
);

export type DistanceRequest = {
  kind: "distance";
  geometry: FeatureCollection;
  lat: number;
  lng: number;
  unit: LengthUnit;
};

const DEGREE = Math.PI / 180;

const geometriesOf = (features: Feature[]): Geometry[] =>
  features.flatMap((feature) => (feature.geometry ? [feature.geometry] : []));

export function calculateDistance({ geometry, lat, lng, unit }: DistanceRequest): number {
  const meters = distanceToGeometries(geometriesOf(geometry.features), [lng, lat]);
  return turf.convertLength(meters, "meters", unit);
}

const MAX_SEGMENT = 1000;
const PLANAR_SHORTFALL = (1 - Math.cos(Math.PI / 96)) / 4;

function arcs(distance: number, deviation: number) {
  const dip = distance * PLANAR_SHORTFALL;
  return dip <= deviation
    ? { dip, radius: distance + dip / 2, error: dip / 2 }
    : { dip: 0.95 * deviation, radius: distance, error: 0.95 * deviation };
}

const CM = 100;
const toCm = (meters: number) =>
  meters > 0 ? Math.round(meters * CM) : -Math.round(-meters * CM) + 0;
const PIECE_VERTICES = 24;
const JOIN_AT_ONCE = 8;
/** Centimetres to move points by when moving them less left the outline in pieces. */
const WIDER_NUDGE = 0.05;

function unionAll(parts: Paths64[]): Path64[][] {
  let level = parts;
  while (level.length > JOIN_AT_ONCE) {
    const next: Paths64[] = [];
    for (let i = 0; i < level.length; i += JOIN_AT_ONCE) {
      next.push(union(level.slice(i, i + JOIN_AT_ONCE).flat(), FillRule.NonZero));
    }
    level = next;
  }
  const tree = new PolyTree64();
  booleanOpWithPolyTree(ClipType.Union, level.flat(), null, tree, FillRule.NonZero);
  return treeToPolygons(tree);
}

/** The outline of a buffer on the projection's plane: each outer ring with its holes. */
function planarBuffer(
  { lines, polygons }: Shapes,
  projection: Projection,
  distance: number,
  deviation: number,
): Path64[][] {
  const { dip, radius } = arcs(distance, deviation);
  const radiusCm = radius * CM;
  const dipCm = dip * CM;
  const project = (line: Position[]): Path64 =>
    densifyDrawn(line, MAX_SEGMENT).map((position) => {
      const [x, y] = projection.forward(position);
      return { x: toCm(x), y: toCm(y) };
    });
  const paths = lines.map(project);
  const areas: Paths64 = [];
  for (const rings of polygons) {
    const area = rings.map(project);
    paths.push(...area);
    const turned = area.map((path, i) =>
      (i === 0) === signedArea(path) > 0 ? path : [...path].reverse(),
    );
    areas.push(...union(turned, FillRule.NonZero));
  }

  const traced =
    traceBuffer(paths, radiusCm, dipCm) ?? traceBuffer(paths, radiusCm, dipCm, WIDER_NUDGE);
  if (traced && !areas.length) return traced;
  const parts = traced ? [traced.flat()] : paths.flatMap((path) => offset(path, radiusCm, dipCm));
  if (areas.length) parts.push(areas);
  return parts.length ? unionAll(parts) : [];
}

/** A line's buffer in overlapping pieces, for the few lines that can't be traced. */
function offset(path: Path64, radiusCm: number, dipCm: number): Paths64[] {
  const pieces: Paths64[] = [];
  for (let start = 0; start === 0 || start < path.length - 1; start += PIECE_VERTICES - 1) {
    const piece = path.slice(start, start + PIECE_VERTICES);
    pieces.push(inflatePaths([piece], radiusCm, JoinType.Round, EndType.Round, 2, dipCm));
  }
  return pieces;
}

const world = turf.bboxPolygon([-180, -90, 180, 90]);
const WORLD_DIAMETER = geodesicDistance([0, -90], [0, 90]);

function wrapRing(ring: Position[]) {
  const path: Position[] = [];
  let previous = ring[0][0];
  let west = previous;
  let east = previous;
  for (const [lng, lat] of ring) {
    const x = lng + 360 * Math.round((previous - lng) / 360);
    west = Math.min(west, x);
    east = Math.max(east, x);
    path.push([x, lat]);
    previous = x;
  }
  const start = path[0][0];
  const turns = Math.round((previous - start) / 360);
  if (turns) {
    const pole = 90 * Math.sign(turns);
    path.push([previous, pole], [start, pole], path[0]);
  }
  const copies: Position[][][] = [];
  for (let shift = Math.ceil((-180 - east) / 360); shift <= (180 - west) / 360; shift++) {
    copies.push([path.map(([x, y]) => [x + 360 * shift, y])]);
  }
  const pieces = turf.multiPolygon(copies);
  return !turns && turf.booleanClockwise(path)
    ? polygonDifference([world, pieces])
    : polygonIntersect([world, pieces]);
}

function wrapPolygon([outer, ...holes]: Position[][]): Position[][][] {
  const shell = wrapRing(outer);
  if (!shell) return [];
  const cutouts = holes
    .map((hole) => wrapRing([...hole].reverse()))
    .filter((hole) => hole !== null);
  const result = cutouts.length ? polygonDifference([shell, ...cutouts]) : shell;
  if (!result) return [];
  const { geometry } = result;
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function unproject(outline: Path64[][], projection: Projection, maxEdge: number): Position[][][] {
  let needsWrap = false;
  const maxEdgeCm = maxEdge * CM;
  const unprojectPath = (path: Path64): Position[] => {
    const ring: Position[] = [];
    for (let i = 0; i < path.length; i++) {
      const { x, y } = path[i];
      const next = path[(i + 1) % path.length];
      const pieces = Math.ceil(Math.hypot(next.x - x, next.y - y) / maxEdgeCm) || 1;
      for (let piece = 0; piece < pieces; piece++) {
        const t = piece / pieces;
        const point = projection.reverse((x + t * (next.x - x)) / CM, (y + t * (next.y - y)) / CM);
        if (
          Math.abs(point[0]) > 180 ||
          (ring.length && Math.abs(point[0] - ring[ring.length - 1][0]) > 180)
        ) {
          needsWrap = true;
        }
        ring.push(point);
      }
    }
    if (Math.abs(ring[0][0] - ring[ring.length - 1][0]) > 180) needsWrap = true;
    ring.push([...ring[0]]);
    return ring;
  };

  const polygons = outline.map((rings) => rings.map(unprojectPath));
  return needsWrap ? polygons.flatMap(wrapPolygon) : polygons;
}

function maxEdge([, south, , north]: BBox, distance: number, deviation: number): number {
  const highest = Math.min(
    89,
    Math.max(Math.abs(south), Math.abs(north)) + distance / MIN_RADIUS / DEGREE,
  );
  return Math.sqrt((2 * MIN_RADIUS * deviation) / Math.max(1, Math.tan(highest * DEGREE)));
}

function localProjection(
  [west, south, east, north]: BBox,
  distance: number,
  deviation: number,
  origin?: [number, number],
): Projection | undefined {
  if (east - west > 90) return undefined;
  const center = origin ?? [(west + east) / 2, (south + north) / 2];
  const corners = [
    [west, south],
    [west, north],
    [east, south],
    [east, north],
  ];
  const reach =
    Math.max(...corners.map((corner) => turf.distance(center, corner, { units: "meters" }))) *
      1.01 +
    distance;
  const stretch = (reach / MIN_RADIUS) ** 2 / 6;
  if (distance * stretch + arcs(distance, deviation).error > deviation) return undefined;
  return azimuthalEquidistant(center, true);
}

function bboxOf(lines: Position[][]): BBox {
  const bbox: BBox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const line of lines) {
    for (const [lng, lat] of line) {
      bbox[0] = Math.min(bbox[0], lng);
      bbox[1] = Math.min(bbox[1], lat);
      bbox[2] = Math.max(bbox[2], lng);
      bbox[3] = Math.max(bbox[3], lat);
    }
  }
  return bbox;
}

function spaced(line: Position[], spacing: number): Position[] {
  const dense = densifyDrawn(line, spacing);
  const kept = [dense[0]];
  let along = 0;
  for (let i = 1; i < dense.length; i++) {
    const step = geodesicDistance(dense[i - 1], dense[i]);
    if (along + step > spacing) {
      kept.push(dense[i - 1]);
      along = 0;
    }
    along += step;
  }
  if (dense.length > 1) kept.push(dense[dense.length - 1]);
  return kept;
}

interface Group {
  lines: Position[][];
  projection: Projection;
}

function projectableGroups(
  lines: Position[][],
  distance: number,
  deviation: number,
  spacing: number,
  groups: Group[],
): void {
  const split = (parts: Position[][]) =>
    projectableGroups(parts, distance, deviation, spacing, groups);
  const bbox = bboxOf(lines);
  const projection = localProjection(bbox, distance, deviation);
  if (projection) return void groups.push({ lines, projection });
  if (lines.length === 1) {
    const [line] = lines;
    if (line.length === 1)
      return void groups.push({ lines, projection: azimuthalEquidistant(line[0], true) });
    if (line.length === 2) return split(spaced(line, spacing).map((point) => [point]));
    const middle = Math.floor(line.length / 2);
    split([line.slice(0, middle + 1)]);
    return split([line.slice(middle)]);
  }
  const [west, south, east, north] = bbox;
  const across = (east - west) * Math.cos(((south + north) / 2) * DEGREE) > north - south;
  const middles = new Map(
    lines.map((line) => {
      const [w, s, e, n] = bboxOf([line]);
      return [line, across ? w + e : s + n];
    }),
  );
  const sorted = [...lines].sort((a, b) => middles.get(a)! - middles.get(b)!);
  const half = Math.ceil(sorted.length / 2);
  split(sorted.slice(0, half));
  split(sorted.slice(half));
}

function spreadBuffer(shapes: Shapes, bbox: BBox, distance: number, deviation: number) {
  const areas = shapes.polygons.map((rings) =>
    rings.map((ring) => densifyDrawn(ring, MAX_SEGMENT)),
  );
  let lines = [...shapes.lines.map((line) => densifyDrawn(line, MAX_SEGMENT)), ...areas.flat()];
  const budget = 0.75 * deviation;
  const spacing = Math.sqrt(2 * distance * deviation);
  const reach = MIN_RADIUS * Math.sqrt((6 * (budget - arcs(distance, budget).error)) / distance);
  if (!(reach - distance > 2.02 * MAX_SEGMENT)) {
    lines = lines.flatMap((line) => spaced(line, spacing).map((point) => [point]));
  }
  const groups: Group[] = [];
  if (lines.length) projectableGroups(lines, distance, budget, spacing, groups);
  const longest = maxEdge(bbox, distance, deviation);
  const parts: (Polygon | MultiPolygon)[] = [
    ...areas.map((coordinates): Polygon => ({ type: "Polygon", coordinates })),
    ...groups.map(
      ({ lines, projection }): MultiPolygon => ({
        type: "MultiPolygon",
        coordinates: unproject(
          planarBuffer({ lines, polygons: [] }, projection, distance, budget),
          projection,
          longest,
        ),
      }),
    ),
  ];
  return unionCoordinates(parts);
}

function unionCoordinates(parts: (Polygon | MultiPolygon)[]): Position[][][] {
  const buffer = polygonUnion(parts)?.geometry;
  if (!buffer) return [];
  return buffer.type === "Polygon" ? [buffer.coordinates] : buffer.coordinates;
}

export function calculateBuffer(request: BufferRequest): Feature<MultiPolygon> {
  let features = request.geometry.features;
  const unit = request.kind === "radius" ? request.unit : "miles";
  let distance: number;
  let maxDeviation: number;
  if (request.kind === "radius") {
    distance = request.distance;
    maxDeviation = request.maxDeviation ?? turf.convertLength(3, "feet", unit);
  } else {
    distance = calculateDistance({ ...request, kind: "distance", unit });
    maxDeviation = bufferDeviation(distance, unit);
    if (request.within) {
      const km = turf.convertLength(distance, unit, "kilometers");
      const reaching = new Set(featuresReaching(features, request.within, km));
      features = features.filter((_, index) => reaching.has(index));
    }
  }
  const shapes = shapesOf(geometriesOf(features));
  if (!shapes.lines.length && !shapes.polygons.length) return turf.multiPolygon([]);
  const meters = turf.convertLength(distance, unit, "meters");
  if (meters >= WORLD_DIAMETER) return turf.multiPolygon([world.geometry.coordinates]);
  // Below half a grid unit Clipper returns open paths unchanged; only filled areas remain.
  if (meters * CM < 0.5) {
    return turf.multiPolygon(
      unionCoordinates(shapes.polygons.map((coordinates) => ({ type: "Polygon", coordinates }))),
    );
  }
  const deviation = turf.convertLength(maxDeviation, unit, "meters");
  const bbox = turf.bbox(turf.featureCollection(features));
  const origin = request.kind === "radius" ? request.origin : undefined;
  const projection = localProjection(bbox, meters, deviation, origin);
  return turf.multiPolygon(
    projection
      ? unproject(
          planarBuffer(shapes, projection, meters, deviation),
          projection,
          maxEdge(bbox, meters, deviation),
        )
      : spreadBuffer(shapes, bbox, meters, deviation),
  );
}
