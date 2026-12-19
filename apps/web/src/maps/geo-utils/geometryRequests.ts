import type * as BufferGeometry from "./bufferGeometry";
import type { BufferRequest, DistanceRequest } from "./bufferGeometry";
import {
  type BoundaryTargetRequest,
  calculateBoundaryTarget,
  calculateClip,
  calculateUnion,
  type ClipRequest,
  type UnionRequest,
} from "./clipGeometry";
import { calculateLineVoronoi, type LineVoronoiRequest } from "./lineVoronoi";
import {
  findRegionOverlaps,
  type RegionOverlapsRequest,
  removeRegionOverlaps,
  type RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import { calculateFilterZoneIndexes, type FilterZoneRequest } from "./zoneFilter";

/** What the geometry worker works out. */
export type GeometryRequest =
  | BoundaryTargetRequest
  | BufferRequest
  | ClipRequest
  | DistanceRequest
  | FilterZoneRequest
  | LineVoronoiRequest
  | RegionOverlapsRequest
  | RemoveRegionOverlapsRequest
  | UnionRequest;

/**
 * Works a request out. The buffer code is passed in: only the worker loads
 * it up front.
 */
export function calculateGeometry(
  request: GeometryRequest,
  buffers: Pick<typeof BufferGeometry, "calculateBuffer" | "calculateDistance">,
): unknown {
  switch (request.kind) {
    case "boundaryTarget":
      return calculateBoundaryTarget(request);
    case "clip":
      return calculateClip(request);
    case "distance":
      return buffers.calculateDistance(request);
    case "filterZone":
      return calculateFilterZoneIndexes(request.circles, request.regions);
    case "lineVoronoi":
      return calculateLineVoronoi(request);
    case "regionOverlaps":
      return findRegionOverlaps(request);
    case "removeRegionOverlaps":
      return removeRegionOverlaps(request);
    case "union":
      return calculateUnion(request);
    default:
      return buffers.calculateBuffer(request);
  }
}
