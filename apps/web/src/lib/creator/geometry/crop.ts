import type {
  LineStringGeometry,
  MultiLineStringGeometry,
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import {
  bboxesOverlap,
  computeCoordsBbox,
  computeGeomBbox,
  getMaskIndex,
  type MaskEdge,
  pointInPlayAreaMask,
  queryMaskEdges,
  unionMaskFeatures,
} from "@/lib/creator/geometry/mask";
import { round6 } from "@/lib/creator/geometry/positions";
import { cleanPolygon } from "@/lib/creator/playArea";
import { polygonIntersect } from "@/maps/geo-utils/polygonOps";

function dedupeRoundedPath(coords: readonly Position[]): Position[] {
  const out: Position[] = [];
  for (const p of coords) {
    const rp: Position = [round6(p[0]), round6(p[1])];
    const last = out[out.length - 1];
    if (!last || last[0] !== rp[0] || last[1] !== rp[1]) {
      out.push(rp);
    }
  }
  return out;
}

function firstPolygonPoint(geom: PolygonGeometry | MultiPolygonGeometry): Position | null {
  if (geom.type === "Polygon") return geom.coordinates[0]?.[0] ?? null;
  return geom.coordinates[0]?.[0]?.[0] ?? null;
}

/**
 * Clips a polygon / multipolygon region against the allowed play-area mask.
 * - Uses the mask edge grid for an O(1) interior/exterior fast-path so country-
 *   scale municipal layers never stall intersecting interior rings.
 * - Drops border-touching neighbors and hairline slivers (< 100 m² or < 0.5%
 *   of the smaller of region/mask area), while keeping small fully-contained
 *   regions intact.
 * - Keeps regions already >= 99.9% inside untouched so internal shared borders
 *   stay topology-aligned, and crops any overhanging region down to the mask.
 */
export function cropRegionToPlayAreaMask(
  geom: PolygonGeometry | MultiPolygonGeometry,
  mask: PlayAreaFeatureCollection,
): PolygonGeometry | MultiPolygonGeometry | null {
  if (mask.features.length === 0) return geom;
  const idx = getMaskIndex(mask);
  const geomBbox = computeGeomBbox(geom);
  if (!bboxesOverlap(geomBbox, idx.bbox)) return null;

  // O(1) fast-path: if zero mask boundary edges (outer or hole) enter geomBbox,
  // geom cannot cross the mask boundary and cannot contain any part of the mask.
  // Testing a single vertex decides strictly-inside vs strictly-outside exactly.
  const nearbyMaskEdges = queryMaskEdges(idx, geomBbox[0], geomBbox[1], geomBbox[2], geomBbox[3]);
  if (nearbyMaskEdges.length === 0) {
    const sample = firstPolygonPoint(geom);
    if (!sample) return null;
    return pointInPlayAreaMask(sample[0], sample[1], mask) ? geom : null;
  }

  const regionFeat = { type: "Feature" as const, properties: {}, geometry: geom };
  let regionArea = 0;
  try {
    regionArea = turf.area(regionFeat);
  } catch {
    return null;
  }
  if (regionArea <= 0) return null;

  const clippedFeats: Array<{
    type: "Feature";
    properties: Record<string, never>;
    geometry: PolygonGeometry | MultiPolygonGeometry;
  }> = [];
  for (const { feature: maskFeat, bbox: maskBbox } of idx.features) {
    if (!bboxesOverlap(geomBbox, maskBbox)) continue;
    try {
      const inter = polygonIntersect([geom, maskFeat.geometry]);
      if (!inter) continue;
      clippedFeats.push({
        type: "Feature",
        properties: {},
        geometry: inter.geometry as PolygonGeometry | MultiPolygonGeometry,
      });
    } catch {
      // Fallback: if the intersection fails on an invalid ring, keep only if an
      // interior point of the region falls inside the mask.
      try {
        const pt = turf.pointOnFeature(regionFeat);
        if (turf.booleanPointInPolygon(pt, maskFeat.geometry)) {
          return geom;
        }
      } catch {
        // ignore
      }
    }
  }

  if (clippedFeats.length === 0) return null;

  let mergedGeom: PolygonGeometry | MultiPolygonGeometry;
  if (clippedFeats.length === 1) {
    mergedGeom = clippedFeats[0].geometry;
  } else {
    const unioned = unionMaskFeatures(clippedFeats);
    if (unioned.length === 1) {
      mergedGeom = unioned[0].geometry;
    } else {
      const polys: Position[][][] = [];
      for (const f of unioned) {
        if (f.geometry.type === "Polygon") polys.push(f.geometry.coordinates);
        else polys.push(...f.geometry.coordinates);
      }
      mergedGeom =
        polys.length === 1
          ? { type: "Polygon", coordinates: polys[0] }
          : { type: "MultiPolygon", coordinates: polys };
    }
  }

  const clipped = cleanPolygon(mergedGeom);
  if (!clipped) return null;

  let clippedArea = 0;
  try {
    clippedArea = turf.area({ type: "Feature", properties: {}, geometry: clipped });
  } catch {
    return null;
  }
  if (clippedArea <= 0) return null;

  // Already essentially completely inside the play area (including tiny valid
  // contained polygons): keep original crisp geometry untouched.
  if (clippedArea >= 0.999 * regionArea) {
    return geom;
  }

  const refArea = Math.min(regionArea, idx.totalArea > 0 ? idx.totalArea : regionArea);
  // Drop border-touching neighbors / hairline boundary jitter.
  if (clippedArea < 100 || (refArea > 0 && clippedArea / refArea < 0.005)) {
    return null;
  }

  return clipped;
}

function collectSegmentSplitParams(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  edge: MaskEdge,
  outTs: number[],
): void {
  const rx = bx - ax;
  const ry = by - ay;
  const sx = edge.bx - edge.ax;
  const sy = edge.by - edge.ay;
  const denom = rx * sy - ry * sx;
  const qpx = edge.ax - ax;
  const qpy = edge.ay - ay;

  if (Math.abs(denom) > 1e-12) {
    const t = (qpx * sy - qpy * sx) / denom;
    const u = (qpx * ry - qpy * rx) / denom;
    if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
      if (t > 1e-9 && t < 1 - 1e-9) {
        outTs.push(t);
      }
    }
    return;
  }

  // Parallel / collinear: if collinear, split at the mask edge's endpoints that
  // project onto the interior of segment [a, b].
  const rLenSq = rx * rx + ry * ry;
  if (rLenSq <= 1e-20) return;
  const cross = Math.abs(qpx * ry - qpy * rx);
  if (cross > 1e-10 * Math.sqrt(rLenSq)) return;
  const tc = (qpx * rx + qpy * ry) / rLenSq;
  const td = ((edge.bx - ax) * rx + (edge.by - ay) * ry) / rLenSq;
  if (tc > 1e-9 && tc < 1 - 1e-9) outTs.push(tc);
  if (td > 1e-9 && td < 1 - 1e-9) outTs.push(td);
}

/**
 * Crops a LineString / MultiLineString to the allowed play-area mask using
 * direct parametric 2D segment clipping against the spatial-grid-indexed mask
 * boundary edges. Handles repeated crossings at the same coordinate, collinear
 * border-following lines exiting the mask, holes, and country-scale layers
 * without per-way RBush rebuilds or `turf.lineSplit` floating-point drops.
 */
export function cropLineToPlayAreaMask(
  geom: LineStringGeometry | MultiLineStringGeometry,
  mask: PlayAreaFeatureCollection,
): LineStringGeometry | MultiLineStringGeometry | null {
  if (mask.features.length === 0) return geom;
  const idx = getMaskIndex(mask);
  if (!bboxesOverlap(computeGeomBbox(geom), idx.bbox)) return null;

  const lines: Position[][] = geom.type === "LineString" ? [geom.coordinates] : geom.coordinates;

  const kept: Position[][] = [];

  for (const coords of lines) {
    if (coords.length < 2) continue;
    const lineBbox = computeCoordsBbox(coords);
    if (!bboxesOverlap(lineBbox, idx.bbox)) continue;

    // Fast path: if zero mask boundary edges enter the line's bbox, one point
    // test decides whether the entire polyline is inside or outside in O(1).
    if (queryMaskEdges(idx, lineBbox[0], lineBbox[1], lineBbox[2], lineBbox[3]).length === 0) {
      if (pointInPlayAreaMask(coords[0][0], coords[0][1], mask)) {
        const clean = dedupeRoundedPath(coords);
        if (clean.length >= 2) kept.push(clean);
      }
      continue;
    }

    let current: Position[] = [];
    const flushCurrent = () => {
      const clean = dedupeRoundedPath(current);
      if (clean.length >= 2) kept.push(clean);
      current = [];
    };

    for (let i = 0; i < coords.length - 1; i++) {
      const a = coords[i];
      const b = coords[i + 1];
      const ax = a[0];
      const ay = a[1];
      const bx = b[0];
      const by = b[1];
      if (ax === bx && ay === by) continue;

      const sMinX = ax < bx ? ax : bx;
      const sMaxX = ax > bx ? ax : bx;
      const sMinY = ay < by ? ay : by;
      const sMaxY = ay > by ? ay : by;

      if (
        sMaxX < idx.bbox[0] ||
        sMinX > idx.bbox[2] ||
        sMaxY < idx.bbox[1] ||
        sMinY > idx.bbox[3]
      ) {
        flushCurrent();
        continue;
      }

      const candidateEdgeIds = queryMaskEdges(idx, sMinX, sMinY, sMaxX, sMaxY);
      const ts: number[] = [0, 1];
      for (let ci = 0; ci < candidateEdgeIds.length; ci++) {
        collectSegmentSplitParams(ax, ay, bx, by, idx.edges[candidateEdgeIds[ci]], ts);
      }
      ts.sort((p, q) => p - q);

      // Deduplicate split parameters and keep sub-intervals whose midpoint is inside.
      let prevT = ts[0];
      for (let ti = 1; ti < ts.length; ti++) {
        const nextT = ts[ti];
        if (nextT - prevT <= 1e-9) continue;
        const midT = (prevT + nextT) / 2;
        const midLng = ax + (bx - ax) * midT;
        const midLat = ay + (by - ay) * midT;
        if (pointInPlayAreaMask(midLng, midLat, mask)) {
          const p0: Position = [round6(ax + (bx - ax) * prevT), round6(ay + (by - ay) * prevT)];
          const p1: Position = [round6(ax + (bx - ax) * nextT), round6(ay + (by - ay) * nextT)];
          if (current.length === 0) {
            current.push(p0, p1);
          } else {
            const last = current[current.length - 1];
            if (last[0] === p0[0] && last[1] === p0[1]) {
              current.push(p1);
            } else {
              flushCurrent();
              current.push(p0, p1);
            }
          }
        } else {
          flushCurrent();
        }
        prevT = nextT;
      }
    }
    flushCurrent();
  }

  if (kept.length === 0) return null;
  return kept.length === 1
    ? { type: "LineString", coordinates: kept[0] }
    : { type: "MultiLineString", coordinates: kept };
}
