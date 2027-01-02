import type { StationTypeId } from "@/lib/creator/presets";
import { type ServiceKind, serviceKindOf } from "@/lib/creator/sources/departures/service";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import type { CreatorPointItem } from "@/lib/creator/sources/types";
import type { StationRules } from "@/lib/creator/state/curate";

/** The least `modePriority` of trains and metros. */
const HEAVY = 4;
export const isHeavy = (s: Pick<CreatorPointItem, "modePriority">) =>
  (s.modePriority ?? 0) >= HEAVY;

/** Default precedence order when spacing chooses between kinds, most important first. */
export const DEFAULT_MODE_ORDER: readonly ServiceKind[] = [
  "rail",
  "metro",
  "tram",
  "ferry",
  "cable",
  "bus",
];

/** Kinds exempt from spacing by default (`keepRail: true`). */
export const DEFAULT_EXEMPT_KINDS: readonly ServiceKind[] = ["rail", "metro"];

/** Complete precedence order: `modeOrder` first, then any missing kinds in default order. */
export function modeOrderOf(modeOrder?: readonly ServiceKind[]): ServiceKind[] {
  if (!modeOrder?.length) return [...DEFAULT_MODE_ORDER];
  const seen = new Set(modeOrder);
  return [...modeOrder, ...DEFAULT_MODE_ORDER.filter((k) => !seen.has(k))];
}

/** Whether `modeOrder` matches the default precedence. */
export function isDefaultModeOrder(modeOrder?: readonly ServiceKind[]): boolean {
  if (!modeOrder?.length) return true;
  const full = modeOrderOf(modeOrder);
  return DEFAULT_MODE_ORDER.every((kind, i) => full[i] === kind);
}

/** Minimum spacing in meters for a transport kind; `0` means always keep (exempt). */
export function spacingFor(
  rules: Pick<StationRules, "spacing" | "keepRail" | "spacingBy">,
  kind: ServiceKind,
): number {
  const own = rules.spacingBy?.[kind];
  if (own !== undefined) return Math.max(0, own);
  if (rules.keepRail && DEFAULT_EXEMPT_KINDS.includes(kind)) return 0;
  return Math.max(0, rules.spacing);
}

/** Whether a transport kind is explicitly exempt from spacing regardless of base `spacing`. */
export function isKindExempt(
  rules: Pick<StationRules, "keepRail" | "spacingBy">,
  kind: ServiceKind,
): boolean {
  const own = rules.spacingBy?.[kind];
  return own !== undefined
    ? own <= 0
    : Boolean(rules.keepRail && DEFAULT_EXEMPT_KINDS.includes(kind));
}

/** Whether any spacing rule is active (base spacing > 0 or any per-kind override > 0). */
export function isSpacingActive(rules: Pick<StationRules, "spacing" | "spacingBy">): boolean {
  return rules.spacing > 0 || Object.values(rules.spacingBy ?? {}).some((n) => (n ?? 0) > 0);
}

/** Whether exemptions, per-kind distances, precedence, or hub keeping differ from defaults. */
export function hasCustomSpacingRules(
  rules: Pick<StationRules, "keepRail" | "spacingBy" | "modeOrder" | "keepHubs">,
): boolean {
  if (rules.keepHubs === false) return true;
  if (!isDefaultModeOrder(rules.modeOrder)) return true;
  for (const kind of DEFAULT_MODE_ORDER) {
    const own = rules.spacingBy?.[kind];
    if (own !== undefined && own > 0) return true;
    const defaultExempt = DEFAULT_EXEMPT_KINDS.includes(kind);
    if (isKindExempt(rules, kind) !== defaultExempt) return true;
  }
  return false;
}

/** Normalizes a `spacingBy` patch while cleanly resolving legacy `keepRail: true`. */
export function withKindSpacing(
  rules: Pick<StationRules, "keepRail" | "spacingBy">,
  kind: ServiceKind,
  meters: number | undefined,
): Pick<StationRules, "keepRail" | "spacingBy"> {
  const next: Partial<Record<ServiceKind, number>> = {
    ...(rules.keepRail ? { rail: 0, metro: 0 } : {}),
    ...rules.spacingBy,
  };
  if (meters === undefined) delete next[kind];
  else next[kind] = Math.max(0, meters);
  return {
    keepRail: false,
    spacingBy: Object.keys(next).length > 0 ? next : undefined,
  };
}

/** Active `ServiceKind`s of a station, filtered to `chosen` modes when provided. */
export function stationKinds(
  s: Pick<CreatorPointItem, "modes" | "modePriority">,
  chosen?: ReadonlySet<StationTypeId>,
): ServiceKind[] {
  if (s.modes?.length) {
    const matching = chosen ? s.modes.filter((m) => chosen.has(m)) : s.modes;
    const source = matching.length > 0 ? matching : s.modes;
    return [...new Set(source.map(serviceKindOf))];
  }
  // Fallback for legacy data or fixtures that only carry `modePriority`.
  if (s.modePriority !== undefined) {
    if (s.modePriority >= 5) return ["rail"];
    if (s.modePriority >= 4) return ["metro"];
    if (s.modePriority >= 3) return ["tram"];
    if (s.modePriority >= 2) return ["ferry"];
    if (s.modePriority >= 1) return ["bus"];
  }
  return [];
}

/** Required clearance in meters for a station; `0` means exempt (always keep). */
export function clearanceOf(
  s: Pick<CreatorPointItem, "modes" | "modePriority">,
  rules: Pick<StationRules, "spacing" | "keepRail" | "spacingBy">,
  chosen?: ReadonlySet<StationTypeId>,
): number {
  const kinds = stationKinds(s, chosen);
  if (kinds.length === 0) return Math.max(0, rules.spacing);
  return Math.min(...kinds.map((k) => spacingFor(rules, k)));
}

/** Precedence rank of a station according to `modeOrder`; higher wins. */
export function rankOfStation(
  s: Pick<CreatorPointItem, "modes" | "modePriority">,
  rankMap: ReadonlyMap<ServiceKind, number>,
  chosen?: ReadonlySet<StationTypeId>,
): number {
  const kinds = stationKinds(s, chosen);
  return kinds.length === 0 ? 0 : Math.max(...kinds.map((k) => rankMap.get(k) ?? 0));
}

export function modeRankMap(modeOrder?: readonly ServiceKind[]): Map<ServiceKind, number> {
  const order = modeOrderOf(modeOrder);
  return new Map(order.map((kind, i) => [kind, order.length - i]));
}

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

/** Kinds for which `hubsOf` can exempt major hubs. */
export const HUB_SERVICE_KINDS: readonly ServiceKind[] = ["rail", "metro", "tram"];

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

export interface SpacingOptions {
  spacing: number;
  spacingBy?: Partial<Record<ServiceKind, number>>;
  modeOrder?: readonly ServiceKind[];
  chosenModes?: ReadonlySet<StationTypeId>;
  keepRail?: boolean;
  /** Station uids kept as major hubs (never removed, evaluated at their own mode's rank). */
  hubUids?: ReadonlySet<string>;
}

/**
 * Switches off stations closer than their required spacing to a higher-priority kept station.
 * Evaluated strictly in `modeOrder` precedence (after custom/pinned stations), then by
 * importance. Exempt stations (`clearance === 0`) and hubs stay without displacing higher-ranked modes.
 */
export function thinStationsBySpacing(
  stations: readonly CreatorPointItem[],
  metersOrOptions: number | SpacingOptions,
): CreatorPointItem[] {
  const opts: SpacingOptions =
    typeof metersOrOptions === "number" ? { spacing: metersOrOptions } : metersOrOptions;
  const ranks = modeRankMap(opts.modeOrder);
  const rules = {
    spacing: opts.spacing,
    keepRail: opts.keepRail ?? false,
    spacingBy: opts.spacingBy,
  };
  const entries = stations.map((s, index) => {
    const isCustom = Boolean(s.custom);
    const clearance = isCustom ? 0 : clearanceOf(s, rules, opts.chosenModes);
    const isHub = Boolean(opts.hubUids?.has(s.uid));
    return {
      s,
      index,
      isCustom,
      clearance,
      isExemptOrHub: clearance === 0 || isHub,
      rank: rankOfStation(s, ranks, opts.chosenModes),
    };
  });
  // One grid per distance: with only the widest, short distances would look through far too many.
  const kept = new Map(
    [...new Set(entries.map((e) => e.clearance))]
      .filter((clearance) => clearance > 0)
      .map((clearance) => [clearance, new Grid<CreatorPointItem>(clearance)]),
  );
  if (kept.size === 0) {
    return stations.map((s) => (s.enabled ? s : { ...s, enabled: true }));
  }
  const ordered = entries.toSorted(
    (a, b) =>
      Number(b.isCustom) - Number(a.isCustom) ||
      b.rank - a.rank ||
      Number(b.isExemptOrHub) - Number(a.isExemptOrHub) ||
      Number(saysLittle(a.s)) - Number(saysLittle(b.s)) ||
      byImportance(a.s, b.s) ||
      (b.s.modePriority ?? 0) - (a.s.modePriority ?? 0) ||
      Number(isAllCapsName(a.s.name)) - Number(isAllCapsName(b.s.name)) ||
      a.s.name.localeCompare(b.s.name) ||
      a.s.uid.localeCompare(b.s.uid),
  );
  const next = [...stations];
  for (const { s, index, isCustom, clearance, isExemptOrHub } of ordered) {
    const enabled =
      isCustom ||
      isExemptOrHub ||
      !kept
        .get(clearance)!
        .near(s)
        .some((other) => metersBetween(s, other) < clearance);
    if (enabled) for (const grid of kept.values()) grid.add(s, s);
    if (s.enabled !== enabled) next[index] = { ...s, enabled };
  }
  return next;
}
