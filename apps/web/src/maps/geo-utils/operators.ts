import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import { BLANK_GEOJSON } from "@/maps/api";

import type { LengthUnit } from "./bufferGeometry";
import { requestBuffer } from "./bufferShares";
import { requestGeometry } from "./geometryClient";

export { geoSpatialVoronoi, geoSpatialVoronoiSafe } from "@/maps/geo-utils/voronoi";

export const modifyMapData = (
  mapData: FeatureCollection<Polygon | MultiPolygon>,
  modifications: FeatureCollection<Polygon | MultiPolygon> | Feature<Polygon | MultiPolygon>,
  withinModifications: boolean,
) =>
  // Clipping a large play area is the heaviest step of most questions; run it
  // in the geometry worker instead of blocking the UI thread.
  requestGeometry({
    kind: "clip",
    mapData,
    modifications,
    within: withinModifications,
  });

/** Everything outside the area. */
export const holedMask = (area: Parameters<typeof modifyMapData>[1]) =>
  modifyMapData(BLANK_GEOJSON as FeatureCollection<Polygon>, area, false);

export const arcBuffer = (
  geometry: FeatureCollection,
  distance: number,
  unit: LengthUnit = "miles",
  /** How far the result may stray from the true curve; 3 ft by default. */
  maxDeviation?: number,
  /** Shared by buffers that will be overlaid; see BufferRequest. */
  origin?: [number, number],
): Promise<Feature<Polygon | MultiPolygon>> =>
  requestBuffer({
    kind: "radius",
    geometry,
    distance,
    unit,
    maxDeviation,
    origin,
  });

/**
 * Buffers `geometry` by its distance to the point. With `within`, the result
 * is exact only inside that box, which can spare buffering most of a large
 * layer; it may then be an empty MultiPolygon.
 */
export const arcBufferToPoint = (
  geometry: FeatureCollection,
  lat: number,
  lng: number,
  options: { within?: BBox; supersede?: string } = {},
): Promise<Feature<Polygon | MultiPolygon>> =>
  requestBuffer(
    { kind: "nearest", geometry, lat, lng, within: options.within },
    { supersede: options.supersede },
  );

export const arcDistanceToPoint = (
  geometry: FeatureCollection,
  lat: number,
  lng: number,
  unit: LengthUnit = "miles",
): Promise<number> => requestGeometry({ kind: "distance", geometry, lat, lng, unit });
