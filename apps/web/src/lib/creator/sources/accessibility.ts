import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { coreName, coreNamesOf } from "@/lib/creator/names";
import type { StationTypeId } from "@/lib/creator/presets";
import {
  type AccessFlag,
  type AccessLevel,
  type AccessRegionFile,
  type AccessScope,
  type AccessSourceInfo,
  type BoardingLevel,
  hasAccessibility,
  loadAccessibilityFiles,
  placeOf,
  type StationAccessibility,
} from "@/lib/creator/sources/accessibility/service";
import { areaBox } from "@/lib/creator/sources/areaShape";
import { fareStation } from "@/lib/creator/sources/fareZones";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import { mapInSlices } from "@/lib/creator/sources/slices";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

const SAME_NAME_METERS = 600;
/** Tighter proximity-only radius for accessibility so adjacent distinct stations don't cross-match. */
const OTHER_NAME_METERS = 90;

type ModeGroupKey = Exclude<StationTypeId, "suburban">;
const kindGroup = (mode: StationTypeId): ModeGroupKey => (mode === "suburban" ? "rail" : mode);

export interface AccessibilityLookup {
  records: Map<string, StationAccessibility | null>;
  coveredModes: StationTypeId[];
  sources: AccessSourceInfo[];
}

export const mayHaveAccessibility = (
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<boolean> => hasAccessibility(areaBox(playArea, SAME_NAME_METERS / 1000), signal);

interface IndexedRecord {
  record: StationAccessibility;
  names: Set<string>;
  groups: Set<ModeGroupKey>;
}

function scopesOf(rec: StationAccessibility): AccessScope[] {
  return rec.byScope?.length
    ? rec.byScope
    : [
        {
          modes: rec.modes,
          access: rec.access,
          boarding: rec.boarding,
          flags: rec.flags,
          grade: rec.grade,
          gradeSystem: rec.gradeSystem,
          note: rec.note,
          source: rec.source,
          updated: rec.updated,
        },
      ];
}

function combineBoarding(levels: readonly BoardingLevel[]): BoardingLevel {
  if (levels.length === 0) return "unknown";
  if (levels.every((b) => b === "level")) return "level";
  if (levels.every((b) => b === "level" || b === "ramp")) return "ramp";
  if (levels.some((b) => b === "step")) return "step";
  return "unknown";
}

/** Merges distinct per-mode records matched to one multi-modal hub (e.g. West Hampstead rail + Tube). */
function mergeMatchedRecords(records: readonly StationAccessibility[]): StationAccessibility {
  const unique = [...new Map(records.map((r) => [r.id, r])).values()];
  if (unique.length === 1) return unique[0];
  const [first] = unique;
  const byScope = unique.flatMap(scopesOf);
  const modes = [...new Set(unique.flatMap((r) => r.modes))];
  const flags = [...new Set(unique.flatMap((r) => r.flags ?? []))] as AccessFlag[];
  const access: AccessLevel = byScope.every((s) => s.access === "full")
    ? "full"
    : byScope.some((s) => s.access === "full" || s.access === "partial")
      ? "partial"
      : byScope.some((s) => s.access === "unknown")
        ? "unknown"
        : "none";
  const reachable = byScope.filter((s) => s.access !== "none");
  const boarding: BoardingLevel =
    reachable.length === 0 ? "step" : combineBoarding(reachable.map((s) => s.boarding));
  const notes = [...new Set(unique.flatMap((r) => (r.note ? [r.note] : [])))];
  return {
    id: unique.map((r) => r.id).join("+"),
    name: first.name,
    lng: first.lng,
    lat: first.lat,
    modes,
    access,
    boarding,
    ...(flags.length > 0 && { flags }),
    ...(unique.some((r) => r.lifts) && { lifts: true }),
    ...(unique.some((r) => r.toilet) && { toilet: true }),
    ...(unique.some((r) => r.radarKey) && { radarKey: true }),
    ...(notes.length > 0 && { note: notes.join("; ") }),
    ...(first.url && { url: first.url }),
    source: [...new Set(unique.map((r) => r.source))].join("+"),
    ...(first.updated && { updated: first.updated }),
    byScope,
  };
}

/**
 * Matches stations in the play area against the regional accessibility dataset(s).
 * Matches per covered mode group so multi-modal hubs with separate dataset records (e.g. West
 * Hampstead rail + Jubilee line, or Nottingham rail + NET tram) keep each mode's true status.
 */
export async function lookUpAccessibility(
  stations: readonly CreatorPointItem[],
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<AccessibilityLookup> {
  const box = areaBox(playArea, SAME_NAME_METERS / 1000);
  const files: AccessRegionFile[] = await loadAccessibilityFiles(box, signal);
  const coveredModes = [...new Set(files.flatMap((f) => f.modes))];
  const coveredGroups = new Set(coveredModes.map(kindGroup));
  const sourcesMap = new Map<string, AccessSourceInfo>();
  for (const f of files) for (const src of f.sources) sourcesMap.set(src.id, src);

  const byOsm = new Map<string, StationAccessibility>();
  const grid = new Grid<IndexedRecord>(SAME_NAME_METERS);
  for (const file of files) {
    for (const record of file.stations) {
      for (const osm of record.codes?.osm ?? []) byOsm.set(osm, record);
      const names = new Set(
        [record.name, ...(record.altNames ?? [])].map(coreName).filter(Boolean),
      );
      const groups = new Set(record.modes.map(kindGroup));
      grid.add(placeOf(record), { record, names, groups });
    }
  }

  const pairs = await mapInSlices(
    stations,
    signal,
    (station): [string, StationAccessibility | null] => {
      const stationGroups = station.modes?.length
        ? [...new Set(station.modes.map(kindGroup).filter((g) => coveredGroups.has(g)))]
        : null;
      // Pure bus or other uncovered-mode stations are never matched to rail/metro records.
      if (stationGroups && stationGroups.length === 0) return [station.uid, null];

      const probe = fareStation(station);
      const names = new Set(coreNamesOf(probe));
      const nearby = grid.near(probe);

      // Untyped station from a loaded game: collect best record per mode group found at the spot.
      if (!stationGroups) {
        const bestByGroup = new Map<
          ModeGroupKey,
          { rec: StationAccessibility; score: number; dist: number }
        >();
        for (const cand of nearby) {
          if (cand.groups.size === 1 && cand.groups.has("bus")) continue;
          const dist = metersBetween(probe, placeOf(cand.record));
          const isNamesake = [...names].some((n) => cand.names.has(n));
          if (dist > (isNamesake ? SAME_NAME_METERS : OTHER_NAME_METERS)) continue;
          const score = (isNamesake ? 2 : 0) + (1 - dist / (SAME_NAME_METERS + 1));
          for (const g of cand.groups) {
            if (!coveredGroups.has(g)) continue;
            const prev = bestByGroup.get(g);
            if (!prev || score > prev.score || (score === prev.score && dist < prev.dist)) {
              bestByGroup.set(g, { rec: cand.record, score, dist });
            }
          }
        }
        const matched = [...bestByGroup.values()].map((b) => b.rec);
        return [station.uid, matched.length > 0 ? mergeMatchedRecords(matched) : null];
      }

      // Typed station: find the best record for EACH covered mode group independently!
      const exactOsm = station.osmId ? byOsm.get(station.osmId) : undefined;
      const exactGroups = exactOsm ? new Set(exactOsm.modes.map(kindGroup)) : null;
      const matched: StationAccessibility[] = [];

      for (const group of stationGroups) {
        if (exactOsm && exactGroups?.has(group)) {
          matched.push(exactOsm);
          continue;
        }
        let best: StationAccessibility | null = null;
        let bestScore = -1;
        let bestDist = Infinity;

        for (const cand of nearby) {
          if (!cand.groups.has(group)) continue;
          const dist = metersBetween(probe, placeOf(cand.record));
          const isNamesake = [...names].some((n) => cand.names.has(n));
          if (dist > (isNamesake ? SAME_NAME_METERS : OTHER_NAME_METERS)) continue;
          // Prefer authoritative non-OSM records slightly when two records cover the exact same mode.
          const authority = cand.record.source === "osm" ? 0 : 0.25;
          const score = (isNamesake ? 2 : 0) + authority + (1 - dist / (SAME_NAME_METERS + 1));
          if (score > bestScore || (score === bestScore && dist < bestDist)) {
            bestScore = score;
            bestDist = dist;
            best = cand.record;
          }
        }
        if (best) matched.push(best);
      }

      return [station.uid, matched.length > 0 ? mergeMatchedRecords(matched) : null];
    },
  );

  return {
    records: new Map(pairs),
    coveredModes,
    sources: [...sourcesMap.values()],
  };
}
