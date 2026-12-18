import * as turf from "@turf/turf";
import {
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  type Path64,
  type PathD,
  type Paths64,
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
  geodesicCircle,
  geodesicDistance,
  type Projection,
} from "./geodesy";
import { keepGeometry } from "./keptGeometry";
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
  /** Keeps the buffer in the worker under this key (see keepGeometry). */
  keep?: string;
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
 * vertices, relative to the distance: a quarter of what ArcGIS's 97-vertex
 * circles dipped. A buffer is drawn half that far out, so its outline is
 * within 0.007% of the distance either way (1.2 m at 17 km): a hiding zone
 * a few metres either side of the line comes out on the right side, where
 * ArcGIS's buffers, 4.6 m off at 17 km, could put it on either.
 */
const PLANAR_SHORTFALL = (1 - Math.cos(Math.PI / 96)) / 4;
// Projected coordinates are rounded to centimetres while buffering: Clipper
// works on them as whole centimetres, as its decimal functions would (their
// conversions each way, at every join, cost more than the joins).
const PLANAR_SCALE = 100;
/** Meters to whole centimetres, rounded as Clipper rounds. */
const toPlanar = (value: number) =>
  value > 0 ? Math.round(value * PLANAR_SCALE) : -Math.round(-value * PLANAR_SCALE) + 0;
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

// Pieces are joined this many at a time, neighbours first. One join of
// eight costs less than three rounds of joining pairs, as each round reads
// every path again; joining many more at once leaves too much overlap to
// untangle in one go.
const JOIN_AT_ONCE = 8;

/** The rings' union, joined a few at a time so each join stays small. */
function unionAll(parts: Paths64[]): Paths64 {
  let level = parts.filter((part) => part.length);
  while (level.length > 1) {
    const next: Paths64[] = [];
    for (let i = 0; i < level.length; i += JOIN_AT_ONCE) {
      const group = level.slice(i, i + JOIN_AT_ONCE);
      // Every ring is wound positively round what it covers, so with the
      // nonzero rule their union is wherever any of them covers.
      next.push(group.length === 1 ? group[0] : union(group.flat(), FillRule.NonZero));
    }
    level = next;
  }
  return level[0] ?? [];
}

/**
 * A line (or points), projected a vertex at a time as pieces of it are
 * needed: in meters, and in whole centimetres for Clipper.
 */
class ProjectedLine {
  private projected: (PathD[number] | undefined)[] = [];
  private planar: (Path64[number] | undefined)[] = [];
  constructor(
    readonly vertices: Position[],
    private projection: Projection,
  ) {}

  private at(i: number) {
    let point = this.projected[i];
    if (!point) {
      const [x, y] = this.projection.forward(this.vertices[i]);
      point = this.projected[i] = { x, y };
    }
    return point;
  }

  /** In meters. */
  path(start = 0, end = this.vertices.length): PathD {
    const path: PathD = [];
    for (let i = start; i < end; i++) path.push(this.at(i));
    return path;
  }

  /** In whole centimetres. */
  planarPath(start = 0, end = this.vertices.length): Path64 {
    const path: Path64 = [];
    for (let i = start; i < end; i++) {
      let point = this.planar[i];
      if (!point) {
        const { x, y } = this.at(i);
        point = this.planar[i] = { x: toPlanar(x), y: toPlanar(y) };
      }
      path.push(point);
    }
    return path;
  }
}

/**
 * One offset (or, for a polygon's area, one union) of a planar buffer: a
 * batch of points, part of a line, or a polygon's rings.
 */
type Piece =
  | { points: ProjectedLine }
  | { line: ProjectedLine; start: number; end: number }
  | { area: ProjectedLine[] };

/**
 * A planar buffer's pieces, in order: points in batches, lines in pieces of
 * PIECE_VERTICES, then each polygon's area and its rings in pieces. Lines are
 * split as drawn (see MAX_PROJECTED_SEGMENT) and projected only as their
 * pieces are offset, so a share of the pieces costs a share of the work.
 */
function planarPieces(shapes: Shapes, projection: Projection): Piece[] {
  const pieces: Piece[] = [];
  const project = (line: Position[]) =>
    new ProjectedLine(densifyDrawn(line, MAX_PROJECTED_SEGMENT), projection);
  for (let start = 0; start < shapes.points.length; start += POINT_BATCH) {
    pieces.push({
      points: new ProjectedLine(shapes.points.slice(start, start + POINT_BATCH), projection),
    });
  }
  const addLine = (line: ProjectedLine) => {
    const count = line.vertices.length;
    if (count <= PIECE_VERTICES) {
      pieces.push({ line, start: 0, end: count });
      return;
    }
    // Consecutive pieces share a vertex, whose round ends make the join.
    for (let start = 0; start < count - 1; start += PIECE_VERTICES - 1) {
      pieces.push({ line, start, end: Math.min(count, start + PIECE_VERTICES) });
    }
  };
  shapes.lines.forEach((line) => addLine(project(line)));
  for (const rings of shapes.polygons) {
    const area = rings.map(project);
    pieces.push({ area });
    area.forEach(addLine);
  }
  return pieces;
}

/** Where a piece starts, in latitude and longitude. */
function pieceStart(piece: Piece): Position {
  if ("points" in piece) return piece.points.vertices[0];
  if ("line" in piece) return piece.line.vertices[piece.start];
  return piece.area[0].vertices[0];
}

/**
 * The pieces along a Z-order curve through where they start, so that pieces
 * near each other are joined first and a share of them is compact.
 */
function spatialOrder(pieces: Piece[]): Piece[] {
  if (pieces.length < 2) return pieces;
  const starts = pieces.map(pieceStart);
  const bbox = bboxOf([starts]);
  const scale = 65535 / Math.max(bbox[2] - bbox[0], bbox[3] - bbox[1], 1e-12);
  const spread = (v: number) => {
    v = (v | (v << 8)) & 0x00ff00ff;
    v = (v | (v << 4)) & 0x0f0f0f0f;
    v = (v | (v << 2)) & 0x33333333;
    return (v | (v << 1)) & 0x55555555;
  };
  const keys = starts.map(
    ([x, y]) =>
      (spread(Math.round((x - bbox[0]) * scale)) |
        (spread(Math.round((y - bbox[1]) * scale)) << 1)) >>>
      0,
  );
  return pieces
    .map((piece, index) => ({ piece, key: keys[index], index }))
    .sort((a, b) => a.key - b.key || a.index - b.index)
    .map(({ piece }) => piece);
}

/** About how much work offsetting a piece is, for sharing them out. */
const pieceWeight = (piece: Piece) =>
  "points" in piece
    ? piece.points.vertices.length
    : "line" in piece
      ? piece.end - piece.start
      : piece.area.reduce((sum, ring) => sum + ring.vertices.length, 0);

/**
 * The piece's planar buffer: every point within `distance` of it, its arcs
 * within `tolerance` inside the distance. A polygon's area is the area
 * itself, which its rings' pieces then widen.
 */
function bufferPiece(piece: Piece, distance: number, tolerance: number): Paths64 {
  const offset = (paths: Paths64) =>
    inflatePaths(
      paths,
      distance * PLANAR_SCALE,
      JoinType.Round,
      EndType.Round,
      2,
      tolerance * PLANAR_SCALE,
    );
  if ("points" in piece) return offset(piece.points.planarPath().map((point) => [point]));
  if ("line" in piece) return offset([piece.line.planarPath(piece.start, piece.end)]);
  // With the outer ring counterclockwise and holes clockwise, overlapping
  // polygons add up and holes cut out.
  return union(
    piece.area.map((ring, index) => {
      const path = ring.planarPath();
      return (index === 0) === signedArea(ring.path()) < 0 ? path.reverse() : path;
    }),
    FillRule.NonZero,
  );
}

/** The pieces' planar buffer (see bufferPiece), joined two by two, in whole centimetres. */
function planarBuffer(pieces: Piece[], distance: number, tolerance: number): Paths64 {
  return unionAll(pieces.map((piece) => bufferPiece(piece, distance, tolerance)));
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
  const buffered = planarBuffer(
    planarPieces(shapes, projection),
    distance + planarError,
    2 * planarError,
  );
  return unprojected(buffered, projection, maxEdge);
}

/** A planar buffer back in latitude and longitude, as MultiPolygon coordinates. */
function unprojected(buffered: Paths64, projection: Projection, maxEdge = Infinity) {
  // Clipper runs outer rings counterclockwise, ringsToMultiPolygon takes
  // them clockwise, as ArcGIS ran them.
  const rings = buffered.map((planar) => {
    // Multiplied, not divided, as Clipper's decimal functions scale back.
    const path = planar.map(({ x, y }) => ({
      x: x * (1 / PLANAR_SCALE),
      y: y * (1 / PLANAR_SCALE),
    }));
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

interface PreparedBuffer {
  shapes: Shapes;
  meters: number;
  deviation: number;
  /** A local projection the buffer can be drawn in, if any. */
  projection?: Projection;
}

/** What a buffer request asks to buffer, and how; undefined for nothing. */
function prepareBuffer(request: BufferRequest): PreparedBuffer | undefined {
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
    return undefined;
  }
  const meters = turf.convertLength(distance, unit, "meters");
  const deviation = turf.convertLength(maxDeviation, unit, "meters");
  const projection = localProjection(
    turf.bbox(turf.featureCollection(features)),
    meters,
    deviation,
    request.kind === "radius" ? request.origin : undefined,
  );
  return { shapes, meters, deviation, projection };
}

/** Pure geometry implementation: safe to import in a worker or a non-browser runtime. */
export function calculateBuffer(request: BufferRequest): Feature<MultiPolygon> {
  const prepared = prepareBuffer(request);
  let buffer: Feature<MultiPolygon>;
  if (!prepared) {
    buffer = turf.multiPolygon([]);
  } else {
    const { shapes, meters, deviation, projection } = prepared;
    buffer = turf.multiPolygon(
      projection
        ? projectedBuffer(shapes, projection, meters)
        : geodesicBuffer(shapes, meters, deviation),
    );
  }
  if (request.keep !== undefined) keepGeometry(request.keep, buffer);
  return buffer;
}

/**
 * A share of a large buffer, for one of several workers: `part` of `parts`
 * shares of its planar pieces, about equal in work. bufferMerge puts the
 * shares together. A buffer drawn without a local projection is not shared
 * out: the first part draws it whole.
 */
export interface BufferPartRequest {
  kind: "bufferPart";
  request: BufferRequest;
  part: number;
  parts: number;
}

/**
 * A share's planar buffer, a ring per array of x, y pairs in whole
 * centimetres; or the whole buffer.
 */
export type BufferPart =
  | { center: [number, number]; rings: Float64Array[] }
  | { whole: Feature<MultiPolygon> }
  | { empty: true };

export function calculateBufferPart({ request, part, parts }: BufferPartRequest): BufferPart {
  const prepared = prepareBuffer(request);
  if (!prepared) return { empty: true };
  const { shapes, meters, deviation, projection } = prepared;
  if (!projection) {
    return part === 0
      ? { whole: turf.multiPolygon(geodesicBuffer(shapes, meters, deviation)) }
      : { empty: true };
  }
  const pieces = spatialOrder(planarPieces(shapes, projection));
  const weights = pieces.map(pieceWeight);
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  // Contiguous shares, so each one's pieces lie close together and the
  // shares overlap little.
  const mine: Piece[] = [];
  let before = 0;
  pieces.forEach((piece, index) => {
    if (Math.min(parts - 1, Math.floor((before / total) * parts)) === part) mine.push(piece);
    before += weights[index];
  });
  const planarError = (meters * PLANAR_SHORTFALL) / 2;
  const buffered = planarBuffer(mine, meters + planarError, 2 * planarError);
  return {
    center: projection.center,
    rings: buffered.map((path) => {
      const ring = new Float64Array(2 * path.length);
      path.forEach(({ x, y }, i) => ring.set([x, y], 2 * i));
      return ring;
    }),
  };
}

/** Puts together a buffer's shares (see BufferPartRequest). */
export interface BufferMergeRequest {
  kind: "bufferMerge";
  parts: BufferPart[];
  /** Keeps the buffer in the worker under this key (see keepGeometry). */
  keep?: string;
}

export function calculateBufferMerge({ parts, keep }: BufferMergeRequest): Feature<MultiPolygon> {
  const buffer = mergedBuffer(parts);
  if (keep !== undefined) keepGeometry(keep, buffer);
  return buffer;
}

function mergedBuffer(parts: BufferPart[]): Feature<MultiPolygon> {
  const whole = parts.find((part) => "whole" in part);
  if (whole) return whole.whole;
  const shares = parts.filter((part) => "rings" in part);
  if (!shares.length) return turf.multiPolygon([]);
  const toPaths = (rings: Float64Array[]): Paths64 =>
    rings.map((ring) => {
      const path: Path64 = [];
      for (let i = 0; i < ring.length; i += 2) path.push({ x: ring[i], y: ring[i + 1] });
      return path;
    });
  const buffered = unionAll(shares.map((share) => toPaths(share.rings)));
  return turf.multiPolygon(unprojected(buffered, azimuthalEquidistant(shares[0].center)));
}
