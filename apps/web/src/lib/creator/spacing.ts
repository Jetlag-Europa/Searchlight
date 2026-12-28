import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

function isAllCapsName(name: string): boolean {
  const letters = name.replace(/[^\p{L}]/gu, "");
  return letters.length >= 4 && letters === letters.toUpperCase();
}

/**
 * Switches off stations closer than `meters` to a more important one. Trains come
 * before metros, trams and buses, then the larger hub. Custom stations always stay.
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
        (b.s.modePriority ?? 0) - (a.s.modePriority ?? 0) ||
        (b.s.importance ?? 0) - (a.s.importance ?? 0) ||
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
