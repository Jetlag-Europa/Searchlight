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

interface BoundedPart {
  paths: Paths64;
  simple: boolean;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface PlanarResult {
  trees: PolyTree64[];
  simpleRings: Path64[];
}

function pathsBounds(paths: Paths64): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (let i = 0; i < path.length; i++) {
      const { x, y } = path[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return [minX, minY, maxX, maxY];
}

function unionAll(parts: Paths64[]): PolyTree64 {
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
  return tree;
}

function circleTemplate(radiusCm: number, dipCm: number): { dx: number[]; dy: number[] } | null {
  if (radiusCm < 2 || dipCm <= 0) return null;
  const ratio = dipCm / radiusCm;
  const steps =
    ratio >= 1 ? 8 : Math.max(8, Math.ceil(Math.PI / Math.acos(Math.max(-1, 1 - ratio))));
  const dx: number[] = [];
  const dy: number[] = [];
  const stepAngle = (2 * Math.PI) / steps;
  for (let i = 0; i < steps; i++) {
    const angle = i * stepAngle;
    const x = Math.round(radiusCm * Math.cos(angle));
    const y = Math.round(radiusCm * Math.sin(angle));
    if (dx.length && x === dx[dx.length - 1] && y === dy[dy.length - 1]) continue;
    dx.push(x);
    dy.push(y);
  }
  while (dx.length > 1 && dx[0] === dx[dx.length - 1] && dy[0] === dy[dy.length - 1]) {
    dx.pop();
    dy.pop();
  }
  if (dx.length < 3) return null;
  const ring = dx.map((x, i) => ({ x, y: dy[i] }));
  return signedArea(ring) > 0 ? { dx, dy } : null;
}

function unionDisjointComponents(parts: BoundedPart[]): PlanarResult {
  const count = parts.length;
  if (!count) return { trees: [], simpleRings: [] };
  if (count === 1) {
    return parts[0].simple
      ? { trees: [], simpleRings: [parts[0].paths[0]] }
      : { trees: [unionAll([parts[0].paths])], simpleRings: [] };
  }

  parts.sort((a, b) => a.minX - b.minX);
  const parent = new Int32Array(count);
  for (let i = 0; i < count; i++) parent[i] = i;
  const find = (x: number) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };

  for (let i = 0; i < count; i++) {
    const a = parts[i];
    for (let j = i + 1; j < count; j++) {
      const b = parts[j];
      if (b.minX > a.maxX) break;
      if (a.minY <= b.maxY && a.maxY >= b.minY) {
        const ra = find(i);
        const rb = find(j);
        if (ra !== rb) parent[rb] = ra;
      }
    }
  }

  const groups = new Map<number, BoundedPart[]>();
  for (let i = 0; i < count; i++) {
    const root = find(i);
    let group = groups.get(root);
    if (!group) {
      group = [];
      groups.set(root, group);
    }
    group.push(parts[i]);
  }

  const trees: PolyTree64[] = [];
  const simpleRings: Path64[] = [];
  for (const group of groups.values()) {
    if (group.length === 1 && group[0].simple) {
      simpleRings.push(group[0].paths[0]);
    } else {
      trees.push(unionAll(group.map((part) => part.paths)));
    }
  }
  return { trees, simpleRings };
}

function planarBuffer(
  { lines, polygons }: Shapes,
  projection: Projection,
  distance: number,
  deviation: number,
): PlanarResult {
  const { dip, radius } = arcs(distance, deviation);
  const radiusCm = radius * CM;
  const dipCm = dip * CM;
  const project = (line: Position[]): Path64 =>
    densifyDrawn(line, MAX_SEGMENT).map((position) => {
      const [x, y] = projection.forward(position);
      return { x: toCm(x), y: toCm(y) };
    });
  const offset = (paths: Paths64) =>
    inflatePaths(paths, radiusCm, JoinType.Round, EndType.Round, 2, dipCm);

  const parts: BoundedPart[] = [];
  let template: { dx: number[]; dy: number[] } | null | undefined;
  const pushPaths = (paths: Paths64) => {
    if (!paths.length) return;
    const [minX, minY, maxX, maxY] = pathsBounds(paths);
    parts.push({ paths, simple: false, minX, minY, maxX, maxY });
  };
  const addPoint = (cx: number, cy: number) => {
    if (template === undefined) template = circleTemplate(radiusCm, dipCm);
    if (!template) {
      pushPaths(offset([[{ x: cx, y: cy }]]));
      return;
    }
    const { dx, dy } = template;
    const ring: Path64 = new Array(dx.length);
    for (let i = 0; i < dx.length; i++) {
      ring[i] = { x: cx + dx[i], y: cy + dy[i] };
    }
    const r = Math.ceil(radiusCm);
    parts.push({
      paths: [ring],
      simple: true,
      minX: cx - r,
      minY: cy - r,
      maxX: cx + r,
      maxY: cy + r,
    });
  };
  const addLine = (path: Path64) => {
    if (path.length === 1) {
      addPoint(path[0].x, path[0].y);
      return;
    }
    for (let start = 0; start < path.length - 1; start += PIECE_VERTICES - 1) {
      pushPaths(offset([path.slice(start, start + PIECE_VERTICES)]));
    }
  };

  lines.forEach((line) => addLine(project(line)));
  for (const rings of polygons) {
    const paths = rings.map(project);
    const area = paths.map((path, i) =>
      (i === 0) === signedArea(path) > 0 ? path : [...path].reverse(),
    );
    pushPaths(union(area, FillRule.NonZero));
    paths.forEach(addLine);
  }
  return unionDisjointComponents(parts);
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

function unproject(result: PlanarResult, projection: Projection, maxEdge: number): Position[][][] {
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
    return ring;
  };

  const polygons: Position[][][] = [];
  for (const path of result.simpleRings) {
    const positions = unprojectPath(path);
    positions.push([...positions[0]]);
    polygons.push([positions]);
  }
  for (const tree of result.trees) {
    polygons.push(...treeToPolygons(tree, unprojectPath));
  }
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
