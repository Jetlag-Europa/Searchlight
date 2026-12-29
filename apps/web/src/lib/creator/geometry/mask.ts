import type {
  Bounds,
  LineStringGeometry,
  MultiLineStringGeometry,
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { cleanPolygon } from "@/lib/creator/playArea";
import { polygonUnion } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

export function unionMaskFeatures(
  features: PlayAreaFeatureCollection["features"],
): PlayAreaFeatureCollection["features"] {
  if (features.length <= 1) return features;
  try {
    const merged = polygonUnion(features.map((f) => f.geometry));
    if (merged) {
      const rounded = cleanPolygon(merged.geometry);
      if (rounded) {
        return [
          {
            type: "Feature",
            properties: features[0].properties ?? null,
            geometry: rounded,
          },
        ];
      }
    }
  } catch {
    // Fall back to keeping individual features if union fails on invalid rings.
  }
  return features;
}

/** Remembers what takes long to work out for a play area, by one number it depends on. */
export function rememberPerArea<T>(
  build: (area: PlayAreaFeatureCollection, by: number) => T,
): typeof build {
  const known = new WeakMap<PlayAreaFeatureCollection, Map<number, T>>();
  return (area, by) => {
    let results = known.get(area);
    if (!results) known.set(area, (results = new Map()));
    let result = results.get(by);
    if (result === undefined) results.set(by, (result = build(area, by)));
    return result;
  };
}

/**
 * Returns `playArea` expanded by `bufferKm` kilometers when `bufferKm > 0`,
 * or `playArea` itself when `bufferKm <= 0`. Unions multi-feature masks so
 * overlapping buffered polygons never produce overlapping outputs or
 * double-counted areas.
 */
export const buildPlayAreaMask = (playArea: PlayAreaFeatureCollection, bufferKm = 0) =>
  playAreaMask(playArea, bufferKm);

const playAreaMask = rememberPerArea((playArea, bufferKm): PlayAreaFeatureCollection => {
  if (playArea.features.length === 0) return playArea;
  if (bufferKm <= 0) {
    if (playArea.features.length <= 1) return playArea;
    return {
      type: "FeatureCollection",
      features: unionMaskFeatures(playArea.features),
    };
  }
  const bufferedFeatures: PlayAreaFeatureCollection["features"] = [];
  for (const feat of playArea.features) {
    try {
      const buffered = turf.buffer(
        { type: "Feature", properties: {}, geometry: feat.geometry },
        bufferKm,
        { units: "kilometers", steps: 4 },
      );
      if (
        buffered?.geometry &&
        (buffered.geometry.type === "Polygon" || buffered.geometry.type === "MultiPolygon")
      ) {
        const rounded = cleanPolygon(buffered.geometry);
        if (rounded) {
          bufferedFeatures.push({
            type: "Feature",
            properties: feat.properties ?? null,
            geometry: rounded,
          });
        }
      }
    } catch {
      bufferedFeatures.push(feat);
    }
  }
  return bufferedFeatures.length > 0
    ? { type: "FeatureCollection", features: unionMaskFeatures(bufferedFeatures) }
    : playArea;
});

export interface MaskEdge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

interface MaskFeatureEntry {
  feature: {
    type: "Feature";
    properties: Record<string, never>;
    geometry: PolygonGeometry | MultiPolygonGeometry;
  };
  bbox: Bounds;
  area: number;
}

const MASK_GRID_SIZE = 32;

interface PlayAreaMaskIndex {
  bbox: Bounds;
  totalArea: number;
  features: MaskFeatureEntry[];
  edges: MaskEdge[];
  grid: number[][];
  cellW: number;
  cellH: number;
  edgeStamp: Uint32Array;
  stampCounter: number;
}

const maskIndexCache = new WeakMap<PlayAreaFeatureCollection, PlayAreaMaskIndex>();

export function computeCoordsBbox(coords: readonly Position[]): Bounds {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of coords) {
    if (lng < minLng) minLng = lng;
    if (lat < minLat) minLat = lat;
    if (lng > maxLng) maxLng = lng;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLng, minLat, maxLng, maxLat];
}

export function computeGeomBbox(
  geom: PolygonGeometry | MultiPolygonGeometry | LineStringGeometry | MultiLineStringGeometry,
): Bounds {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  const visit = (ring: readonly Position[]) => {
    for (const [lng, lat] of ring) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
  };
  if (geom.type === "LineString") visit(geom.coordinates);
  else if (geom.type === "MultiLineString") geom.coordinates.forEach(visit);
  else if (geom.type === "Polygon") geom.coordinates.forEach(visit);
  else geom.coordinates.forEach((p) => p.forEach(visit));
  return [minLng, minLat, maxLng, maxLat];
}

export function bboxesOverlap(a: Bounds, b: Bounds): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

export function getMaskIndex(mask: PlayAreaFeatureCollection): PlayAreaMaskIndex {
  const cached = maskIndexCache.get(mask);
  if (cached) return cached;

  const normalizedFeatures = unionMaskFeatures(mask.features);
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  let totalArea = 0;
  const features: MaskFeatureEntry[] = [];
  const edges: MaskEdge[] = [];

  for (const pa of normalizedFeatures) {
    const geom = pa.geometry;
    const feature = {
      type: "Feature" as const,
      properties: {} as Record<string, never>,
      geometry: geom,
    };
    const bbox = computeGeomBbox(geom);
    if (bbox[0] < minLng) minLng = bbox[0];
    if (bbox[1] < minLat) minLat = bbox[1];
    if (bbox[2] > maxLng) maxLng = bbox[2];
    if (bbox[3] > maxLat) maxLat = bbox[3];

    let area = 0;
    try {
      area = turf.area(feature);
    } catch {
      area = 0;
    }
    totalArea += area;
    features.push({ feature, bbox, area });

    const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.coordinates;
    for (const poly of polys) {
      for (const ring of poly) {
        for (let i = 0; i < ring.length - 1; i++) {
          const ax = ring[i][0];
          const ay = ring[i][1];
          const bx = ring[i + 1][0];
          const by = ring[i + 1][1];
          if (ax === bx && ay === by) continue;
          edges.push({
            ax,
            ay,
            bx,
            by,
            minX: ax < bx ? ax : bx,
            minY: ay < by ? ay : by,
            maxX: ax > bx ? ax : bx,
            maxY: ay > by ? ay : by,
          });
        }
      }
    }
  }

  const spanX = Math.max(1e-9, maxLng - minLng);
  const spanY = Math.max(1e-9, maxLat - minLat);
  const cellW = spanX / MASK_GRID_SIZE;
  const cellH = spanY / MASK_GRID_SIZE;
  const grid: number[][] = Array.from({ length: MASK_GRID_SIZE * MASK_GRID_SIZE }, () => []);

  for (let ei = 0; ei < edges.length; ei++) {
    const e = edges[ei];
    const x0 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((e.minX - minLng) / cellW)));
    const x1 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((e.maxX - minLng) / cellW)));
    const y0 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((e.minY - minLat) / cellH)));
    const y1 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((e.maxY - minLat) / cellH)));
    for (let cy = y0; cy <= y1; cy++) {
      const rowOff = cy * MASK_GRID_SIZE;
      for (let cx = x0; cx <= x1; cx++) {
        grid[rowOff + cx].push(ei);
      }
    }
  }

  const index: PlayAreaMaskIndex = {
    bbox: [minLng, minLat, maxLng, maxLat],
    totalArea,
    features,
    edges,
    grid,
    cellW,
    cellH,
    edgeStamp: new Uint32Array(edges.length),
    stampCounter: 0,
  };
  maskIndexCache.set(mask, index);
  return index;
}

export function queryMaskEdges(
  idx: PlayAreaMaskIndex,
  minX: number,
  minY: number,
  maxX: number,
  maxY: number,
): number[] {
  const [bMinX, bMinY, bMaxX, bMaxY] = idx.bbox;
  if (maxX < bMinX || minX > bMaxX || maxY < bMinY || minY > bMaxY) return [];
  const x0 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((minX - bMinX) / idx.cellW)));
  const x1 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((maxX - bMinX) / idx.cellW)));
  const y0 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((minY - bMinY) / idx.cellH)));
  const y1 = Math.max(0, Math.min(MASK_GRID_SIZE - 1, Math.floor((maxY - bMinY) / idx.cellH)));

  let stamp = ++idx.stampCounter;
  if (stamp >= 0xffff_fffe) {
    idx.edgeStamp.fill(0);
    idx.stampCounter = 1;
    stamp = 1;
  }

  const hits: number[] = [];
  for (let cy = y0; cy <= y1; cy++) {
    const rowOff = cy * MASK_GRID_SIZE;
    for (let cx = x0; cx <= x1; cx++) {
      const bucket = idx.grid[rowOff + cx];
      for (let i = 0; i < bucket.length; i++) {
        const ei = bucket[i];
        if (idx.edgeStamp[ei] === stamp) continue;
        idx.edgeStamp[ei] = stamp;
        const e = idx.edges[ei];
        if (e.minX <= maxX && e.maxX >= minX && e.minY <= maxY && e.maxY >= minY) {
          hits.push(ei);
        }
      }
    }
  }
  return hits;
}

/** Fast point-in-mask check for clipping POIs to the play area (+ margin). */
export function pointInPlayAreaMask(
  lng: number,
  lat: number,
  mask: PlayAreaFeatureCollection,
): boolean {
  if (mask.features.length === 0) return true;
  const idx = getMaskIndex(mask);
  if (lng < idx.bbox[0] || lng > idx.bbox[2] || lat < idx.bbox[1] || lat > idx.bbox[3]) {
    return false;
  }
  return idx.features.some(({ feature }) => pointInArea([lng, lat], feature.geometry));
}
