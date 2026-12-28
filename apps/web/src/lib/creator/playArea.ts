import type { Bounds, PlayAreaFeatureCollection, PlayAreaGeometry } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/**
 * Expands `[west, south, east, north]` by `km` in every direction, clamped to
 * valid WGS84 bounds.
 */
export function expandBoundsKm(bounds: Bounds, km: number): Bounds {
  const [west, south, east, north] = bounds;
  if (km <= 0) return [west, south, east, north];
  const midLat = ((south + north) / 2) * (Math.PI / 180);
  const latDelta = km / 111.32;
  const cosLat = Math.max(0.1, Math.cos(midLat));
  const lngDelta = km / (111.32 * cosLat);
  return [
    round6(Math.max(-180, west - lngDelta)),
    round6(Math.max(-89.9, south - latDelta)),
    round6(Math.min(180, east + lngDelta)),
    round6(Math.min(89.9, north + latDelta)),
  ];
}

/** Computes `[west, south, east, north]` of a PlayAreaFeatureCollection, or null if empty/non-finite. */
export function tryPlayAreaBounds(playArea: PlayAreaFeatureCollection): Bounds | null {
  if (!playArea.features || playArea.features.length === 0) return null;
  const [w, s, e, n] = turf.bbox({
    type: "FeatureCollection",
    features: playArea.features.map((f) => ({
      type: "Feature" as const,
      geometry: f.geometry,
      properties: f.properties ?? null,
    })),
  });
  if (!Number.isFinite(w) || !Number.isFinite(s) || !Number.isFinite(e) || !Number.isFinite(n)) {
    return null;
  }
  return [round6(w), round6(s), round6(e), round6(n)];
}

/** Computes `[west, south, east, north]` of a PlayAreaFeatureCollection. */
export function playAreaBounds(playArea: PlayAreaFeatureCollection): Bounds {
  return tryPlayAreaBounds(playArea) ?? [-180, -85, 180, 85];
}

function roundRing(coords: number[][]): [number, number][] {
  const out: [number, number][] = [];
  for (const pos of coords) {
    if (!Array.isArray(pos) || pos.length < 2) continue;
    const p: [number, number] = [round6(pos[0]), round6(pos[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) {
      out.push(p);
    }
  }
  if (out.length >= 3) {
    const first = out[0];
    const last = out[out.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      out.push([first[0], first[1]]);
    }
  }
  return out;
}

/** The shape rounded to 6 decimals, without rings that collapse. */
export function cleanPolygon(geom: Polygon | MultiPolygon): PlayAreaGeometry | null {
  if (geom.type === "Polygon") {
    const rings = geom.coordinates.map(roundRing).filter((r) => r.length >= 4);
    return rings.length > 0 ? { type: "Polygon", coordinates: rings } : null;
  }
  const polys = geom.coordinates
    .map((poly) => poly.map(roundRing).filter((r) => r.length >= 4))
    .filter((rings) => rings.length > 0);
  if (polys.length === 0) return null;
  return polys.length === 1
    ? { type: "Polygon", coordinates: polys[0] }
    : { type: "MultiPolygon", coordinates: polys };
}
