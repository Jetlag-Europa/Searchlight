import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Point, Polygon } from "geojson";

import {
  clipDrawnZones,
  mergeNeighbors,
  polygonDifference,
  polygonIntersect,
  polygonIntersectAndMask,
  polygonUnion,
} from "./polygonOps";
import { geoSpatialVoronoiSafe } from "./voronoi";

type Region = Feature<Polygon | MultiPolygon>;

export interface ClipRequest {
  kind: "clip";
  mapData: FeatureCollection<Polygon | MultiPolygon>;
  modifications: FeatureCollection<Polygon | MultiPolygon> | Region;
  within: boolean;
  drawn?: boolean;
}

export interface UnionRequest {
  kind: "union";
  regions: Region[];
  /** They fit together, as a layer's regions do: see mergeNeighbors. */
  neighbors?: boolean;
}

export interface IntersectMaskRequest {
  kind: "intersectMask";
  blank: Region;
  regions: FeatureCollection<Polygon | MultiPolygon>[];
}

export interface BoundaryTargetRequest {
  kind: "boundaryTarget";
  regions: Region[];
  candidates: number[];
  buffers: Region[];
}

export interface VoronoiRequest {
  kind: "voronoi";
  sites: Feature<Point>[];
  domain: BBox;
  /** Keeps only each cell's part of this region. */
  within?: Region;
}

/** geoSpatialVoronoiSafe's cells, each with its site as `properties.site`. */
export function calculateVoronoi({ sites, domain, within }: VoronoiRequest): Region[] {
  const cells = geoSpatialVoronoiSafe(turf.featureCollection(sites), domain).features;
  if (!within) return cells;
  return cells.flatMap((cell) => {
    const part = polygonIntersect([cell, within]);
    return part ? [{ ...part, properties: cell.properties }] : [];
  });
}

export function calculateBoundaryTarget({
  regions,
  candidates,
  buffers,
}: BoundaryTargetRequest): Region | null {
  const farParts: Region[] = [];
  candidates.forEach((index, candidate) => {
    let far = polygonDifference([regions[index], buffers[candidate]]);
    if (!far) return;
    const [west, south, east, north] = turf.bbox(far);
    const earlier = regions.slice(0, index).filter((region) => {
      const [w, s, e, n] = turf.bbox(region);
      return w <= east && e >= west && s <= north && n >= south;
    });
    if (earlier.length) far = polygonDifference([far, ...earlier]);
    if (far) farParts.push(far);
  });
  return calculateClip({
    kind: "clip",
    mapData: turf.featureCollection(buffers),
    modifications: turf.featureCollection(farParts),
    within: false,
  });
}

export function calculateUnion({ regions, neighbors }: UnionRequest): Region | null {
  if (regions.length <= 1) return regions[0] ?? null;
  return neighbors ? mergeNeighbors(regions) : polygonUnion(regions);
}

export function calculateIntersectMask({ blank, regions }: IntersectMaskRequest): {
  mask: Region | null;
  bbox: BBox | null;
} {
  const inputs: Region[] = [];
  for (const collection of regions) {
    if (!collection.features.length) return { mask: blank, bbox: null };
    const merged =
      collection.features.length === 1 ? collection.features[0] : polygonUnion(collection.features);
    if (!merged) return { mask: blank, bbox: null };
    inputs.push(merged);
  }
  return polygonIntersectAndMask(blank, inputs);
}

export function calculateClip({
  mapData,
  modifications,
  within,
  drawn,
}: ClipRequest): Region | null {
  if (!mapData.features.length) return null;
  const base = mapData.features.length === 1 ? mapData.features[0] : polygonUnion(mapData.features);
  if (!base) return null;
  let constraint: Region | null;
  if (drawn) {
    const zones =
      modifications.type === "FeatureCollection" ? modifications.features : [modifications];
    return clipDrawnZones(base, zones, within);
  }
  if (modifications.type === "FeatureCollection") {
    if (!modifications.features.length) return within ? null : base;
    constraint =
      modifications.features.length === 1
        ? modifications.features[0]
        : polygonUnion(modifications.features);
  } else {
    constraint = modifications;
  }
  if (!constraint) throw new Error("Could not combine question constraint");
  return within ? polygonIntersect([base, constraint]) : polygonDifference([base, constraint]);
}
