import * as turf from "@turf/turf";
import {
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  type PathD,
  type PathsD,
  unionD,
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
  geodesicCircle,
  geodesicDistance,
  type Projection,
} from "./geodesy";
import { polygonUnion } from "./polygonOps";
import { ringsToMultiPolygon } from "./polygonRings";

/** The length units buffers and distances come in (those Turf and ArcGIS both knew). */
export type LengthUnit =
  | "millimeters"
  | "centimeters"
  | "meters"
  | "kilometers"
  | "inches"
  | "feet"
  | "yards"
  | "miles";

const METERS_PER: Record<LengthUnit, number> = {
  millimeters: 0.001,
  centimeters: 0.01,
  meters: 1,
  kilometers: 1000,
  inches: 0.0254,
  feet: 0.3048,
  yards: 0.9144,
  miles: 1609.344,
};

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

const geometriesOf = (features: Feature[]): Geometry[] =>
  features.flatMap((feature) => (feature.geometry ? [feature.geometry] : []));

export function calculateDistance(request: DistanceRequest): number {
  const meters = distanceToGeometries(geometriesOf(request.geometry.features), [
    request.lng,
    request.lat,
  ]);
  return meters / METERS_PER[request.unit];
}

// The Earth's shortest radius of curvature in meters (north-south at the
// equator), where a projection's stretch grows fastest.
const MIN_EARTH_RADIUS = 6335439;
// Edges are split to this length before projecting. A buffer is of the
// edges as drawn, straight in latitude and longitude, as distances are
// measured (the hider's answers among them), and the projection bends such a
// line: split this short, each piece stays straight to within centimetres
// (L² tan φ / 8R).
const MAX_PROJECTED_SEGMENT = 1000;

/**
 * How far inside the distance a planar buffer's edges may dip between their
 * vertices, relative to the distance: that of a circle drawn from 97
 * vertices, as ArcGIS's buffers were, so a buffer keeps its accuracy and
 * its size.
 */
const PLANAR_SHORTFALL = 1 - Math.cos(Math.PI / 96);
// Projected coordinates are rounded to centimetres while buffering.
const PLANAR_PRECISION = 2;
// Lines are buffered in pieces of this many vertices, then put together. A
// long line buffered whole folds over itself at every bend once the
// distance is much longer than its segments, and untangling that costs far
// more than joining the pieces.
const PIECE_VERTICES = 24;
// Points are buffered this many at a time.
const POINT_BATCH = 64;

/** What a buffer is drawn around, as [lng, lat] or projected positions. */
interface Shapes {
  points: Position[];
  lines: Position[][];
  /** Polygons' rings, the outer one first. */
  polygons: Position[][][];
}

function shapesOf(geometries: Geometry[]): Shapes {
  const shapes: Shapes = { points: [], lines: [], polygons: [] };
  const add = (geometry: Geometry) => {
    switch (geometry.type) {
      case "Point":
        shapes.points.push(geometry.coordinates);
        break;
      case "MultiPoint":
        shapes.points.push(...geometry.coordinates);
        break;
      case "LineString":
        shapes.lines.push(geometry.coordinates);
        break;
      case "MultiLineString":
        shapes.lines.push(...geometry.coordinates);
        break;
      case "Polygon":
        shapes.polygons.push(geometry.coordinates);
        break;
      case "MultiPolygon":
        shapes.polygons.push(...geometry.coordinates);
        break;
      case "GeometryCollection":
        geometry.geometries.forEach(add);
        break;
    }
  };
  geometries.forEach(add);
  shapes.lines = shapes.lines.filter((line) => line.length);
  return shapes;
}

/** Twice the ring's signed area, positive when counterclockwise. */
function signedArea(path: PathD): number {
  let sum = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    sum += (path[j].x + path[i].x) * (path[i].y - path[j].y);
  }
  return sum;
}

/** The rings' union, joined two by two so each join stays small. */
function unionAll(parts: PathsD[]): PathsD {
  let level = parts.filter((part) => part.length);
  while (level.length > 1) {
    const next: PathsD[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(
        i + 1 < level.length
          ? unionD(level[i], level[i + 1], FillRule.NonZero, PLANAR_PRECISION)
          : level[i],
      );
    }
    level = next;
  }
  return level[0] ?? [];
}

/**
 * The planar buffer of projected shapes: every point within `distance` of
 * them, its arcs within `tolerance` inside the distance.
 */
function planarBuffer(shapes: Shapes, distance: number, tolerance: number): PathsD {
  const toPath = (vertices: Position[]): PathD => vertices.map(([x, y]) => ({ x, y }));
  const offset = (paths: PathsD) =>
    inflatePathsD(paths, distance, JoinType.Round, EndType.Round, 2, PLANAR_PRECISION, tolerance);
  const parts: PathsD[] = [];
  for (let start = 0; start < shapes.points.length; start += POINT_BATCH) {
    parts.push(offset(shapes.points.slice(start, start + POINT_BATCH).map(([x, y]) => [{ x, y }])));
  }
  const addLine = (vertices: Position[]) => {
    if (vertices.length <= PIECE_VERTICES) {
      parts.push(offset([toPath(vertices)]));
      return;
    }
    // Consecutive pieces share a vertex, whose round ends make the join.
    for (let start = 0; start < vertices.length - 1; start += PIECE_VERTICES - 1) {
      parts.push(offset([toPath(vertices.slice(start, start + PIECE_VERTICES))]));
    }
  };
  shapes.lines.forEach(addLine);
  for (const rings of shapes.polygons) {
    // The area itself, then everything near its outline. With the outer
    // ring counterclockwise and holes clockwise, overlapping polygons add
    // up and holes cut out.
    parts.push(
      unionD(
        rings.map((ring, index) => {
          const path = toPath(ring);
          return (index === 0) === signedArea(path) < 0 ? path.reverse() : path;
        }),
        FillRule.NonZero,
        PLANAR_PRECISION,
      ),
    );
    rings.forEach(addLine);
  }
  return unionAll(parts);
}

/**
 * An azimuthal equidistant projection on the WGS84 ellipsoid, centred on
 * `origin`, else on the box, in which a planar buffer of `distance` meters
 * around what is in the box strays no more than `maxDeviation` from the
 * true distance; undefined if there is none. A planar buffer there is
 * several times faster than a geodesic one, and as close to the true
 * distance: the projection keeps distances from its centre and stretches
 * others by no more than about ρ²/6R² at ρ from it. The planar buffer's own
 * error is centred on the distance by buffering half its shortfall farther.
 */
function localProjection(
  [west, south, east, north]: BBox,
  distance: number,
  maxDeviation: number,
  origin?: [number, number],
): Projection | undefined {
  if (east - west > 90) return undefined;
  const center = origin ?? [(west + east) / 2, (south + north) / 2];
  // Spherical distances, so with some slack, to the farthest point the
  // buffer can reach.
  const reach =
    Math.max(
      ...[
        [west, south],
        [west, north],
        [east, south],
        [east, north],
      ].map((corner) => turf.distance(center, corner, { units: "meters" })),
    ) *
      1.01 +
    distance;
  const stretch = (reach / MIN_EARTH_RADIUS) ** 2 / 6;
  const planarError = (distance * PLANAR_SHORTFALL) / 2;
  if (distance * stretch + planarError > maxDeviation) return undefined;
  return azimuthalEquidistant(center);
}

/**
 * The buffer drawn in a local projection, as MultiPolygon coordinates. Its
 * edges come back as chords in latitude and longitude; with `maxEdge`,
 * longer ones are split first, so none bows far off the projected edge.
 */
function projectedBuffer(
  shapes: Shapes,
  projection: Projection,
  distance: number,
  maxEdge = Infinity,
): Position[][][] {
  const planarError = (distance * PLANAR_SHORTFALL) / 2;
  const project = (line: Position[]) =>
    densifyDrawn(line, MAX_PROJECTED_SEGMENT).map((position) => projection.forward(position));
  const buffered = planarBuffer(
    {
      points: shapes.points.map((point) => projection.forward(point)),
      lines: shapes.lines.map(project),
      polygons: shapes.polygons.map((rings) => rings.map(project)),
    },
    distance + planarError,
    2 * planarError,
  );
  // Clipper runs outer rings counterclockwise, ringsToMultiPolygon takes
  // them clockwise, as ArcGIS ran them.
  const rings = buffered.map((path) => {
    const ring: Position[] = [];
    path.forEach(({ x, y }, i) => {
      const { x: nextX, y: nextY } = path[(i + 1) % path.length];
      const pieces = Math.ceil(Math.hypot(nextX - x, nextY - y) / maxEdge) || 1;
      for (let piece = 0; piece < pieces; piece++) {
        const t = piece / pieces;
        ring.push(projection.reverse(x + t * (nextX - x), y + t * (nextY - y)));
      }
    });
    ring.push([...ring[0]]);
    return ring.reverse();
  });
  return ringsToMultiPolygon(rings);
}

function bboxOf(lines: Position[][]): BBox {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const line of lines) {
    for (const [lng, lat] of line) {
      west = Math.min(west, lng);
      south = Math.min(south, lat);
      east = Math.max(east, lng);
      north = Math.max(north, lat);
    }
  }
  return [west, south, east, north];
}

interface ProjectableGroup {
  lines: Position[][];
  projection: Projection;
}

/**
 * Splits lines into groups that can each be buffered in one local
 * projection: halving along the longer side of their box until each group
 * fits, and halving a line that alone does not.
 */
function projectableGroups(
  lines: Position[][],
  distance: number,
  maxDeviation: number,
  groups: ProjectableGroup[],
): void {
  const bbox = bboxOf(lines);
  const projection = localProjection(bbox, distance, maxDeviation);
  if (projection) {
    groups.push({ lines, projection });
    return;
  }
  if (lines.length === 1) {
    const [line] = lines;
    if (line.length <= 2) {
      // No more than MAX_PROJECTED_SEGMENT long, so within the deviation
      // of a projection centred on it (geodesicBuffer makes sure), unless
      // it crosses the antimeridian, which the box doesn't allow for.
      groups.push({ lines, projection: azimuthalEquidistant(line[0]) });
      return;
    }
    const middle = Math.floor(line.length / 2);
    projectableGroups([line.slice(0, middle + 1)], distance, maxDeviation, groups);
    projectableGroups([line.slice(middle)], distance, maxDeviation, groups);
    return;
  }
  const [west, south, east, north] = bbox;
  const across = (east - west) * Math.cos((((south + north) / 2) * Math.PI) / 180) > north - south;
  const middleOf = (line: Position[]) => {
    const [w, s, e, n] = bboxOf([line]);
    return across ? w + e : s + n;
  };
  const sorted = lines
    .map((line) => ({ line, middle: middleOf(line) }))
    .sort((a, b) => a.middle - b.middle)
    .map(({ line }) => line);
  const half = Math.ceil(sorted.length / 2);
  projectableGroups(sorted.slice(0, half), distance, maxDeviation, groups);
  projectableGroups(sorted.slice(half), distance, maxDeviation, groups);
}

/**
 * Geodesic circles around the centres, their vertices `distance` meters
 * from them and their edges dipping no more than `dip` inside, as ArcGIS's
 * geodesic buffers drew them.
 */
function circles(centers: Position[], distance: number, dip: number): Position[][][] {
  if (distance <= 0) return [];
  // An edge dips inside by the radius times 1 - cos(π / n), and a little
  // more where it runs straight in latitude and longitude.
  const vertices = Math.max(
    8,
    Math.ceil(Math.PI / Math.acos(1 - Math.min(1, (0.95 * dip) / distance))),
  );
  return centers.map((center) => [geodesicCircle(center, distance, vertices)]);
}

/**
 * Positions along the line no more than `spacing` meters apart along it,
 * and no more of them than that takes: circles this long around each
 * overlap most of their neighbours, and joining them is the slow part.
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

/**
 * The buffer of shapes too spread out for one local projection, as
 * MultiPolygon coordinates. Points get geodesic circles. Lines are split
 * into groups that each fit a projection of their own. When the distance
 * is too long for any projection to keep within `maxDeviation`, they get
 * circles around vertices close enough together that the outline dips no
 * more than that between them.
 */
function geodesicBuffer(shapes: Shapes, distance: number, maxDeviation: number): Position[][][] {
  const parts: (Polygon | MultiPolygon)[] = [];
  const addPolygons = (polygons: Position[][][]) => {
    for (const coordinates of polygons) parts.push({ type: "Polygon", coordinates });
  };
  addPolygons(circles(shapes.points, distance, maxDeviation));
  const areas = shapes.polygons.map((rings) =>
    rings.map((ring) => densifyDrawn(ring, MAX_PROJECTED_SEGMENT)),
  );
  addPolygons(areas);
  const lines = [
    ...shapes.lines.map((line) => densifyDrawn(line, MAX_PROJECTED_SEGMENT)),
    ...areas.flat(),
  ];
  // A quarter of the deviation goes to the chords projectedBuffer draws
  // edges with, which bow off the geodesic by up to L² tan φ / 8R at
  // latitude φ.
  const [, south, , north] = bboxOf(lines);
  const highest = Math.min(
    89,
    Math.max(Math.abs(south), Math.abs(north)) + (distance / MIN_EARTH_RADIUS) * (180 / Math.PI),
  );
  const maxEdge = Math.sqrt(
    (2 * MIN_EARTH_RADIUS * maxDeviation) / Math.max(1, Math.tan((highest * Math.PI) / 180)),
  );
  const budget = 0.75 * maxDeviation;
  // How far from a projection's centre its buffers may reach in the rest,
  // and so how far the lines it holds may spread (see localProjection).
  const planarError = (distance * PLANAR_SHORTFALL) / 2;
  const reach = MIN_EARTH_RADIUS * Math.sqrt((6 * (budget - planarError)) / distance);
  if ((reach - distance) / 1.01 > 2 * MAX_PROJECTED_SEGMENT) {
    const groups: ProjectableGroup[] = [];
    if (lines.length) projectableGroups(lines, distance, budget, groups);
    for (const group of groups) {
      parts.push({
        type: "MultiPolygon",
        coordinates: projectedBuffer(
          { points: [], lines: group.lines, polygons: [] },
          group.projection,
          distance,
          maxEdge,
        ),
      });
    }
  } else {
    // Circles this far apart dip between them by up to half the
    // deviation, and their edges by the other half.
    const spacing = Math.sqrt(4 * distance * maxDeviation);
    const centers = lines.flatMap((line) => spaced(line, spacing));
    addPolygons(circles(centers, distance, maxDeviation / 2));
  }
  // A lone circle needs no union, which would round it.
  if (parts.length === 1 && parts[0].type === "Polygon") return [parts[0].coordinates];
  const union = polygonUnion(parts);
  if (!union) return [];
  return union.geometry.type === "Polygon"
    ? [union.geometry.coordinates]
    : union.geometry.coordinates;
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
      // Only features that come within the distance of the box can
      // add to the buffer inside it.
      const reaching = new Set(
        featuresReaching(
          features,
          request.within,
          turf.convertLength(distance, unit, "kilometers"),
        ),
      );
      features = features.filter((_, index) => reaching.has(index));
    }
  }
  const shapes = shapesOf(geometriesOf(features));
  if (!shapes.points.length && !shapes.lines.length && !shapes.polygons.length) {
    return turf.multiPolygon([]);
  }
  const meters = turf.convertLength(distance, unit, "meters");
  const deviation = turf.convertLength(maxDeviation, unit, "meters");
  const projection = localProjection(
    turf.bbox(turf.featureCollection(features)),
    meters,
    deviation,
    request.kind === "radius" ? request.origin : undefined,
  );
  return turf.multiPolygon(
    projection
      ? projectedBuffer(shapes, projection, meters)
      : geodesicBuffer(shapes, meters, deviation),
  );
}
