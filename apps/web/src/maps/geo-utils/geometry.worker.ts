import esriConfig from "@arcgis/core/config.js";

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
import { calculateFilterZoneIndexes, type FilterZoneRequest } from "./zoneFilter";

// ArcGIS's assets (its projection engine WASM) come with the app, so geodesic
// questions work offline: astro.config.mjs serves them, the service worker
// precaches them. The operators load on demand, after this has run.
esriConfig.assetsPath = __ARCGIS_ASSETS_PATH__;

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

// The client sends one request at a time (geometryClient.ts queues the rest).
self.onmessage = async (event: MessageEvent<GeometryRequest>) => {
  try {
    self.postMessage({ result: await calculate(event.data) });
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : String(error) });
  }
};
