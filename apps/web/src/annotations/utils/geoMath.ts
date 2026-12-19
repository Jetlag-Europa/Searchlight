import type * as L from "leaflet";

const EARTH_CIRCUMFERENCE_M = 40075016.686;
const METERS_PER_DEG_LAT = 111_320;

// Web-Mercator scale at the given latitude/zoom: meters per CSS pixel.
function metersPerPixel(map: L.Map, lat: number): number {
  const zoom = map.getZoom();
  return (EARTH_CIRCUMFERENCE_M * Math.cos((lat * Math.PI) / 180)) / Math.pow(2, zoom + 8);
}

export function pixelsToMeters(map: L.Map, pixels: number, lat: number): number {
  return pixels * metersPerPixel(map, lat);
}

export function metersToPixels(map: L.Map, meters: number, lat: number): number {
  const mpp = metersPerPixel(map, lat);
  if (mpp === 0) return 0;
  return meters / mpp;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Lightly simplifies a freehand stroke using iterative Ramer-Douglas-Peucker
 * in local meters and rounds coordinates to 6 decimals (~0.11 m).
 *
 * High-refresh stylus/trackpad input (`getCoalescedEvents` at 120–240 Hz)
 * otherwise emits hundreds of nearly-collinear points with 15-decimal floats
 * that are re-sent over REST and uncompressed SSE.
 */
export function simplifyStrokeCoordinates(
  coords: readonly [number, number][],
  toleranceMeters: number,
): [number, number][] {
  if (coords.length <= 2 || toleranceMeters <= 0) {
    return coords.map(([lng, lat]) => [round6(lng), round6(lat)]);
  }

  const midLat = coords[Math.floor(coords.length / 2)][1];
  const cosLat = Math.max(Math.cos((midLat * Math.PI) / 180), 1e-6);
  const scaleX = METERS_PER_DEG_LAT * cosLat;
  const tolSq = toleranceMeters * toleranceMeters;

  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;

  const stack: [number, number][] = [[0, coords.length - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;

    const ax = coords[start][0] * scaleX;
    const ay = coords[start][1] * METERS_PER_DEG_LAT;
    const bx = coords[end][0] * scaleX;
    const by = coords[end][1] * METERS_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    let maxDistSq = -1;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const px = coords[i][0] * scaleX;
      const py = coords[i][1] * METERS_PER_DEG_LAT;
      let distSq: number;
      if (lenSq === 0) {
        const ex = px - ax;
        const ey = py - ay;
        distSq = ex * ex + ey * ey;
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const ex = px - (ax + t * dx);
        const ey = py - (ay + t * dy);
        distSq = ex * ex + ey * ey;
      }
      if (distSq > maxDistSq) {
        maxDistSq = distSq;
        maxIdx = i;
      }
    }

    if (maxDistSq > tolSq && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: [number, number][] = [];
  for (let i = 0; i < coords.length; i++) {
    if (keep[i]) {
      const pt: [number, number] = [round6(coords[i][0]), round6(coords[i][1])];
      const prev = out[out.length - 1];
      if (!prev || prev[0] !== pt[0] || prev[1] !== pt[1]) {
        out.push(pt);
      }
    }
  }
  return out.length > 0 ? out : [[round6(coords[0][0]), round6(coords[0][1])]];
}
