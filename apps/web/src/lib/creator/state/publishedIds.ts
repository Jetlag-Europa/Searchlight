import type { GameDefinition } from "@searchlight/shared";

import { playedKinds } from "@/lib/creator/assemble";
import { Grid, type LngLat, metersBetween } from "@/lib/creator/sources/grid";
import { type CreatorDoc, isSameStation, type Layer } from "@/lib/creator/state/doc";

type Id = string | number;
/** By uid. */
type Ids = Record<string, Id>;

/** The ids that zones and places have or had in the hosted game. */
export interface PublishedIds {
  zones: Ids;
  /** By question, see `keyOf`. */
  places: Record<string, Ids>;
}

interface Item {
  uid: string;
  name: string;
  originalId?: Id;
}

/** A question downloaded again after it was removed is the same one. */
const keyOf = (layer: Layer) => layer.source?.key ?? layer.id;

const originalIds = (items: readonly Item[]): Ids =>
  Object.fromEntries(
    items.flatMap((i) => (i.originalId === undefined ? [] : [[i.uid, i.originalId]])),
  );

/** All ids the game this map updates has or had, as far as the map knows. */
function knownIds({ replaces }: CreatorDoc): PublishedIds {
  const { before, ids } = replaces ?? {};
  const shapes = (before?.extraZones ?? []).flatMap(({ id }) =>
    id === undefined ? [] : [[`shape-${id}`, id]],
  );
  const places = { ...ids?.places };
  for (const layer of before?.layers ?? []) {
    places[keyOf(layer)] = { ...originalIds(layer.items), ...places[keyOf(layer)] };
  }
  return {
    zones: {
      ...Object.fromEntries(shapes),
      ...originalIds(before?.stations ?? []),
      ...ids?.zones,
    },
    places,
  };
}

/** Far enough for `isSameStation`. */
const TWIN_METERS = 700;

/**
 * The items with their published ids as `originalId`. One that a new download has under
 * another uid takes over the id of the one it stands for.
 */
function withIds<T extends Item>(
  items: readonly T[],
  ids: Ids,
  before: readonly T[],
  spotOf: (item: T) => (LngLat & { name: string }) | null,
): T[] {
  const idOf = (item: T): Id | undefined => ids[item.uid] ?? item.originalId;
  const here = new Set(items.map((item) => item.uid));
  const gone = new Grid<T>(TWIN_METERS);
  for (const item of before) {
    const spot = spotOf(item);
    if (spot && !here.has(item.uid) && idOf(item) !== undefined) gone.add(spot, item);
  }
  // The closest first, each for one: two stations of the same name keep their own.
  const pairs = items.flatMap((item) => {
    const spot = idOf(item) === undefined ? spotOf(item) : null;
    if (!spot) return [];
    return gone.near(spot).flatMap((other) => {
      const old = spotOf(other)!;
      return isSameStation(old, spot) ? [{ item, other, meters: metersBetween(old, spot) }] : [];
    });
  });
  const twins = new Map<T, T>();
  const taken = new Set<T>();
  for (const { item, other } of pairs.sort((a, b) => a.meters - b.meters)) {
    if (twins.has(item) || taken.has(other)) continue;
    twins.set(item, other);
    taken.add(other);
  }
  return items.map((item) => {
    const twin = twins.get(item);
    const originalId = twin ? idOf(twin) : idOf(item);
    return originalId === item.originalId ? item : { ...item, originalId };
  });
}

/** What the game is made of, with the ids it had when it was last added or updated. */
export function withPublishedIds(doc: CreatorDoc): Pick<CreatorDoc, "stations" | "layers"> & {
  /** Not for others: a session may have a zone switched off that is gone for now. */
  takenIds: { zones: Id[]; places: Map<string, Id[]> };
} {
  const { stations, layers, replaces } = doc;
  const known = knownIds(doc);
  const placesOf = (layer: Layer) => known.places[keyOf(layer)] ?? {};
  const before = new Map(replaces?.before?.layers.map((l) => [keyOf(l), l.items]));
  return {
    stations: withIds(stations, known.zones, replaces?.before?.stations ?? [], (s) => s),
    layers: layers.map((layer) => ({
      ...layer,
      items: withIds(layer.items, placesOf(layer), before.get(keyOf(layer)) ?? [], (p) => {
        if (p.geometry.type !== "Point") return null;
        const [lng, lat] = p.geometry.coordinates;
        return { name: p.name, lng, lat };
      }),
    })),
    takenIds: {
      zones: Object.values(known.zones),
      places: new Map(layers.map((l) => [l.id, Object.values(placesOf(l))])),
    },
  };
}

/** The ids after `doc` was sent as `game`: it has the zones and places in the map's order. */
export function idsAfter(doc: CreatorDoc, game: GameDefinition): PublishedIds {
  const { zones, places } = knownIds(doc);
  const idsOf = (items: readonly (Item & { enabled: boolean })[], sent: { id?: Id }[]): Ids =>
    Object.fromEntries(items.filter((i) => i.enabled).map((item, n) => [item.uid, sent[n].id!]));
  for (const { name, data } of game.features ?? []) {
    const layer = doc.layers.find((l) => l.name.trim() === name && playedKinds(l).length > 0);
    if (!layer) continue;
    places[keyOf(layer)] = { ...places[keyOf(layer)], ...idsOf(layer.items, data.features) };
  }
  return {
    zones: { ...zones, ...idsOf(doc.stations, game.hidingZones.features.features) },
    places,
  };
}
