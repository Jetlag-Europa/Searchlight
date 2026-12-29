import type {
  Bounds,
  PlayAreaFeatureCollection,
  PlayAreaGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import { round6 } from "@/lib/creator/geometry/positions";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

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

/** Fewer of the stations, or less of the land, may be out of view. */
const MOST_IN_VIEW = 0.95;

/**
 * What to show of a play area: all of it, but for small islands that would push the part with
 * the stations to a corner, such as Kinmen on a map of Taiwan.
 */
export function boundsToShow(
  playArea: PlayAreaFeatureCollection,
  stations: readonly { lng: number; lat: number; enabled: boolean }[] = [],
): Bounds | null {
  const whole = tryPlayAreaBounds(playArea);
  const polygons = playArea.features.flatMap(({ geometry: g }) =>
    g.type === "Polygon" ? [g.coordinates] : g.coordinates,
  );
  if (!whole || polygons.length < 2) return whole;
  const zones = stations.filter((s) => s.enabled);
  const parts = polygons
    .map((coordinates) => {
      const shape = { type: "Polygon" as const, coordinates };
      const inside = zones.filter((s) => pointInArea([s.lng, s.lat], shape)).length;
      return { box: turf.bbox(shape), weight: zones.length ? inside : turf.area(shape) };
    })
    .sort((a, b) => b.weight - a.weight);
  const enough = MOST_IN_VIEW * parts.reduce((sum, p) => sum + p.weight, 0);
  let shown = 0;
  const main = turf.bbox(
    turf.featureCollection(
      parts.flatMap(({ box, weight }) => {
        if (shown >= enough) return [];
        shown += weight;
        return [turf.bboxPolygon(box)];
      }),
    ),
  ) as Bounds;
  const areaOf = (box: Bounds) => turf.area(turf.bboxPolygon(box));
  return areaOf(whole) > 2 * areaOf(main) ? main : whole;
}

/**
 * The play area without the islands that `boundsToShow` leaves out and that have no station;
 * null when there are none.
 */
export function withoutFarIslands(
  playArea: PlayAreaFeatureCollection,
  stations: readonly { lng: number; lat: number; enabled: boolean }[],
): PlayAreaFeatureCollection | null {
  const shown = boundsToShow(playArea, stations);
  const whole = tryPlayAreaBounds(playArea);
  if (!shown || !whole || shown.every((side, i) => side === whole[i])) return null;
  const zones = stations.filter((s) => s.enabled);
  const [west, south, east, north] = shown;
  const isKept = (coordinates: Position[][]) => {
    const shape = { type: "Polygon" as const, coordinates };
    const [w, s, e, n] = turf.bbox(shape);
    const isNear = w < east && e > west && s < north && n > south;
    return isNear || zones.some((z) => pointInArea([z.lng, z.lat], shape));
  };
  const features = playArea.features.flatMap((feature) => {
    const { geometry: g } = feature;
    const kept = (g.type === "Polygon" ? [g.coordinates] : g.coordinates).filter(isKept);
    if (kept.length === 0) return [];
    return [{ ...feature, geometry: { type: "MultiPolygon" as const, coordinates: kept } }];
  });
  return features.length > 0 ? { ...playArea, features } : null;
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
