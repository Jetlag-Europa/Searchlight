import type * as L from "leaflet";

import type { StrokeFeature } from "@/annotations/types";

interface Point2D {
  x: number;
  y: number;
}

function distSqPointToSegment(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) {
    const ddx = p.x - a.x;
    const ddy = p.y - a.y;
    return ddx * ddx + ddy * ddy;
  }
  let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  const cx = a.x + t * dx;
  const cy = a.y + t * dy;
  const ex = p.x - cx;
  const ey = p.y - cy;
  return ex * ex + ey * ey;
}

export function strokeIntersectsErasePoint(
  stroke: StrokeFeature,
  map: L.Map,
  pointerPx: Point2D,
  radiusPx: number,
): boolean {
  const coords = stroke.geometry.coordinates;
  if (coords.length === 0) return false;

  // Most strokes are nowhere near, which shows without working out their
  // pixels. Those are rounded, hence the wider reach.
  const reach = radiusPx + 2;
  const northWest = map.containerPointToLatLng([pointerPx.x - reach, pointerPx.y - reach]);
  const southEast = map.containerPointToLatLng([pointerPx.x + reach, pointerPx.y + reach]);
  if (
    coords.every(([lng]) => lng < northWest.lng) ||
    coords.every(([lng]) => lng > southEast.lng) ||
    coords.every(([, lat]) => lat < southEast.lat) ||
    coords.every(([, lat]) => lat > northWest.lat)
  ) {
    return false;
  }

  const pts: Point2D[] = coords.map(([lng, lat]) => map.latLngToContainerPoint([lat, lng]));
  const radiusSq = radiusPx * radiusPx;
  if (pts.length === 1) {
    const dx = pointerPx.x - pts[0].x;
    const dy = pointerPx.y - pts[0].y;
    return dx * dx + dy * dy <= radiusSq;
  }
  for (let i = 1; i < pts.length; i++) {
    if (distSqPointToSegment(pointerPx, pts[i - 1], pts[i]) <= radiusSq) {
      return true;
    }
  }
  return false;
}
