import type { StationTypeId } from "@/lib/creator/presets";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

/** The least `modePriority` of trains and metros. */
const HEAVY = 4;
export const isHeavy = (s: Pick<CreatorPointItem, "modePriority">) =>
  (s.modePriority ?? 0) >= HEAVY;

/** The larger hub first. */
const byImportance = (a: CreatorPointItem, b: CreatorPointItem) =>
  (b.importance ?? 0) - (a.importance ?? 0) || byLines(a, b);

const TRAINS: readonly StationTypeId[] = ["rail", "suburban"];
/** Kinds of stations, what share of each are hubs, and how many at most. */
const HUB_KINDS: readonly { modes: readonly StationTypeId[]; share: number; most: number }[] = [
  { modes: [...TRAINS, "metro"], share: 0.1, most: 30 },
  { modes: TRAINS, share: 0.125, most: 45 },
  { modes: ["metro"], share: 0.1, most: 30 },
  { modes: ["tram"], share: 0.1, most: 8 },
];

const byLines = (a: CreatorPointItem, b: CreatorPointItem) =>
  (b.lines?.length ?? 0) - (a.lines?.length ?? 0);
const byFame = (a: CreatorPointItem, b: CreatorPointItem) =>
  (b.wikipedias ?? 0) - (a.wikipedias ?? 0);

/**
 * The stations players expect on the map: of each kind the ones with the most departures,
 * those where the most lines meet, and the best known.
 */
export function hubsOf(stations: readonly CreatorPointItem[]): Set<CreatorPointItem> {
  const hubs = HUB_KINDS.flatMap(({ modes, share, most }) => {
    const own = stations.filter((s) => s.modes?.some((mode) => modes.includes(mode)));
    const count = Math.min(most, Math.floor(own.length * share));
    return [
      ...own.toSorted(byImportance).slice(0, count),
      ...own
        .filter((s) => (s.lines?.length ?? 0) >= FEWEST_LINES)
        .sort(byLines)
        .slice(0, count),
      ...own
        .filter((s) => s.wikipedias)
        .sort(byFame)
        .slice(0, count),
    ];
  });
  return new Set(hubs);
}

/** Two directions of one line can go by two names. */
const FEWEST_LINES = 3;

/** "C", "85" or "K.M.": bus stops whose name nobody can find them by. */
const saysLittle = (s: CreatorPointItem): boolean =>
  !isHeavy(s) && /^[\p{Script=Latin}\P{L}]*$/u.test(s.name) && !/\p{L}{3}/u.test(s.name);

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
        Number(saysLittle(a.s)) - Number(saysLittle(b.s)) ||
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
