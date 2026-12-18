import { Geodesic } from "geographiclib-geodesic";
import type { Geometry, Position } from "geojson";

// Geodesics on the WGS84 ellipsoid, solved to within nanometres by
// GeographicLib (Karney's algorithms). Positions are GeoJSON's [lng, lat].

const { WGS84 } = Geodesic;
const DEGREE = Math.PI / 180;
// Longitudes from Direct and Position carry on from the start's instead of
// wrapping at ±180°, so shapes across the antimeridian come out in one piece.
const POSITION = Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.LONG_UNROLL;
const DISTANCE = Geodesic.DISTANCE;
const DISTANCE_AND_AZIMUTH = Geodesic.DISTANCE | Geodesic.AZIMUTH;
const LINE_CAPS = POSITION | Geodesic.AZIMUTH | Geodesic.DISTANCE_IN;

/** The geodesic distance in meters between two positions. */
export function geodesicDistance([lng1, lat1]: Position, [lng2, lat2]: Position): number {
  return WGS84.Inverse(lat1, lng1, lat2, lng2, DISTANCE).s12!;
}

/** The point `distance` meters from `[lng, lat]` at `azimuth` degrees from north. */
export function geodesicDestination(
  [lng, lat]: Position,
  azimuth: number,
  distance: number,
): [number, number] {
  const { lat2, lon2 } = WGS84.Direct(lat, lng, azimuth, distance, POSITION);
  return [lon2!, lat2!];
}

export interface Projection {
  /** Where it is centred, as [lng, lat]. */
  center: [number, number];
  /** Meters east and north of the centre. */
  forward(position: Position): [number, number];
  reverse(x: number, y: number): [number, number];
}

/**
 * The azimuthal equidistant projection on the WGS84 ellipsoid centred on
 * `[lng, lat]`, exact as GeographicLib's: a position is the geodesic's
 * length from the centre in the geodesic's direction there.
 */
export function azimuthalEquidistant([lng, lat]: Position): Projection {
  return {
    center: [lng, lat],
    forward([lng2, lat2]) {
      const { s12, azi1 } = WGS84.Inverse(lat, lng, lat2, lng2, DISTANCE_AND_AZIMUTH);
      const azimuth = azi1! * DEGREE;
      return [s12! * Math.sin(azimuth), s12! * Math.cos(azimuth)];
    },
    reverse(x, y) {
      const { lat2, lon2 } = WGS84.Direct(
        lat,
        lng,
        Math.atan2(x, y) / DEGREE,
        Math.hypot(x, y),
        POSITION,
      );
      return [lon2!, lat2!];
    },
  };
}

// The shortest and longest radii of curvature on the ellipsoid: north-south
// at the equator, and anywhere at the poles.
const MIN_RADIUS = 6335439;
const MAX_RADIUS = 6399594;

/**
 * The line with every edge longer than `maxSegment` meters split into equal
 * pieces along the straight line in latitude and longitude it is drawn as:
 * GeoJSON's edges, which distances are measured to (see
 * distanceToGeometries). On a long edge that line strays from the geodesic
 * between the same ends, by L² tan φ / 8R: 8 m on a 20 km edge at 46°.
 */
export function densifyDrawn(line: Position[], maxSegment: number): Position[] {
  if (line.length < 2) return line;
  const out: Position[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [lng1, lat1] = line[i - 1];
    const [lng2, lat2] = line[i];
    // Never shorter than the edge, so no piece is longer than `maxSegment`.
    const length =
      Math.hypot(
        lat2 - lat1,
        (lng2 - lng1) * Math.cos(Math.min(Math.abs(lat1), Math.abs(lat2)) * DEGREE),
      ) *
      DEGREE *
      MAX_RADIUS;
    const pieces = Math.ceil(length / maxSegment);
    for (let piece = 1; piece < pieces; piece++) {
      const t = piece / pieces;
      out.push([lng1 + (lng2 - lng1) * t, lat1 + (lat2 - lat1) * t]);
    }
    out.push(line[i]);
  }
  return out;
}

/**
 * The line with every edge longer than `maxSegment` meters split into equal
 * pieces along its geodesic.
 */
export function densify(line: Position[], maxSegment: number): Position[] {
  if (line.length < 2) return line;
  const out: Position[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [lng1, lat1] = line[i - 1];
    const [lng2, lat2] = line[i];
    // No edge is longer than this, so short ones skip the geodesic.
    const roughLength =
      Math.hypot(lat2 - lat1, (lng2 - lng1) * Math.cos(((lat1 + lat2) / 2) * DEGREE)) *
      DEGREE *
      MAX_RADIUS;
    if (roughLength * 1.01 > maxSegment) {
      const geodesic = WGS84.InverseLine(lat1, lng1, lat2, lng2, LINE_CAPS);
      const pieces = Math.ceil(geodesic.s13 / maxSegment);
      for (let piece = 1; piece < pieces; piece++) {
        const { lat2: lat, lon2: lng } = geodesic.Position(
          (geodesic.s13 * piece) / pieces,
          POSITION,
        );
        out.push([lng, lat]);
      }
    }
    out.push(line[i]);
  }
  return out;
}

/**
 * A closed, counterclockwise ring of `vertices` points `radius` meters from
 * the centre.
 */
export function geodesicCircle(center: Position, radius: number, vertices: number): Position[] {
  const ring: Position[] = [];
  // Azimuths run clockwise, so count them down.
  for (let i = vertices; i > 0; i--) {
    ring.push(geodesicDestination(center, (360 * i) / vertices, radius));
  }
  ring.push([...ring[0]]);
  return ring;
}

// Measuring a distance on a sphere with the positions' own latitudes and
// longitudes misses the ellipsoid's by no more than the radii of curvature
// differ from the sphere's, so it can rule out what is too far to matter.
const SPHERE_RADIUS = 6371008.8;
const SHORT = (MIN_RADIUS / SPHERE_RADIUS) * (1 - 1e-6);
const LONG = (MAX_RADIUS / SPHERE_RADIUS) * (1 + 1e-6);
// Allows for rounding in the spherical distances, in meters.
const SLACK = 0.01;
const FLATTENING = 1 / 298.257223563;
const ECCENTRICITY_SQUARED = FLATTENING * (2 - FLATTENING);
const EQUATORIAL_RADIUS = 6378137;

type Vector = [number, number, number];

function unitVector([lng, lat]: Position): Vector {
  const cosLat = Math.cos(lat * DEGREE);
  return [cosLat * Math.cos(lng * DEGREE), cosLat * Math.sin(lng * DEGREE), Math.sin(lat * DEGREE)];
}

const dot = (a: Vector, b: Vector) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vector, b: Vector): Vector => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm = (a: Vector) => Math.hypot(a[0], a[1], a[2]);
/** The angle between two unit vectors, accurate when it is tiny. */
const angle = (a: Vector, b: Vector) => Math.atan2(norm(cross(a, b)), dot(a, b));

interface Candidate {
  /** Bounds on the geodesic distance, in meters. */
  low: number;
  high: number;
  start: Position;
  /** The edge's end, for an edge. */
  end?: Position;
  /** About how far along the edge its nearest point is, from 0 to 1. */
  along?: number;
}

/**
 * The geodesic distance in meters from `point` to the nearest point of the
 * edge from `start` to `end`. Edges run straight in latitude and longitude,
 * as they are drawn and as ArcGIS measured them. It walks the edge to where
 * the geodesic from the point meets it square, each step as far as a sphere
 * puts the foot of that perpendicular: a few steps reach it to well under a
 * millimetre.
 */
function edgeDistance(point: Position, start: Position, end: Position, along: number): number {
  const [lng, lat] = point;
  const [startLng, startLat] = start;
  const dLng = end[0] - startLng;
  const dLat = end[1] - startLat;
  let t = along;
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
    // How much of the edge's direction leads away from the point: the
    // right spherical triangle with the distance as hypotenuse puts the
    // foot that far back.
    const away = (east * Math.sin(azi2! * DEGREE) + north * Math.cos(azi2! * DEGREE)) / speed;
    const sigma = distance / SPHERE_RADIUS;
    const back = Math.atan2(Math.sin(sigma) * away, Math.cos(sigma)) * SPHERE_RADIUS;
    const next = Math.min(1, Math.max(0, t - back / speed));
    if (Math.abs(next - t) * speed < 1e-5) break;
    t = next;
  }
  return nearest;
}

/** Whether the point is inside the ring, as drawn in latitude and longitude. */
function insideRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * The geodesic distance in meters from `point` to the nearest of the
 * geometries, or 0 inside a polygon, as ArcGIS's geodeticDistanceOperator
 * measured it: edges, and what is inside a polygon, run straight in
 * latitude and longitude. Bounds measured on a sphere single out the few
 * vertices and edges that could be nearest; only those are measured on
 * the ellipsoid.
 */
export function distanceToGeometries(geometries: Geometry[], point: Position): number {
  const p = unitVector(point);
  const candidates: Candidate[] = [];
  // The least upper bound so far: nothing whose lower bound is beyond it
  // can be nearest.
  let bound = Infinity;
  const consider = (candidate: Candidate) => {
    if (candidate.low > bound) return;
    bound = Math.min(bound, candidate.high);
    candidates.push(candidate);
  };
  const addPoint = (position: Position) => {
    const meters = angle(p, unitVector(position)) * SPHERE_RADIUS;
    consider({ low: meters * SHORT - SLACK, high: meters * LONG + SLACK, start: position });
  };
  const addLine = (line: Position[]) => {
    if (line.length === 1) addPoint(line[0]);
    let b = line.length ? unitVector(line[0]) : undefined;
    for (let i = 1; i < line.length; i++) {
      const a = b!;
      b = unitVector(line[i]);
      const length = angle(a, b);
      const toStart = angle(p, a);
      const toEnd = angle(p, b);
      let nearest = Math.min(toStart, toEnd);
      let along = toStart < toEnd ? 0 : 1;
      const normal = cross(a, b);
      const normalLength = norm(normal);
      if (normalLength > 0) {
        // Off the great circle, and whether the perpendicular from the
        // point lands between the ends.
        const n: Vector = [
          normal[0] / normalLength,
          normal[1] / normalLength,
          normal[2] / normalLength,
        ];
        if (dot(cross(n, a), p) > 0 && dot(cross(b, n), p) > 0) {
          const off = Math.abs(Math.asin(Math.max(-1, Math.min(1, dot(p, n)))));
          if (off < nearest) {
            nearest = off;
            along = Math.min(
              1,
              Math.max(0, Math.acos(Math.min(1, Math.cos(toStart) / Math.cos(off))) / length),
            );
          }
        }
      }
      // The edge, straight in latitude and longitude, runs some way off
      // the great circle between its ends. It is no longer than `path`,
      // so it stays inside the ellipse with the ends as foci and `path`
      // as the sum of distances to them: within half the ellipse's minor
      // axis of the great circle, with some margin as it is on a sphere.
      const [lng1, lat1] = line[i - 1];
      const [lng2, lat2] = line[i];
      const equatorward = lat1 * lat2 <= 0 ? 0 : Math.min(Math.abs(lat1), Math.abs(lat2)) * DEGREE;
      const path = Math.hypot(
        (lat2 - lat1) * DEGREE,
        (lng2 - lng1) * DEGREE * Math.cos(equatorward),
      );
      const bow = 0.55 * Math.sqrt(Math.max(0, path * path - length * length));
      consider({
        low: Math.max(0, nearest - bow) * SPHERE_RADIUS * SHORT - SLACK,
        high: (nearest + bow) * SPHERE_RADIUS * LONG + SLACK,
        start: line[i - 1],
        end: line[i],
        along,
      });
    }
  };
  const addPolygon = (rings: Position[][]): boolean => {
    if (rings.length && insideRing(point, rings[0])) {
      if (!rings.slice(1).some((hole) => insideRing(point, hole))) return true;
    }
    for (const ring of rings) addLine(ring);
    return false;
  };
  const add = (geometry: Geometry): boolean => {
    switch (geometry.type) {
      case "Point":
        addPoint(geometry.coordinates);
        return false;
      case "MultiPoint":
        geometry.coordinates.forEach(addPoint);
        return false;
      case "LineString":
        addLine(geometry.coordinates);
        return false;
      case "MultiLineString":
        geometry.coordinates.forEach(addLine);
        return false;
      case "Polygon":
        return addPolygon(geometry.coordinates);
      case "MultiPolygon":
        return geometry.coordinates.some(addPolygon);
      case "GeometryCollection":
        return geometry.geometries.some(add);
    }
  };
  for (const geometry of geometries) {
    if (add(geometry)) return 0;
  }
  const close = candidates
    .filter((candidate) => candidate.low <= bound)
    .sort((a, b) => a.low - b.low);
  let nearest = Infinity;
  for (const candidate of close) {
    if (candidate.low > nearest) break;
    nearest = Math.min(
      nearest,
      candidate.end
        ? edgeDistance(point, candidate.start, candidate.end, candidate.along!)
        : geodesicDistance(point, candidate.start),
    );
  }
  return nearest;
}
