import {
  simplifyPolygonLayerTopology,
  type SimplifyRegionsRequest,
} from "@/lib/creator/geometry/simplifyRegions";

import type * as BufferGeometry from "./bufferGeometry";
import type { BufferRequest, DistanceRequest } from "./bufferGeometry";
import {
  type BoundaryTargetRequest,
  calculateBoundaryTarget,
  calculateClip,
  calculateIntersectMask,
  calculateUnion,
  calculateVoronoi,
  type ClipRequest,
  type IntersectMaskRequest,
  type UnionRequest,
  type VoronoiRequest,
} from "./clipGeometry";
import { calculateLineVoronoi, type LineVoronoiRequest } from "./lineVoronoi";
import {
  findRegionOverlaps,
  type RegionOverlapsRequest,
  removeRegionOverlaps,
  type RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import { calculateFilterZoneIndexes, type FilterZoneRequest } from "./zoneFilter";

export type GeometryRequest =
  | BoundaryTargetRequest
  | BufferRequest
  | ClipRequest
  | DistanceRequest
  | FilterZoneRequest
  | IntersectMaskRequest
  | LineVoronoiRequest
  | RegionOverlapsRequest
  | RemoveRegionOverlapsRequest
  | SimplifyRegionsRequest
  | UnionRequest
  | VoronoiRequest;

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
    case "intersectMask":
      return calculateIntersectMask(request);
    case "lineVoronoi":
      return calculateLineVoronoi(request);
    case "regionOverlaps":
      return findRegionOverlaps(request);
    case "removeRegionOverlaps":
      return removeRegionOverlaps(request);
    case "simplifyRegions":
      return simplifyPolygonLayerTopology(request.items, request.toleranceMeters);
    case "union":
      return calculateUnion(request);
    case "voronoi":
      return calculateVoronoi(request);
    default:
      return buffers.calculateBuffer(request);
  }
}
