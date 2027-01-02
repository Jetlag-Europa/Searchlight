import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import type { StationTypeId } from "@/lib/creator/presets";
import { type ServiceKind, serviceKindOf } from "@/lib/creator/sources/departures/service";
import { isTicketId } from "@/lib/creator/sources/fareZones/service";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import type { CreatorPointItem } from "@/lib/creator/sources/types";
import {
  clearanceOf,
  hubsOf,
  isSpacingActive,
  modeRankMap,
  rankOfStation,
  thinStationsBySpacing,
} from "@/lib/creator/spacing";

/** Why a station or place is left out of the game. */
export type OffReason =
  | "user" // switched off by hand
  | "area" // outside the play area
  | "mode" // its kind of transport isn't chosen
  | "fare" // not covered by the chosen fare zones and tickets
  | "unserved" // no line stops there
  | "rare" // too few departures at the time of the game
  | "unlisted" // in no timetable, where those are to be left out
  | "spacing" // too close to a more important station
  | "extra" // doesn't look like the real thing
  | "limit"; // beyond the question's "how many"

/** What stations and places share. Nothing is ever deleted: left out ones stay listed. */
export interface Curated {
  enabled: boolean;
  /** Set only when `enabled` is false. */
  off?: OffReason;
  /** Switched on by hand: no rule may leave it out, except the play area. */
  pinned?: boolean;
  /** Switched off by hand: stays out, also after the play area excluded it for a while. */
  removed?: boolean;
  /** Renamed or moved by hand: a new download keeps the edit. */
  nameEdited?: boolean;
  /** The name before it was changed by hand. */
  originalName?: string;
  moved?: boolean;
  /** Moved out of the play area by hand, so it may be there. */
  outside?: boolean;
}

/** The time of a game, for which departures are counted. */
export interface DepartureWindow {
  /** "2027-03-20" */
  date: string;
  /** Minutes of that day; `until` isn't part of it, and at most 24:00. */
  from: number;
  until: number;
  /** The day to go by where the timetable isn't out yet; chosen by the app when left out. */
  basedOn?: string;
}

/** How often something has to leave a station. */
export interface DepartureRule extends DepartureWindow {
  /** Minutes between two departures at most, on average unless it is `strict`; 0 for any. */
  every: number;
  /** No single wait may be longer either. */
  strict?: true;
  /** The same for kinds of transport that differ. */
  everyBy?: Partial<Record<ServiceKind, number>>;
  /** Stations in no timetable are left out, too. */
  onlyListed?: true;
}

/** What leaves at the time of the rule, each in the direction that is best for it. */
export interface DepartureCount {
  count: number;
  /** The longest time without a departure, also before the first and after the last one. */
  longestWait: number;
}

/** By kind of transport. Null where no timetable has it, and missing when it wasn't looked up. */
export type DepartureCounts = Partial<Record<ServiceKind, DepartureCount | null>>;

export const isSameWindow = (a: DepartureWindow, b: DepartureWindow): boolean =>
  a.date === b.date && a.from === b.from && a.until === b.until && a.basedOn === b.basedOn;

const limitFor = ({ every, everyBy }: DepartureRule, kind: ServiceKind) => everyBy?.[kind] ?? every;

/** Whether the rule leaves out anything. */
export const isLimiting = (rule: DepartureRule | undefined): rule is DepartureRule =>
  rule !== undefined &&
  (rule.every > 0 || rule.onlyListed || Object.values(rule.everyBy ?? {}).some((n) => n > 0));

/**
 * Why a station doesn't have enough departures, if so. Any of its chosen kinds of transport is enough,
 * and what wasn't looked up is no reason to leave it out.
 */
export function lackOfDepartures(
  { modes, departures }: Pick<CreatorPointItem, "modes" | "departures">,
  rule: DepartureRule | undefined,
  chosen: ReadonlySet<StationTypeId>,
): "rare" | "unlisted" | undefined {
  if (!departures || !rule) return undefined;
  // Nobody knows what stops at the stations of a loaded game.
  const kinds = modes
    ? modes.filter((mode) => chosen.has(mode)).map(serviceKindOf)
    : (Object.keys(departures) as ServiceKind[]);
  const isEnough = (kind: ServiceKind) => {
    const own = departures[kind];
    if (own === undefined) return true;
    if (own === null) return false;
    const { count, longestWait } = own;
    const every = limitFor(rule, kind);
    if (every > 0 && rule.strict) return count > 0 && longestWait <= every;
    // An hourly train has 7 departures in 7.5 hours.
    return every === 0 || count >= Math.max(1, Math.floor((rule.until - rule.from) / every));
  };
  if (kinds.some(isEnough)) return undefined;
  return kinds.length === 0 || kinds.some((kind) => departures[kind] === null)
    ? "unlisted"
    : "rare";
}

export interface StationRules {
  modes: StationTypeId[];
  /** Ids of the chosen fare zones and tickets; none means all stations. */
  fareZones?: readonly string[];
  departures?: DepartureRule;
  /** Least distance between two stations in meters; 0 keeps all unless overridden in `spacingBy`. */
  spacing: number;
  /** Legacy shorthand: when true, train and metro stations default to exempt (`0`) unless overridden in `spacingBy`. */
  keepRail: boolean;
  /**
   * Per-kind minimum spacing in meters, overriding `spacing` (and `keepRail`):
   * `0` = always keep (exempt), `> 0` = custom spacing, omitted = inherit `spacing` (or `0` for rail/metro when `keepRail`).
   */
  spacingBy?: Partial<Record<ServiceKind, number>>;
  /** Precedence order when spacing chooses between kinds, most important first. */
  modeOrder?: readonly ServiceKind[];
  /** Keep the busiest hubs of each spaced kind even when closer than spacing. Defaults to true. */
  keepHubs?: boolean;
  /** Chosen by the app, which may still change them; not once the user did. */
  auto?: boolean;
  /** What they were before the app left out stations of a larger area, for when it gets smaller. */
  unthinned?: Pick<StationRules, "modes" | "spacing" | "keepRail">;
}

/** The item with this state; the same object when nothing changes, so the map redraws only what did. */
function withOff<T extends Curated>(item: T, off: OffReason | undefined): T {
  if (item.enabled === !off && item.off === off) return item;
  const next = { ...item, enabled: !off, off };
  if (!off) delete next.off;
  return next;
}

/** Whether the user decided on this item, so that rules leave it alone. */
const decided = (item: Curated) => item.pinned || item.removed;

const sameItems = <T>(before: readonly T[], after: T[]): T[] =>
  before.length === after.length && after.every((item, i) => item === before[i])
    ? (before as T[])
    : after;

/**
 * Without the zones of another area, which would leave no station here. A ticket always counts:
 * where it covers nothing, there is nowhere to go with it.
 */
function fareZonesAmong(
  stations: readonly CreatorPointItem[],
  { fareZones = [] }: StationRules,
): string[] {
  if (fareZones.length === 0) return [];
  const here = new Set(stations.flatMap((s) => s.fareZones ?? []));
  return fareZones.filter((zone) => here.has(zone) || isTicketId(zone));
}

/** Ids of the chosen fare zones and tickets that count here; none means all stations. */
export const chosenFareZones = ({
  stations,
  stationRules,
}: {
  stations: readonly CreatorPointItem[];
  stationRules: StationRules;
}): string[] =>
  fareZonesAmong(
    stations.filter((s) => s.off !== "area"),
    stationRules,
  );

/**
 * Applies the play area and the station rules to every station not decided by
 * hand. Without `respace`, those left out for the spacing stay so and no others
 * join them: changing one station by hand must not swap its neighbours. With
 * "gaps", others only join where there is room beside those in the game.
 */
export function curateStations(
  stations: CreatorPointItem[],
  rules: StationRules,
  area: PlayAreaFeatureCollection | null,
  respace: boolean | "gaps" = true,
): CreatorPointItem[] {
  const modes = new Set(rules.modes);
  const isOutside = (s: CreatorPointItem) =>
    area !== null && !s.custom && !s.outside && !pointInPlayAreaMask(s.lng, s.lat, area);
  const outside = stations.map(isOutside);
  const zones = new Set(
    fareZonesAmong(
      stations.filter((_, i) => !outside[i]),
      rules,
    ),
  );
  const hasZones = [...zones].some((id) => !isTicketId(id));
  /** Unknown zones are no reason to leave a station out. */
  const isCovered = ({ fareZones, tickets = [] }: CreatorPointItem) =>
    tickets.some((id) => zones.has(id)) ||
    (fareZones ? fareZones.some((id) => zones.has(id)) : hasZones);
  const reasonOf = (s: CreatorPointItem, i: number): OffReason | undefined => {
    if (outside[i]) return "area";
    if (s.removed) return "user";
    if (s.pinned || s.custom) return undefined;
    if (s.modes && !s.modes.some((m) => modes.has(m))) return "mode";
    // Before "fare", which is only for stations that could be in the game.
    if (s.unserved) return "unserved";
    if (zones.size > 0 && !isCovered(s)) return "fare";
    const lack = lackOfDepartures(s, rules.departures, modes);
    if (lack === "rare" || (lack && rules.departures?.onlyListed)) return lack;
    return !respace && s.off === "spacing" ? "spacing" : undefined;
  };
  const reasons = stations.map(reasonOf);
  if (respace && isSpacingActive(rules)) {
    // One taken out by hand keeps its place, or the next best would turn up there.
    const index = stations.flatMap((_, i) => (reasons[i] && reasons[i] !== "user" ? [] : [i]));
    const clearances = index.map((i) => clearanceOf(stations[i], rules, modes));
    const maxClearance = clearances.reduce((max, c) => Math.max(max, c), 0);
    if (maxClearance > 0) {
      let hubUids: Set<string> | undefined;
      if (rules.keepHubs !== false) {
        const ranks = modeRankMap(rules.modeOrder);
        const near = new Grid<CreatorPointItem>(maxClearance / 2);
        index.forEach((i, n) => {
          if (clearances[n] === 0) near.add(stations[i], stations[i]);
        });
        const clearanceByStation = new Map(index.map((i, n) => [stations[i], clearances[n]]));
        const isBeside = (s: CreatorPointItem) => {
          const half = (clearanceByStation.get(s) ?? rules.spacing) / 2;
          const rank = rankOfStation(s, ranks, modes);
          return (
            half > 0 &&
            near
              .near(s)
              .some(
                (other) =>
                  rankOfStation(other, ranks, modes) >= rank && metersBetween(s, other) < half,
              )
          );
        };
        // The busiest of those that could go, without the tram stop in front of a higher-priority station.
        const others = index.filter((_, n) => clearances[n] > 0).map((i) => stations[i]);
        hubUids = new Set([...hubsOf(others)].filter((s) => !isBeside(s)).map((s) => s.uid));
      }
      const thinned = thinStationsBySpacing(
        index.map((i) => {
          const s = stations[i];
          const isIn = respace === "gaps" && s.enabled;
          const keep = isIn || s.custom || s.pinned;
          return { ...s, enabled: true, custom: keep };
        }),
        {
          spacing: rules.spacing,
          spacingBy: rules.spacingBy,
          modeOrder: rules.modeOrder,
          keepRail: rules.keepRail,
          chosenModes: modes,
          hubUids,
        },
      );
      thinned.forEach((s, n) => {
        if (!s.enabled) reasons[index[n]] ??= "spacing";
      });
    }
  }
  return sameItems(
    stations,
    stations.map((s, i) => withOff(s, reasons[i])),
  );
}

interface Place extends Curated {
  geometry: { type: string; coordinates: unknown };
  extra?: boolean;
  /** Where it was downloaded from; none when made by hand or loaded from a file. */
  ref?: string;
}

/**
 * Applies the play area and the "how many" limit to a question's places. Those
 * made by hand or loaded from a file stay wherever they are. They are listed
 * best first, so the limit keeps the best known.
 */
export function curatePlaces<T extends Place>(
  places: T[],
  limit: number | undefined,
  area: PlayAreaFeatureCollection | null,
): T[] {
  let room = limit ?? Infinity;
  for (const p of places) if (p.pinned && p.enabled) room--;
  return sameItems(
    places,
    places.map((p) => {
      const isOwn = p.pinned && (!p.ref || p.outside);
      if (p.geometry.type === "Point" && area && !isOwn) {
        const [lng, lat] = p.geometry.coordinates as [number, number];
        if (!pointInPlayAreaMask(lng, lat, area)) return withOff(p, "area");
      }
      if (decided(p)) return withOff(p, p.removed ? "user" : undefined);
      if (p.extra) return withOff(p, "extra");
      return withOff(p, room-- > 0 ? undefined : "limit");
    }),
  );
}

/**
 * A new download with the edits made to the last one: names, positions, sizes
 * and what was switched on or off by hand, matched by where an item came from.
 * Items made by hand or loaded from a file stay, and hide their downloaded twin.
 */
export function mergeDownload<T extends Curated & { name: string }>(
  before: readonly T[],
  fetched: readonly T[],
  { refOf, isOwn, isTwin, position, keepsAll }: MergeRules<T>,
): T[] {
  const arrived = new Set(fetched.map(refOf));
  const isEdited = (item: T) =>
    decided(item) || item.nameEdited || item.moved || ("tier" in item && Boolean(item.tier));
  // Edited ones that didn't come again stay too, as when the play area shrinks for a while.
  const stays = (item: T) => isEdited(item) || (keepsAll && item.off !== "area");
  const own = before.filter((item) => isOwn(item) || (stays(item) && !arrived.has(refOf(item))));
  const edited = new Map<string, T>();
  for (const item of before) {
    const ref = refOf(item);
    if (ref && !isOwn(item)) edited.set(ref, item);
  }
  const fresh = fetched
    .filter((item) => !own.some((o) => isTwin(o, item)))
    .map((item) => {
      const old = edited.get(refOf(item) ?? "");
      if (!old) return item;
      return {
        ...item,
        ...(old.nameEdited && { name: old.name, nameEdited: true, originalName: item.name }),
        ...(old.moved && { ...position(old, item), moved: true, outside: old.outside }),
        ...("tier" in old && { tier: old.tier }),
        ...(old.pinned && { pinned: true }),
        ...(old.removed && { removed: true, enabled: false, off: "user" as const }),
      };
    });
  return [...own, ...fresh];
}

interface MergeRules<T> {
  refOf: (item: T) => string | undefined;
  /** Whether the item was made by hand or loaded from a file. */
  isOwn: (item: T) => boolean;
  isTwin: (own: T, fetched: T) => boolean;
  position: (old: T, fetched: T) => Partial<T>;
  /** Also those stay that didn't come again, as something was missing in the download. */
  keepsAll?: boolean;
}
