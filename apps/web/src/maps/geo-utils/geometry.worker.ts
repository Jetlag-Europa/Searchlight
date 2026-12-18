import {
  type BufferRequest,
  calculateBuffer,
  calculateDistance,
  type DistanceRequest,
} from "./bufferGeometry";
import type { BoundaryTargetRequest, ClipRequest, UnionRequest } from "./clipGeometry";
import { calculateBoundaryTarget, calculateClip, calculateUnion } from "./clipGeometry";
import { calculateLineVoronoi, type LineVoronoiRequest } from "./lineVoronoi";
import {
  findRegionOverlaps,
  type RegionOverlapsRequest,
  removeRegionOverlaps,
  type RemoveRegionOverlapsRequest,
} from "./regionOverlaps";
import { warmUp } from "./warmUp";
import { calculateFilterZoneIndexes, type FilterZoneRequest } from "./zoneFilter";

type GeometryRequest =
  | BoundaryTargetRequest
  | BufferRequest
  | ClipRequest
  | FilterZoneRequest
  | DistanceRequest
  | LineVoronoiRequest
  | RegionOverlapsRequest
  | RemoveRegionOverlapsRequest
  | UnionRequest;

async function calculate(request: GeometryRequest): Promise<unknown> {
  if (request.kind === "filterZone") {
    return calculateFilterZoneIndexes(request.circles, request.regions);
  }
  if (request.kind === "clip") return calculateClip(request);
  if (request.kind === "union") return calculateUnion(request);
  if (request.kind === "boundaryTarget") {
    return calculateBoundaryTarget(request);
  }
  if (request.kind === "lineVoronoi") return calculateLineVoronoi(request);
  if (request.kind === "regionOverlaps") return findRegionOverlaps(request);
  if (request.kind === "removeRegionOverlaps") {
    return removeRegionOverlaps(request);
  }
  if (request.kind === "distance") return calculateDistance(request);
  return calculateBuffer(request);
}

let requests = 0;

// The client sends one request at a time (geometryClient.ts queues the rest).
self.onmessage = async (event: MessageEvent<GeometryRequest>) => {
  requests++;
  try {
    self.postMessage({ result: await calculate(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};

// The workers start with the page (prewarmGeometry): get their code compiled
// before the first questions come in.
if ("WorkerGlobalScope" in globalThis) void warmUp(() => requests > 0).catch(() => {});
