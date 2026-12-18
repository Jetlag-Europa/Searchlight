import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import { BLANK_GEOJSON } from "@/maps/api";

import type { LengthUnit } from "./bufferGeometry";
import { requestGeometry } from "./geometryClient";

export { geoSpatialVoronoi, geoSpatialVoronoiSafe } from "@/maps/geo-utils/voronoi";

type Region = Feature<Polygon | MultiPolygon>;

// The clipping below runs in the geometry worker, which keeps the clipping
// libraries out of the page's own code and the work off the UI thread.
// What needs no clipping is still answered here, as the same objects.

export const safeUnion = async (input: FeatureCollection<Polygon | MultiPolygon>) => {
  if (input.features.length === 0) throw new Error("safeUnion: no features");
  if (input.features.length === 1) return input.features[0];
  const union = await requestGeometry({ kind: "union", regions: input.features });
  if (union) return union;
  throw new Error("safeUnion: union returned null");
};

/** The world less the input: null when the input covers all of it. */
export const holedMask = async (
  input: Feature<Polygon | MultiPolygon> | FeatureCollection<Polygon | MultiPolygon>,
) => {
  if ("features" in input && input.features.length === 0) {
    return BLANK_GEOJSON.features[0] as Feature<Polygon>;
  }
  const region = "features" in input ? await safeUnion(input) : input;
  return requestGeometry({
    kind: "clip",
    mapData: turf.featureCollection([BLANK_GEOJSON.features[0] as Feature<Polygon>]),
    modifications: region,
    within: false,
  });
};

/** The area every region covers: null when there is none. */
export const intersectRegions = (regions: Region[]) =>
  requestGeometry({ kind: "intersect", regions });

/** The whole world but the region, as turf.mask draws it. */
export const regionMask = (region: Region) => requestGeometry({ kind: "mask", region });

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

export const arcBuffer = (
  geometry: FeatureCollection,
  distance: number,
  unit: LengthUnit = "miles",
  /** How far the result may stray from the true curve; 3 ft by default. */
  maxDeviation?: number,
  /** Shared by buffers that will be overlaid; see BufferRequest. */
  origin?: [number, number],
): Promise<Feature<Polygon | MultiPolygon>> =>
  requestGeometry({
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
  requestGeometry(
    { kind: "nearest", geometry, lat, lng, within: options.within },
    { supersede: options.supersede },
  );

export const arcDistanceToPoint = (
  geometry: FeatureCollection,
  lat: number,
  lng: number,
  unit: LengthUnit = "miles",
): Promise<number> => requestGeometry({ kind: "distance", geometry, lat, lng, unit });
