import type { Bounds } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";
import type { LngLat } from "@/lib/creator/sources/grid";
import { ask } from "@/lib/creator/sources/net";

/**
 * Collects public-transport station step-free accessibility data from open sources and serves all
 * regions in the same way: https://github.com/Jetlag-Europa/accessibility. New regions are added
 * there without frontend changes.
 */
export const ACCESSIBILITY_URL = "https://jetlag-europa.github.io/accessibility";
const TIMEOUT_MS = 20_000;

export type AccessLevel = "full" | "partial" | "none" | "unknown";
export type BoardingLevel = "level" | "ramp" | "step" | "unknown";
export type AccessFlag =
  | "interchange_only"
  | "partial_platforms"
  | "single_direction"
  | "steep_ramp"
  | "exit_to_street"
  | "hours_limited"
  | "unverified_osm";

export interface AccessScope {
  modes: StationTypeId[];
  lines?: string[];
  access: AccessLevel;
  boarding: BoardingLevel;
  flags?: AccessFlag[];
  grade?: string;
  gradeSystem?: string;
  note?: string;
  source: string;
  updated?: string;
}

export interface StationCodes {
  crs?: string[];
  naptan?: string[];
  uic?: string[];
  osm?: string[];
}

export interface StationAccessibility {
  id: string;
  name: string;
  altNames?: string[];
  lng: number;
  lat: number;
  modes: StationTypeId[];
  codes?: StationCodes;
  access: AccessLevel;
  boarding: BoardingLevel;
  flags?: AccessFlag[];
  grade?: string;
  gradeSystem?: string;
  lifts?: boolean;
  toilet?: boolean;
  radarKey?: boolean;
  note?: string;
  url?: string;
  source: string;
  updated?: string;
  byScope?: AccessScope[];
}

export interface AccessSourceInfo {
  id: string;
  name: string;
  url: string;
  license: string;
  updated?: string;
}

export interface AccessRegionSummary {
  id: string;
  name: string;
  bounds: Bounds;
  modes: StationTypeId[];
  stations: number;
  updated: string;
  sources: AccessSourceInfo[];
}

export interface AccessRegionFile {
  id: string;
  name: string;
  updated: string;
  modes: StationTypeId[];
  sources: AccessSourceInfo[];
  stations: StationAccessibility[];
}

const overlap = ([w, s, e, n]: Bounds, [west, south, east, north]: Bounds) =>
  w <= east && e >= west && s <= north && n >= south;

/** In-memory deduplication on top of `ask()`: concurrent callers share one request. */
const inflight = new Map<string, Promise<unknown>>();

function load<T>(path: string, signal: AbortSignal): Promise<T> {
  let pending = inflight.get(path) as Promise<T> | undefined;
  if (!pending) {
    pending = ask(`${ACCESSIBILITY_URL}/v1/${path}.json`, {
      signal: new AbortController().signal,
      timeoutMs: TIMEOUT_MS,
      read: (text) => JSON.parse(text) as T,
    });
    pending.catch(() => {
      if (inflight.get(path) === pending) inflight.delete(path);
    });
    inflight.set(path, pending);
  }
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    pending!.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

/** Clears the in-memory request cache (used by tests). */
export function resetAccessibilityCache(): void {
  inflight.clear();
}

export async function loadAccessRegions(signal: AbortSignal): Promise<AccessRegionSummary[]> {
  const { regions } = await load<{ regions: AccessRegionSummary[] }>("regions", signal);
  return regions;
}

export async function regionsIn(box: Bounds, signal: AbortSignal): Promise<AccessRegionSummary[]> {
  const regions = await loadAccessRegions(signal);
  return regions.filter(({ bounds }) => overlap(bounds, box));
}

export async function hasAccessibility(box: Bounds, signal: AbortSignal): Promise<boolean> {
  return (await regionsIn(box, signal)).length > 0;
}

export async function loadAccessibilityFiles(
  box: Bounds,
  signal: AbortSignal,
): Promise<AccessRegionFile[]> {
  const regions = await regionsIn(box, signal);
  const files = await Promise.all(
    regions.map((r) => load<AccessRegionFile>(`regions/${r.id}/stations`, signal)),
  );
  signal.throwIfAborted();
  return files;
}

export const placeOf = ({ lng, lat }: StationAccessibility): LngLat => ({ lng, lat });
