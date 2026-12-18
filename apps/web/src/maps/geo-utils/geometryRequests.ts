import {
  type BufferMergeRequest,
  type BufferPartRequest,
  type BufferRequest,
  calculateBuffer,
  calculateBufferMerge,
  calculateBufferPart,
  calculateDistance,
  type DistanceRequest,
} from "./bufferGeometry";
import type {
  BoundaryTargetRequest,
  ClipRequest,
  IntersectRequest,
  MaskRequest,
  UnionRequest,
} from "./clipGeometry";
import {
  calculateBoundaryTarget,
  calculateClip,
  calculateIntersect,
  calculateMask,
  calculateUnion,
} from "./clipGeometry";
import { calculateLineRegion, type LineRegionRequest } from "./lineVoronoi";
import {
  findRegionOverlaps,
  type RegionOverlapsRequest,
  removeRegionOverlaps,
  type RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import { calculateVoronoiCell, type VoronoiCellRequest } from "./voronoiCell";
import { warmUp } from "./warmUp";
import { calculateFilterZoneIndexes, type FilterZoneRequest } from "./zoneFilter";

/** Has a fresh worker compile its code ahead of the map's requests. */
export interface WarmUpRequest {
  kind: "warmUp";
}

/** Everything the geometry worker can be asked to work out. */
export type GeometryRequest =
  | BoundaryTargetRequest
  | BufferMergeRequest
  | BufferPartRequest
  | BufferRequest
  | ClipRequest
  | DistanceRequest
  | FilterZoneRequest
  | IntersectRequest
  | LineRegionRequest
  | MaskRequest
  | RegionOverlapsRequest
  | RemoveRegionOverlapsRequest
  | UnionRequest
  | VoronoiCellRequest
  | WarmUpRequest;

/**
 * Works out a request, as the geometry worker does. The unit tests, which
 * run in Node without workers, call it on their own thread.
 */
export async function calculateGeometry(request: GeometryRequest): Promise<unknown> {
  switch (request.kind) {
    case "filterZone":
      return calculateFilterZoneIndexes(request.circles, request.regions);
    case "clip":
      return calculateClip(request);
    case "union":
      return calculateUnion(request);
    case "intersect":
      return calculateIntersect(request);
    case "mask":
      return calculateMask(request);
    case "boundaryTarget":
      return calculateBoundaryTarget(request);
    case "lineRegion":
      return calculateLineRegion(request);
    case "voronoiCell":
      return calculateVoronoiCell(request);
    case "regionOverlaps":
      return findRegionOverlaps(request);
    case "removeRegionOverlaps":
      return removeRegionOverlaps(request);
    case "distance":
      return calculateDistance(request);
    case "bufferPart":
      return calculateBufferPart(request);
    case "bufferMerge":
      return calculateBufferMerge(request);
    case "warmUp":
      return warmUp();
    default:
      return calculateBuffer(request);
  }
}
