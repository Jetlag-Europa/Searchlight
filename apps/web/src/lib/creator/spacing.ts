import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

/** The least `modePriority` of trains and metros. */
const HEAVY = 4;
export const isHeavy = (s: CreatorPointItem) => (s.modePriority ?? 0) >= HEAVY;

/** The larger hub first. */
const byImportance = (a: CreatorPointItem, b: CreatorPointItem) =>
  (b.importance ?? 0) - (a.importance ?? 0) || (b.lines?.length ?? 0) - (a.lines?.length ?? 0);

/** One of ten, but no more than a large city has. */
const MOST_HUBS = 50;

/** The busiest train and metro stations, which players expect on the map. */
export const hubsOf = (stations: readonly CreatorPointItem[]): Set<CreatorPointItem> => {
  const heavy = stations.filter(isHeavy).sort(byImportance);
  return new Set(heavy.slice(0, Math.min(MOST_HUBS, Math.ceil(heavy.length / 10))));
};

function isAllCapsName(name: string): boolean {
  const letters = name.replace(/[^\p{L}]/gu, "");
  return letters.length >= 4 && letters === letters.toUpperCase();
}

/**
 * Switches off stations closer than `meters` to a more important one. Those of trains
 * and metros come before other stops, then the larger hub. Custom stations always stay.
 */
export function thinStationsBySpacing(
  stations: readonly CreatorPointItem[],
  meters: number,
): CreatorPointItem[] {
  const ordered = stations
    .map((s, index) => ({ s, index }))
    .sort(
      (a, b) =>
        Number(Boolean(b.s.custom)) - Number(Boolean(a.s.custom)) ||
        Math.min(b.s.modePriority ?? 0, HEAVY) - Math.min(a.s.modePriority ?? 0, HEAVY) ||
        byImportance(a.s, b.s) ||
        (b.s.modePriority ?? 0) - (a.s.modePriority ?? 0) ||
        Number(isAllCapsName(a.s.name)) - Number(isAllCapsName(b.s.name)) ||
        a.s.name.localeCompare(b.s.name) ||
        a.s.uid.localeCompare(b.s.uid),
    );
  const kept = new Grid<CreatorPointItem>(meters);
  const next = [...stations];
  for (const { s, index } of ordered) {
    const enabled =
      Boolean(s.custom) || !kept.near(s).some((other) => metersBetween(s, other) < meters);
    if (enabled) kept.add(s, s);
    if (s.enabled !== enabled) next[index] = { ...s, enabled };
  }
  return next;
}
