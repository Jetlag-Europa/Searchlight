import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon } from "geojson";

import { BLANK_GEOJSON } from "@/maps/api";

import type { BufferRequest, LengthUnit } from "./bufferGeometry";
import { bufferShares } from "./bufferReach";
import { geometryWorkers, requestGeometry, type RequestOptions } from "./geometryClient";
import { KEPT_GEOMETRY_GONE } from "./keptGeometry";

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

// The worker that worked a buffer out keeps it under a key, so clipping the
// map to it needs no copy sent back from the page (see keepGeometry).
const keptKeys = new WeakMap<object, string>();
let nextKept = 0;

/**
 * A buffer, shared out between the geometry workers when it is large (see
 * BufferPartRequest). With `keep`, the worker that puts it together keeps
 * it for modifyMapData.
 */
async function requestBuffer(
  request: BufferRequest,
  options: RequestOptions = {},
  keep = false,
): Promise<Feature<MultiPolygon>> {
  const key = keep ? `buffer:${++nextKept}` : undefined;
  const shares = bufferShares(request.geometry, geometryWorkers());
  let buffer: Feature<MultiPolygon>;
  if (shares <= 1) {
    buffer = await requestGeometry({ ...request, keep: key }, { ...options, affinity: key });
  } else {
    // Each share supersedes only its own counterpart, so that the shares
    // go to different workers.
    const parts = await Promise.all(
      Array.from({ length: shares }, (_, part) =>
        requestGeometry(
          { kind: "bufferPart", request, part, parts: shares },
          {
            supersede: options.supersede === undefined ? undefined : `${options.supersede}:${part}`,
          },
        ),
      ),
    );
    buffer = await requestGeometry({ kind: "bufferMerge", parts, keep: key }, { affinity: key });
  }
  if (key !== undefined) keptKeys.set(buffer, key);
  return buffer;
}

export const modifyMapData = async (
  mapData: FeatureCollection<Polygon | MultiPolygon>,
  modifications: FeatureCollection<Polygon | MultiPolygon> | Feature<Polygon | MultiPolygon>,
  withinModifications: boolean,
) => {
  // Clipping a large play area is the heaviest step of most questions; run it
  // in the geometry worker instead of blocking the UI thread.
  const kept = keptKeys.get(modifications);
  if (kept !== undefined) {
    try {
      return await requestGeometry(
        { kind: "clip", mapData, kept, within: withinModifications },
        { affinity: kept },
      );
    } catch (error) {
      // The worker has let it go: send it after all.
      if (!(error instanceof Error && error.message === KEPT_GEOMETRY_GONE)) throw error;
    }
  }
  return requestGeometry({
    kind: "clip",
    mapData,
    modifications,
    within: withinModifications,
  });
};

export const arcBuffer = (
  geometry: FeatureCollection,
  distance: number,
  unit: LengthUnit = "miles",
  /** How far the result may stray from the true curve; 3 ft by default. */
  maxDeviation?: number,
  /** Shared by buffers that will be overlaid; see BufferRequest. */
  origin?: [number, number],
  /** For modifyMapData to clip to, which it can then do without sending it back. */
  forClipping = false,
): Promise<Feature<Polygon | MultiPolygon>> =>
  requestBuffer(
    {
      kind: "radius",
      geometry,
      distance,
      unit,
      maxDeviation,
      origin,
    },
    {},
    forClipping,
  );

/**
 * Buffers `geometry` by its distance to the point. With `within`, the result
 * is exact only inside that box, which can spare buffering most of a large
 * layer; it may then be an empty MultiPolygon. It is kept for modifyMapData
 * to clip to.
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
    true,
  );

export const arcDistanceToPoint = (
  geometry: FeatureCollection,
  lat: number,
  lng: number,
  unit: LengthUnit = "miles",
): Promise<number> => requestGeometry({ kind: "distance", geometry, lat, lng, unit });
