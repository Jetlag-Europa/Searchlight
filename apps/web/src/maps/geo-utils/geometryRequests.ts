import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import { BLANK_GEOJSON } from "@/maps/api/constants";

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
import { calculateGameZoneFilter, type GameZoneFilterRequest } from "./hidingZones";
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

type Area = FeatureCollection<Polygon | MultiPolygon>;

/**
 * The area the questions leave on the map, and the mask over the rest of the
 * world, in one request rather than a round trip for each step.
 */
export interface MapAreaRequest {
  kind: "mapArea";
  /**
   * The area the regions before `regions` leave. Null to start from the
   * first region; without regions, the play area.
   */
  start: Area | null;
  /** The regions to intersect it with, in order. */
  regions: Area[];
}

export interface MapArea {
  /**
   * The area after each region: intersected with the one before it, so
   * without an entry for the first region when there was no `start`.
   */
  areas: Area[];
  /** The world but the area left at the end. */
  mask: Feature<Polygon | MultiPolygon> | null;
}

export function calculateMapArea({ start, regions }: MapAreaRequest): MapArea {
  const areas: Area[] = [];
  let area = start;
  for (const region of regions) {
    if (!area) {
      area = region;
      continue;
    }
    const intersection = calculateClip({
      kind: "clip",
      mapData: area,
      modifications: region,
      within: true,
    });
    area = turf.featureCollection(intersection ? [intersection] : []);
    areas.push(area);
  }
  if (!area) throw new Error("A map area needs a start or a region");
  const mask = calculateClip({
    kind: "clip",
    mapData: BLANK_GEOJSON as Area,
    modifications: area,
    within: false,
  });
  return { areas, mask };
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
  | GameZoneFilterRequest
  | IntersectRequest
  | LineRegionRequest
  | MapAreaRequest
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
    case "filterGameZones":
      return calculateGameZoneFilter(request);
    case "clip":
      return calculateClip(request);
    case "mapArea":
      return calculateMapArea(request);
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
