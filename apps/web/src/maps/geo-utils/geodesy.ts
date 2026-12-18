import { Geodesic } from "geographiclib-geodesic";
import type { Geometry, Position } from "geojson";

// Geodesics on the WGS84 ellipsoid, solved to within nanometres by
// GeographicLib (Karney's algorithms). Positions are GeoJSON's [lng, lat].

const { WGS84 } = Geodesic;
const DEGREE = Math.PI / 180;
const DISTANCE_AND_AZIMUTH = Geodesic.DISTANCE | Geodesic.AZIMUTH;
// Longitudes carry on from the start's instead of wrapping at ±180°, so
// shapes across the antimeridian come out in one piece.
const POSITION = Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.LONG_UNROLL;

// The ellipsoid's shortest and longest radii of curvature: north-south at
// the equator, and anywhere at the poles.
export const MIN_RADIUS = 6335439;
const MAX_RADIUS = 6399594;
const EQUATORIAL_RADIUS = 6378137;
const FLATTENING = 1 / 298.257223563;
const ECCENTRICITY_SQUARED = FLATTENING * (2 - FLATTENING);
const SPHERE_RADIUS = 6371008.8;

/** The geodesic distance in meters between two positions. */
export function geodesicDistance([lng1, lat1]: Position, [lng2, lat2]: Position): number {
  return WGS84.Inverse(lat1, lng1, lat2, lng2, Geodesic.DISTANCE).s12!;
}

export interface Projection {
  /** Meters east and north of the centre. */
  forward(position: Position): [number, number];
  reverse(x: number, y: number): [number, number];
}

/**
 * The azimuthal equidistant projection on the WGS84 ellipsoid centred on
 * `[lng, lat]`: a position is the geodesic's length from the centre, in the
 * geodesic's direction there.
 */
export function azimuthalEquidistant([lng, lat]: Position): Projection {
  return {
    forward([lng2, lat2]) {
      const { s12, azi1 } = WGS84.Inverse(lat, lng, lat2, lng2, DISTANCE_AND_AZIMUTH);
      const azimuth = azi1! * DEGREE;
      return [s12! * Math.sin(azimuth), s12! * Math.cos(azimuth)];
    },
    reverse(x, y) {
      const azimuth = Math.atan2(x, y) / DEGREE;
      const { lat2, lon2 } = WGS84.Direct(lat, lng, azimuth, Math.hypot(x, y), POSITION);
      return [lon2!, lat2!];
    },
  };
}

/**
 * The line with every edge longer than `maxSegment` meters split into equal
 * pieces along the straight line in latitude and longitude it is drawn as,
 * which is what distances are measured to (see distanceToGeometries).
 */
export function densifyDrawn(line: Position[], maxSegment: number): Position[] {
  if (line.length < 2) return line;
  const out: Position[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [lng1, lat1] = line[i - 1];
    const [lng2, lat2] = line[i];
    // Never shorter than the edge, so no piece is longer than `maxSegment`.
    const cos = Math.cos(Math.min(Math.abs(lat1), Math.abs(lat2)) * DEGREE);
    const length = Math.hypot(lat2 - lat1, (lng2 - lng1) * cos) * DEGREE * MAX_RADIUS;
    const pieces = Math.ceil(length / maxSegment);
    for (let piece = 1; piece < pieces; piece++) {
      const t = piece / pieces;
      out.push([lng1 + (lng2 - lng1) * t, lat1 + (lat2 - lat1) * t]);
    }
    out.push(line[i]);
  }
  return out;
}

/** Geometries as lines (a point is a line of one vertex) and polygons' rings. */
export interface Shapes {
  lines: Position[][];
  polygons: Position[][][];
}

export function shapesOf(geometries: Geometry[]): Shapes {
  const shapes: Shapes = { lines: [], polygons: [] };
  const add = (geometry: Geometry) => {
    switch (geometry.type) {
      case "Point":
        shapes.lines.push([geometry.coordinates]);
        break;
      case "MultiPoint":
        for (const point of geometry.coordinates) shapes.lines.push([point]);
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

/** Whether the point is inside the ring, as drawn in latitude and longitude. */
function insideRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * At most the geodesic distance from the point to the edge. The edge, drawn
 * straight in latitude and longitude, stays inside its box; and on the
 * ellipsoid every path is at least MIN_RADIUS times as long as on a unit
 * sphere with the same latitudes and longitudes.
 */
function lowerBound([lng, lat]: Position, cosLat: number, start: Position, end: Position): number {
  const south = Math.min(start[1], end[1]);
  const north = Math.max(start[1], end[1]);
  const west = Math.min(start[0], end[0]);
  const span = Math.max(start[0], end[0]) - west;
  const dLat = Math.max(0, south - lat, lat - north) * DEGREE;
  // How far east of the box's west side the point is, all the way round.
  const east = (((lng - west) % 360) + 360) % 360;
  const dLng = east <= span ? 0 : Math.min(east - span, 360 - east) * DEGREE;
  const cosBox = Math.cos(Math.max(Math.abs(south), Math.abs(north)) * DEGREE);
  const haversine = Math.sin(dLat / 2) ** 2 + cosLat * cosBox * Math.sin(dLng / 2) ** 2;
  // Allowing for rounding
  return 2 * Math.asin(Math.sqrt(Math.min(1, haversine))) * MIN_RADIUS * (1 - 1e-9) - 1e-6;
}

/**
 * The geodesic distance in meters from `point` to the nearest point of the
 * edge from `start` to `end`, drawn straight in latitude and longitude. It
 * walks the edge to where the geodesic from the point meets it square, each
 * step as far as a sphere puts the foot of that perpendicular: a few steps
 * reach it to well under a millimetre.
 */
function edgeDistance(point: Position, start: Position, end: Position): number {
  const [lng, lat] = point;
  const [startLng, startLat] = start;
  const dLng = end[0] - startLng;
  const dLat = end[1] - startLat;
  // Start where the point's perpendicular meets the edge on a flat map.
  const cos = Math.cos(lat * DEGREE);
  const squared = (dLng * cos) ** 2 + dLat ** 2;
  let t =
    squared > 0
      ? Math.min(
          1,
          Math.max(0, ((lng - startLng) * dLng * cos * cos + (lat - startLat) * dLat) / squared),
        )
      : 0;
  let nearest = Infinity;
  for (let step = 0; step < 50; step++) {
    const footLat = startLat + t * dLat;
    const { s12, azi2 } = WGS84.Inverse(
      lat,
      lng,
      footLat,
      startLng + t * dLng,
      DISTANCE_AND_AZIMUTH,
    );
    const distance = s12!;
    nearest = Math.min(nearest, distance);
    if (distance === 0) break;
    // The edge's direction there, in meters east and north per unit of t.
    const sinLat = Math.sin(footLat * DEGREE);
    const w = 1 - ECCENTRICITY_SQUARED * sinLat * sinLat;
    const primeVertical = EQUATORIAL_RADIUS / Math.sqrt(w);
    const east = dLng * DEGREE * primeVertical * Math.cos(footLat * DEGREE);
    const north = dLat * DEGREE * ((primeVertical * (1 - ECCENTRICITY_SQUARED)) / w);
    const speed = Math.hypot(east, north);
    if (speed === 0) break;
    // How much of the edge's direction leads away from the point: the right
    // spherical triangle with the distance as hypotenuse puts the foot that
    // far back.
    const away = (east * Math.sin(azi2! * DEGREE) + north * Math.cos(azi2! * DEGREE)) / speed;
    const sigma = distance / SPHERE_RADIUS;
    const back = Math.atan2(Math.sin(sigma) * away, Math.cos(sigma)) * SPHERE_RADIUS;
    const next = Math.min(1, Math.max(0, t - back / speed));
    if (Math.abs(next - t) * speed < 1e-5) break;
    t = next;
  }
  return nearest;
}

/**
 * The geodesic distance in meters from `point` to the nearest of the
 * geometries, or 0 inside a polygon, as ArcGIS's geodeticDistanceOperator
 * measured it: edges, and what is inside a polygon, are straight in
 * latitude and longitude. Only the edges whose lower bound beats the
 * nearest measured so far are measured on the ellipsoid.
 */
export function distanceToGeometries(geometries: Geometry[], point: Position): number {
  const { lines, polygons } = shapesOf(geometries);
  for (const [outer, ...holes] of polygons) {
    if (!outer) continue;
    if (insideRing(point, outer) && !holes.some((hole) => insideRing(point, hole))) return 0;
    lines.push(outer, ...holes);
  }
  // A point is an edge from itself to itself.
  const eachEdge = (visit: (start: Position, end: Position) => void) => {
    for (const line of lines) {
      if (line.length === 1) visit(line[0], line[0]);
      for (let i = 1; i < line.length; i++) visit(line[i - 1], line[i]);
    }
  };
  const cosLat = Math.cos(point[1] * DEGREE);
  const lows: number[] = [];
  let best: [Position, Position] | undefined;
  let bestLow = Infinity;
  eachEdge((start, end) => {
    const low = lowerBound(point, cosLat, start, end);
    lows.push(low);
    if (low < bestLow) [best, bestLow] = [[start, end], low];
  });
  if (!best) return Infinity;
  let nearest = edgeDistance(point, ...best);
  let index = 0;
  eachEdge((start, end) => {
    if (lows[index++] < nearest) nearest = Math.min(nearest, edgeDistance(point, start, end));
  });
  return nearest;
}
