import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { pointInPlayAreaMask } from "@/lib/creator/osmGeometry";
import { type CreatorPointItem, thinStationsBySpacing } from "@/lib/creator/overpass";
import type { StationTypeId } from "@/lib/creator/presets";

/** Why a station or place is left out of the game. */
export type OffReason =
  | "user" // switched off by hand
  | "area" // outside the play area
  | "mode" // its kind of transport isn't chosen
  | "unserved" // no line stops there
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
  /** Renamed or moved by hand: a new download keeps the edit. */
  nameEdited?: boolean;
  moved?: boolean;
}

export interface StationRules {
  modes: StationTypeId[];
  /** Least distance between two stations in meters; 0 keeps all. */
  spacing: number;
  /** Spacing never leaves out train, S-Bahn or metro stations. */
  keepRail: boolean;
}

/** The item with this state; the same object when nothing changes, so the map redraws only what did. */
export function withOff<T extends Curated>(item: T, off: OffReason | undefined): T {
  if (item.enabled === !off && item.off === off) return item;
  const next = { ...item, enabled: !off, off };
  if (!off) delete next.off;
  return next;
}

/** Whether the user decided on this item, so that rules leave it alone. */
const decided = (item: Curated) => item.pinned || item.off === "user";

const sameItems = <T>(before: readonly T[], after: T[]): T[] =>
  before.length === after.length && after.every((item, i) => item === before[i])
    ? (before as T[])
    : after;

/** Applies the play area and the station rules to every station not decided by hand. */
export function curateStations(
  stations: CreatorPointItem[],
  rules: StationRules,
  area: PlayAreaFeatureCollection | null,
): CreatorPointItem[] {
  const modes = new Set(rules.modes);
  const reasonOf = (s: CreatorPointItem): OffReason | undefined => {
    if (area && !s.custom && !pointInPlayAreaMask(s.lng, s.lat, area)) return "area";
    if (s.off === "user") return "user";
    if (s.pinned || s.custom) return undefined;
    if (s.modes && !s.modes.some((m) => modes.has(m))) return "mode";
    return s.unserved ? "unserved" : undefined;
  };
  const reasons = stations.map(reasonOf);
  if (rules.spacing > 0) {
    const isHeavy = (s: CreatorPointItem) => (s.modePriority ?? 0) >= 4;
    const index = stations.flatMap((_, i) => (reasons[i] ? [] : [i]));
    const { stations: thinned } = thinStationsBySpacing(
      index.map((i) => {
        const s = stations[i];
        const keep = s.custom || s.pinned || (rules.keepRail && isHeavy(s));
        return { ...s, enabled: true, custom: keep };
      }),
      { minSpacingMeters: rules.spacing },
    );
    thinned.forEach((s, n) => {
      if (!s.enabled) reasons[index[n]] = "spacing";
    });
  }
  return sameItems(
    stations,
    stations.map((s, i) => withOff(s, reasons[i])),
  );
}

interface Place extends Curated {
  geometry: { type: string; coordinates: unknown };
  extra?: boolean;
  /** Placed or loaded by hand, rather than downloaded. */
  originalId?: string | number;
}

/**
 * Applies the play area and the "how many" limit to a question's places.
 * They are listed best first, so the limit keeps the best known.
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
      if (p.geometry.type === "Point" && area) {
        const [lng, lat] = p.geometry.coordinates as [number, number];
        if (!pointInPlayAreaMask(lng, lat, area)) return withOff(p, "area");
      }
      if (decided(p)) return withOff(p, p.off === "user" ? "user" : undefined);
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
  { refOf, isOwn, isTwin, position }: MergeRules<T>,
): T[] {
  const own = before.filter(isOwn);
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
        ...(old.nameEdited && { name: old.name, nameEdited: true }),
        ...(old.moved && { ...position(old), moved: true }),
        ...("tier" in old && { tier: old.tier }),
        ...(old.pinned && { pinned: true }),
        ...(old.off === "user" && { enabled: false, off: "user" as const }),
      };
    });
  return [...own, ...fresh];
}

export interface MergeRules<T> {
  refOf: (item: T) => string | undefined;
  /** Whether the item was made by hand or loaded from a file. */
  isOwn: (item: T) => boolean;
  isTwin: (own: T, fetched: T) => boolean;
  position: (item: T) => Partial<T>;
}
