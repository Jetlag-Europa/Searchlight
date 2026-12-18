import type { Feature, MultiPolygon, Polygon } from "geojson";

// Kept apart from the geometry code, so the page can import the error
// message without it.

type Region = Feature<Polygon | MultiPolygon>;

/** What a worker says when asked for kept geometry it no longer has. */
export const KEPT_GEOMETRY_GONE = "The geometry worker no longer keeps that geometry";

// Buffers can run to megabytes, so a worker keeps only the last few.
const LIMIT = 8;
const kept = new Map<string, Region>();

/**
 * Keeps a result in this worker under a key the page chose, so that a later
 * request can name it rather than send it back from the page. Requests sent
 * with the key as their affinity reach the same worker.
 */
export function keepGeometry(key: string, region: Region): void {
  kept.delete(key);
  kept.set(key, region);
  if (kept.size > LIMIT) kept.delete(kept.keys().next().value!);
}

/** The geometry kept under the key; throws KEPT_GEOMETRY_GONE without it. */
export function keptGeometry(key: string): Region {
  const region = kept.get(key);
  if (!region) throw new Error(KEPT_GEOMETRY_GONE);
  kept.delete(key);
  kept.set(key, region);
  return region;
}
