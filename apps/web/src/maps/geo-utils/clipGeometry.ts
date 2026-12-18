import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import { keptGeometry } from "./keptGeometry";
import { polygonDifference, polygonIntersect, polygonUnion } from "./polygonOps";

type Region = Feature<Polygon | MultiPolygon>;

// Clipper2 rather than Turf's own clipper: tens of times faster on a large
// play area, and it doesn't give up on near-coincident edges.
const intersect = (features: Region[]) => polygonIntersect(features);
const difference = (features: Region[]) => polygonDifference(features);
const union = (features: Region[]) => polygonUnion(features);

export type ClipRequest = {
  kind: "clip";
  mapData: FeatureCollection<Polygon | MultiPolygon>;
  within: boolean;
} & (
  | { modifications: FeatureCollection<Polygon | MultiPolygon> | Region }
  /** A region this worker keeps (see keepGeometry), in place of modifications. */
  | { kept: string }
);

export interface UnionRequest {
  kind: "union";
  regions: Region[];
}

export interface IntersectRequest {
  kind: "intersect";
  regions: Region[];
}

export interface MaskRequest {
  kind: "mask";
  region: Region;
}

export interface BoundaryTargetRequest {
  kind: "boundaryTarget";
  /** A layer's regions; where they overlap, the first one owns the overlap. */
  regions: Region[];
  /** The regions that can shape the target, by index into `regions`. */
  candidates: number[];
  /** Each candidate's boundary buffered by the seeker's distance. */
  buffers: Region[];
}

/**
 * Where a point is closer to its own region's boundary than the buffers'
 * distance. A point in a region is closer within that region's buffer, and a
 * point in none within any region's buffer, as it is measured to the nearest
 * region. So the target is every buffer but the part of each region beyond
 * its own buffer. Those parts never reach a region's edge, which leaves no
 * seams for slivers between neighbouring regions.
 */
export function calculateBoundaryTarget({
  regions,
  candidates,
  buffers,
}: BoundaryTargetRequest): Region | null {
  const farParts: Region[] = [];
  candidates.forEach((index, candidate) => {
    let far = difference([regions[index], buffers[candidate]]);
    if (!far) return;
    // When regions overlap, the first containing source wins for both
    // hider answers and map geometry.
    for (let previous = 0; previous < index; previous++) {
      const earlier = regions[previous];
      if (!turf.booleanIntersects(far, earlier)) continue;
      far = difference([far, earlier]);
      if (!far) return;
    }
    farParts.push(far);
  });
  return calculateClip({
    kind: "clip",
    mapData: turf.featureCollection(buffers),
    modifications: turf.featureCollection(farParts),
    within: false,
  });
}

export function calculateUnion({ regions }: UnionRequest): Region | null {
  if (regions.length <= 1) return regions[0] ?? null;
  return union(regions);
}

export function calculateIntersect({ regions }: IntersectRequest): Region | null {
  return intersect(regions);
}

/** The whole world but the region, as turf.mask draws it. */
export function calculateMask({ region }: MaskRequest): Feature<Polygon> {
  return turf.mask(region);
}

export function calculateClip(request: ClipRequest): Region | null {
  const { mapData, within } = request;
  if (!mapData.features.length) return null;
  const modifications = "kept" in request ? keptGeometry(request.kept) : request.modifications;
  const base = mapData.features.length === 1 ? mapData.features[0] : union(mapData.features);
  if (!base) return null;
  let constraint: Region | null;
  if (modifications.type === "FeatureCollection") {
    if (!modifications.features.length) return within ? null : base;
    constraint =
      modifications.features.length === 1
        ? modifications.features[0]
        : union(modifications.features);
  } else {
    constraint = modifications;
  }
  if (!constraint) throw new Error("Could not combine question constraint");
  return within ? intersect([base, constraint]) : difference([base, constraint]);
}
