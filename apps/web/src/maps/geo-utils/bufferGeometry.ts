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

/** The length units buffers and distances come in. */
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
      /** Defaults to 3 ft. */
      maxDeviation?: number;
      /**
       * Where to centre the projection, if not on the geometry. Buffers
       * that will be overlaid, such as neighbouring regions', should
       * share one, so their common edges come out the same in each.
       */
      origin?: [number, number];
    }
  | {
      kind: "nearest";
      lat: number;
      lng: number;
      /**
       * The result need only be exact inside this box: features that
       * cannot come within the seeker's distance of it are not buffered.
       */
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

// Edges are split to this length before projecting. A buffer is of the edges
// as drawn, straight in latitude and longitude, as distances are measured;
// the projection bends such a line, but split this short each piece stays
// straight to within centimetres (L² tan φ / 8R).
const MAX_SEGMENT = 1000;
// A quarter of how far ArcGIS's 97-vertex circles dipped inside the distance.
const PLANAR_SHORTFALL = (1 - Math.cos(Math.PI / 96)) / 4;
/**
 * How a planar buffer draws its arcs: how far they dip between vertices,
 * the radius they are drawn at, and so how far the outline may stray. Arcs
 * dip PLANAR_SHORTFALL of the distance and are drawn half that farther out,
 * so the outline strays 0.007% of the distance either way (1.2 m at 17 km).
 * Where that is more than the deviation, as for a long radius kept to 3 ft,
 * they are drawn at the distance and dip inside it, as ArcGIS's did.
 */
function arcs(distance: number, deviation: number) {
  const dip = distance * PLANAR_SHORTFALL;
  return dip <= deviation
    ? { dip, radius: distance + dip / 2, error: dip / 2 }
    : { dip: 0.95 * deviation, radius: distance, error: 0.95 * deviation };
}
// Clipper works on projected coordinates in whole centimetres.
const CM = 100;
/** Meters to whole centimetres, rounding halves away from zero. */
const toCm = (meters: number) =>
  meters > 0 ? Math.round(meters * CM) : -Math.round(-meters * CM) + 0;
// Lines are offset in pieces of this many vertices: a long line offset
// whole folds over itself at every bend once the distance is much longer
// than its segments, which costs far more to untangle than the joins.
const PIECE_VERTICES = 24;
// Points are offset this many at a time.
const POINT_BATCH = 64;
// Pieces are joined this many at a time: fewer rounds of reading every path
// again than joining pairs, without too much overlap to untangle at once.
const JOIN_AT_ONCE = 8;

/** The parts' union, joined a few at a time so each join stays small. */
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

/**
 * The shapes' buffer in the projection, in whole centimetres: every point
 * within `distance` meters, its arcs within the deviation (see arcs).
 */
function planarBuffer(
  { lines, polygons }: Shapes,
  projection: Projection,
  distance: number,
  deviation: number,
) {
  const { dip, radius } = arcs(distance, deviation);
  const project = (line: Position[]): Path64 =>
    densifyDrawn(line, MAX_SEGMENT).map((position) => {
      const [x, y] = projection.forward(position);
      return { x: toCm(x), y: toCm(y) };
    });
  const offset = (paths: Paths64) =>
    inflatePaths(paths, radius * CM, JoinType.Round, EndType.Round, 2, dip * CM);
  const parts: Paths64[] = [];
  let points: Paths64 = [];
  const addLine = (path: Path64) => {
    if (path.length === 1) {
      points.push(path);
      if (points.length === POINT_BATCH) {
        parts.push(offset(points));
        points = [];
      }
      return;
    }
    // Neighbouring pieces share a vertex, whose round ends join them.
    for (let start = 0; start < path.length - 1; start += PIECE_VERTICES - 1) {
      parts.push(offset([path.slice(start, start + PIECE_VERTICES)]));
    }
  };
  lines.forEach((line) => addLine(project(line)));
  for (const rings of polygons) {
    const paths = rings.map(project);
    // The area itself, outer ring counterclockwise and holes clockwise.
    const area = paths.map((path, i) =>
      (i === 0) === signedArea(path) > 0 ? path : [...path].reverse(),
    );
    parts.push(union(area, FillRule.NonZero));
    paths.forEach(addLine);
  }
  if (points.length) parts.push(offset(points));
  return unionAll(parts);
}

const world = turf.bboxPolygon([-180, -90, 180, 90]);
// No pair of points is farther apart than half a meridian.
const WORLD_DIAMETER = geodesicDistance([0, -90], [0, 90]);

/**
 * Follow a closed ring continuously in longitude, then clip every copy that
 * reaches the map. A turn around a pole ends one world away from the start:
 * close along that pole. Work with counterclockwise exteriors throughout.
 */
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
  // A circle enclosing both poles winds clockwise around the excluded cap.
  return !turns && turf.booleanClockwise(path)
    ? polygonDifference([world, pieces])
    : polygonIntersect([world, pieces]);
}

/** A hole can cross the seam at a different longitude from its shell. */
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

/**
 * A planar buffer back in latitude and longitude, as MultiPolygon
 * coordinates, with edges longer than `maxEdge` meters split first.
 */
function unproject(tree: PolyTree64, projection: Projection, maxEdge: number): Position[][][] {
  let needsWrap = false;
  const polygons = treeToPolygons(tree, (path) => {
    const ring: Position[] = [];
    path.forEach(({ x, y }, i) => {
      const next = path[(i + 1) % path.length];
      const pieces = Math.ceil(Math.hypot(next.x - x, next.y - y) / (maxEdge * CM)) || 1;
      for (let piece = 0; piece < pieces; piece++) {
        const t = piece / pieces;
        const point = projection.reverse((x + t * (next.x - x)) / CM, (y + t * (next.y - y)) / CM);
        if (
          Math.abs(point[0]) > 180 ||
          (ring.length && Math.abs(point[0] - ring[ring.length - 1][0]) > 180)
        )
          needsWrap = true;
        ring.push(point);
      }
    });
    if (Math.abs(ring[0][0] - ring[ring.length - 1][0]) > 180) needsWrap = true;
    return ring;
  });
  return needsWrap ? polygons.flatMap(wrapPolygon) : polygons;
}

/**
 * The longest a projected edge may be to come back within a quarter of the
 * deviation of itself: its chord in latitude and longitude bows by
 * L² tan φ / 8R.
 */
function maxEdge([, south, , north]: BBox, distance: number, deviation: number): number {
  const highest = Math.min(
    89,
    Math.max(Math.abs(south), Math.abs(north)) + distance / MIN_RADIUS / DEGREE,
  );
  return Math.sqrt((2 * MIN_RADIUS * deviation) / Math.max(1, Math.tan(highest * DEGREE)));
}

/**
 * An azimuthal equidistant projection centred on `origin`, else on the box,
 * in which a planar buffer of `distance` meters around what is in the box
 * strays no more than `deviation` from the true distance; undefined if there
 * is none. The projection keeps distances from its centre and stretches
 * others by no more than about ρ²/6R² at ρ from it; the planar buffer adds
 * its arcs' error.
 */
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
  // Spherical distances, so with some slack.
  const reach =
    Math.max(...corners.map((corner) => turf.distance(center, corner, { units: "meters" }))) *
      1.01 +
    distance;
  const stretch = (reach / MIN_RADIUS) ** 2 / 6;
  if (distance * stretch + arcs(distance, deviation).error > deviation) return undefined;
  return azimuthalEquidistant(center);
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

/**
 * Positions along the line no more than `spacing` meters apart along it,
 * and no more of them than that takes.
 */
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

/**
 * Splits lines into groups that each fit a local projection, halving along
 * the longer side of their box, and a line that alone does not fit at its
 * middle vertex. A point fits the projection centred on it, which keeps its
 * distances exactly; a segment that fits none, as across the antimeridian,
 * becomes points `spacing` apart.
 */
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
      return void groups.push({ lines, projection: azimuthalEquidistant(line[0]) });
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

/**
 * The buffer of shapes too spread out for one local projection, as
 * MultiPolygon coordinates: polygons' areas as they are, and their rings and
 * lines in groups that each fit a projection of their own. When the
 * distance is too long for any projection to hold a segment, lines become
 * points close enough together that the outline dips between them by no
 * more than a quarter of the deviation (s²/8d).
 */
function spreadBuffer(shapes: Shapes, bbox: BBox, distance: number, deviation: number) {
  const areas = shapes.polygons.map((rings) =>
    rings.map((ring) => densifyDrawn(ring, MAX_SEGMENT)),
  );
  let lines = [...shapes.lines.map((line) => densifyDrawn(line, MAX_SEGMENT)), ...areas.flat()];
  // A quarter of the deviation goes to maxEdge's chords.
  const budget = 0.75 * deviation;
  const spacing = Math.sqrt(2 * distance * deviation);
  // How far from a projection's centre buffers may reach (see localProjection).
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

/** Pure geometry implementation: safe to import in a worker or a non-browser runtime. */
export function calculateBuffer(request: BufferRequest): Feature<MultiPolygon> {
  let features = request.geometry.features;
  const unit = request.kind === "radius" ? request.unit : "miles";
  let distance: number;
  let maxDeviation: number;
  if (request.kind === "radius") {
    distance = request.distance;
    maxDeviation = request.maxDeviation ?? turf.convertLength(3, "feet", unit);
  } else {
    // Measured to every feature, so the seeker's distance stays exact.
    distance = calculateDistance({ ...request, kind: "distance", unit });
    maxDeviation = bufferDeviation(distance, unit);
    if (request.within) {
      // Only features that come within the distance of the box can add to
      // the buffer inside it.
      const km = turf.convertLength(distance, unit, "kilometers");
      const reaching = new Set(featuresReaching(features, request.within, km));
      features = features.filter((_, index) => reaching.has(index));
    }
  }
  const shapes = shapesOf(geometriesOf(features));
  if (!shapes.lines.length && !shapes.polygons.length) return turf.multiPolygon([]);
  const meters = turf.convertLength(distance, unit, "meters");
  if (meters >= WORLD_DIAMETER) return turf.multiPolygon([world.geometry.coordinates]);
  // Below half a grid unit Clipper returns open paths unchanged. A union
  // would close them into spurious polygons. Only filled areas remain.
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
