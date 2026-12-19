import { Geodesic } from "geographiclib-geodesic";
import type { Geometry, Position } from "geojson";

const { WGS84 } = Geodesic;
const DEGREE = Math.PI / 180;
const DISTANCE_AND_AZIMUTH = Geodesic.DISTANCE | Geodesic.AZIMUTH;
const POSITION = Geodesic.LATITUDE | Geodesic.LONGITUDE | Geodesic.LONG_UNROLL;

export const MIN_RADIUS = 6335439;
const MAX_RADIUS = 6399594;
const EQUATORIAL_RADIUS = 6378137;
const FLATTENING = 1 / 298.257223563;
const ECCENTRICITY_SQUARED = FLATTENING * (2 - FLATTENING);
const SECOND_ECCENTRICITY_SQUARED = ECCENTRICITY_SQUARED / (1 - ECCENTRICITY_SQUARED);
const SPHERE_RADIUS = 6371008.8;

export function geodesicDistance([lng1, lat1]: Position, [lng2, lat2]: Position): number {
  return WGS84.Inverse(lat1, lng1, lat2, lng2, Geodesic.DISTANCE).s12!;
}

export interface Projection {
  forward(position: Position): [number, number];
  reverse(x: number, y: number): [number, number];
}

export function azimuthalEquidistant([lng, lat]: Position, approximateReverse = false): Projection {
  const absLat = Math.abs(lat);
  const useFast = approximateReverse && absLat <= 75;
  const phi0 = lat * DEGREE;
  const sin0 = Math.sin(phi0);
  const cos0 = Math.cos(phi0);
  const t = useFast ? sin0 / cos0 : 0;
  const t2 = t * t;
  const eta2 = SECOND_ECCENTRICITY_SQUARED * cos0 * cos0;
  const w = Math.sqrt(1 - ECCENTRICITY_SQUARED * sin0 * sin0);
  const invN = w / EQUATORIAL_RADIUS;
  const v2 = 1 + eta2;
  const invCos0 = useFast ? 1 / cos0 : 0;

  // 4th-order Puiseux direct geodesic series (< 1 cm error within maxFastR).
  const pV = v2;
  const pU2 = -0.5 * v2 * t;
  const pV2 = -1.5 * v2 * eta2 * t;
  const pU2V = -(v2 / 6) * (1 + 3 * t2 + eta2 - 9 * eta2 * t2);
  const pV3 = -0.5 * v2 * eta2 * (1 - t2 + eta2 - 5 * eta2 * t2);
  const pU4 = ((v2 * t) / 24) * (1 + 3 * t2 + eta2 - 9 * eta2 * t2);
  const pU2V2 = -((v2 * t) / 12) * (4 + 6 * t2 - 13 * eta2 - 9 * eta2 * t2);

  const lUV = t * invCos0;
  const lUV2 = ((1 + 3 * t2 + eta2) / 3) * invCos0;
  const lU3 = -(t2 / 3) * invCos0;
  const lUV3 = ((t * (2 + 3 * t2 + eta2)) / 3) * invCos0;
  const lU3V = -((t * (1 + 3 * t2 + eta2)) / 3) * invCos0;

  const maxFastR = useFast ? 115_000 * Math.min(1, cos0 / 0.65) : 0;
  const maxFastR2 = maxFastR * maxFastR;

  return {
    forward([lng2, lat2]) {
      const { s12, azi1 } = WGS84.Inverse(lat, lng, lat2, lng2, DISTANCE_AND_AZIMUTH);
      const azimuth = azi1! * DEGREE;
      return [s12! * Math.sin(azimuth), s12! * Math.cos(azimuth)];
    },
    reverse(x, y) {
      if (useFast && x * x + y * y <= maxFastR2) {
        const u = x * invN;
        const v = y * invN;
        const u2 = u * u;
        const v2_ = v * v;
        const dphi =
          pV * v +
          pU2 * u2 +
          pV2 * v2_ +
          pU2V * u2 * v +
          pV3 * v2_ * v +
          pU4 * u2 * u2 +
          pU2V2 * u2 * v2_;
        const dlam =
          invCos0 * u +
          lUV * u * v +
          lUV2 * u * v2_ +
          lU3 * u2 * u +
          lUV3 * u * v2_ * v +
          lU3V * u2 * u * v;
        return [lng + dlam / DEGREE, lat + dphi / DEGREE];
      }
      const azimuth = Math.atan2(x, y) / DEGREE;
      const { lat2, lon2 } = WGS84.Direct(lat, lng, azimuth, Math.hypot(x, y), POSITION);
      return [lon2!, lat2!];
    },
  };
}

export function densifyDrawn(line: Position[], maxSegment: number): Position[] {
  if (line.length < 2) return line;
  const out: Position[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [lng1, lat1] = line[i - 1];
    const [lng2, lat2] = line[i];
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

const ringBoundsCache = new WeakMap<Position[], [number, number, number, number]>();

function ringBounds(ring: Position[]): [number, number, number, number] {
  const cached = ringBoundsCache.get(ring);
  if (cached) return cached;
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const [x, y] = ring[i];
    if (x < west) west = x;
    if (x > east) east = x;
    if (y < south) south = y;
    if (y > north) north = y;
  }
  const bounds: [number, number, number, number] = [west, south, east, north];
  if (ring.length > 1) ringBoundsCache.set(ring, bounds);
  return bounds;
}

function insideRing([x, y]: Position, ring: Position[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function boxLowerBound(
  lng: number,
  lat: number,
  cosLat: number,
  west: number,
  south: number,
  east: number,
  north: number,
): number {
  const span = east - west;
  const dLat = Math.max(0, south - lat, lat - north) * DEGREE;
  const eastOf = (((lng - west) % 360) + 360) % 360;
  const dLng = eastOf <= span ? 0 : Math.min(eastOf - span, 360 - eastOf) * DEGREE;
  if (dLat === 0 && dLng === 0) return 0;
  const cosBox = Math.cos(Math.max(Math.abs(south), Math.abs(north)) * DEGREE);
  const sinDLat = Math.sin(dLat * 0.5);
  const sinDLng = Math.sin(dLng * 0.5);
  const haversine = sinDLat * sinDLat + cosLat * cosBox * sinDLng * sinDLng;
  return 2 * Math.asin(Math.sqrt(Math.min(1, haversine))) * MIN_RADIUS * (1 - 1e-9) - 1e-6;
}

function edgeDistance(point: Position, start: Position, end: Position): number {
  const [lng, lat] = point;
  const [startLng, startLat] = start;
  const dLng = end[0] - startLng;
  const dLat = end[1] - startLat;
  const cos = Math.cos(lat * DEGREE);
  const squared = (dLng * cos) ** 2 + dLat ** 2;
  const relLng = ((((lng - startLng) % 360) + 540) % 360) - 180;
  let t =
    squared > 0
      ? Math.min(1, Math.max(0, (relLng * dLng * cos * cos + (lat - startLat) * dLat) / squared))
      : 0;
  const wraps = Math.abs(lng - startLng) > 180 || Math.abs(lng - end[0]) > 180;
  let nearest = wraps
    ? Math.min(geodesicDistance(point, start), geodesicDistance(point, end))
    : Infinity;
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
    const sinLat = Math.sin(footLat * DEGREE);
    const w = 1 - ECCENTRICITY_SQUARED * sinLat * sinLat;
    const primeVertical = EQUATORIAL_RADIUS / Math.sqrt(w);
    const east = dLng * DEGREE * primeVertical * Math.cos(footLat * DEGREE);
    const north = dLat * DEGREE * ((primeVertical * (1 - ECCENTRICITY_SQUARED)) / w);
    const speed = Math.hypot(east, north);
    if (speed === 0) break;
    const away = (east * Math.sin(azi2! * DEGREE) + north * Math.cos(azi2! * DEGREE)) / speed;
    const sigma = distance / SPHERE_RADIUS;
    const back = Math.atan2(Math.sin(sigma) * away, Math.cos(sigma)) * SPHERE_RADIUS;
    const next = Math.min(1, Math.max(0, t - back / speed));
    if (Math.abs(next - t) * speed < 1e-5) break;
    t = next;
  }
  return nearest;
}

export function distanceToGeometries(geometries: Geometry[], point: Position): number {
  const { lines, polygons } = shapesOf(geometries);
  const [lng, lat] = point;
  for (const [outer, ...holes] of polygons) {
    if (!outer) continue;
    const [w, s, e, n] = ringBounds(outer);
    if (
      lng >= w &&
      lng <= e &&
      lat >= s &&
      lat <= n &&
      insideRing(point, outer) &&
      !holes.some((hole) => {
        const [hw, hs, he, hn] = ringBounds(hole);
        return lng >= hw && lng <= he && lat >= hs && lat <= hn && insideRing(point, hole);
      })
    ) {
      return 0;
    }
    lines.push(outer, ...holes);
  }
  if (!lines.length) return Infinity;

  const cosLat = Math.cos(lat * DEGREE);
  const lows = new Float64Array(lines.length);
  let bestIndex = -1;
  let bestLow = Infinity;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.length) {
      lows[i] = Infinity;
      continue;
    }
    let low: number;
    if (line.length === 1) {
      const [px, py] = line[0];
      low = boxLowerBound(lng, lat, cosLat, px, py, px, py);
    } else {
      const [w, s, e, n] = ringBounds(line);
      low = boxLowerBound(lng, lat, cosLat, w, s, e, n);
    }
    lows[i] = low;
    if (low < bestLow) {
      bestLow = low;
      bestIndex = i;
    }
  }
  if (bestIndex < 0) return Infinity;

  let nearest = Infinity;
  const measureLine = (line: Position[]) => {
    if (line.length === 1) {
      const d = geodesicDistance(point, line[0]);
      if (d < nearest) nearest = d;
      return;
    }
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1];
      const b = line[i];
      const w = a[0] < b[0] ? a[0] : b[0];
      const e = a[0] > b[0] ? a[0] : b[0];
      const s = a[1] < b[1] ? a[1] : b[1];
      const n = a[1] > b[1] ? a[1] : b[1];
      if (boxLowerBound(lng, lat, cosLat, w, s, e, n) >= nearest) continue;
      const d = edgeDistance(point, a, b);
      if (d < nearest) nearest = d;
    }
  };

  measureLine(lines[bestIndex]);
  for (let i = 0; i < lines.length; i++) {
    if (i === bestIndex || lows[i] >= nearest) continue;
    measureLine(lines[i]);
  }
  return nearest;
}
