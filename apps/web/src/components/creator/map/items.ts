import { hasIcons } from "@/components/creator/map/pinLooks";
import { PIN_RADIUS, SELECTED_RADIUS } from "@/components/creator/map/sprites";
import { screenX, screenY, type View, worldX, worldY } from "@/components/creator/map/world";
import { playedKinds } from "@/lib/creator/assemble";
import { metersBetween } from "@/lib/creator/sources/grid";
import {
  type CreatorAction,
  type CreatorDoc,
  type Layer,
  type Place,
  railPlaceOf,
  railQuestion,
  type Station,
} from "@/lib/creator/state/doc";
import type { CreatorUi, Selection, Tool } from "@/lib/creator/state/store";

/** A station, or with a `layerId` a place of that question. */
export interface ItemRef {
  uid: string;
  layerId?: string;
}

type Position = [lng: number, lat: number];
interface Shown extends Pick<CreatorUi, "panel" | "highlight" | "showRemoved" | "tool"> {
  selection: Pick<Selection, "places">;
  /** Whether the places of all questions are on the map. */
  hasPlaces: boolean;
  /** The question places were last added to by hand. */
  workedOn: string | null;
}

export const placePosition = (place: Pick<Place, "geometry">) =>
  place.geometry.coordinates as Position;

export function findItem(
  doc: Pick<CreatorDoc, "stations" | "layers">,
  { uid, layerId }: ItemRef,
): { item: Station | Place; at: Position; layer?: Layer } | null {
  if (!layerId) {
    const item = doc.stations.find((s) => s.uid === uid);
    return item ? { item, at: [item.lng, item.lat] } : null;
  }
  const layer = doc.layers.find((l) => l.id === layerId);
  const item = layer?.items.find((p) => p.uid === uid);
  return item ? { item, at: placePosition(item), layer } : null;
}

// ── Selection ──────────────────────────────────────────────────────────────

export const selectionOf = ({ uid, layerId }: ItemRef): Selection =>
  layerId ? { stations: [], places: { [layerId]: [uid] } } : { stations: [uid], places: {} };

/** What is selected of one kind each, the stations first. */
export const selectedKinds = ({ stations, places }: Selection) => [
  ...(stations.length ? [{ layerId: undefined, uids: stations }] : []),
  ...Object.entries(places).flatMap(([layerId, uids]) => (uids.length ? [{ layerId, uids }] : [])),
];

export const hasSelection = (selection: Selection) => selectedKinds(selection).length > 0;

/** The selected item when it is the only one. */
export function onlySelected(selection: Selection): ItemRef | null {
  const [first, ...rest] = selectedKinds(selection);
  return first?.uids.length === 1 && !rest.length
    ? { uid: first.uids[0], layerId: first.layerId }
    : null;
}

export const isSelected = ({ stations, places }: Selection, { uid, layerId }: ItemRef) =>
  (layerId ? (places[layerId] ?? []) : stations).includes(uid);

export function addSelected(a: Selection, b: Selection): Selection {
  const join = (x: string[] = [], y: string[] = []) => [...new Set([...x, ...y])];
  const layerIds = Object.keys({ ...a.places, ...b.places });
  return {
    stations: join(a.stations, b.stations),
    places: Object.fromEntries(layerIds.map((id) => [id, join(a.places[id], b.places[id])])),
  };
}

export function toggleSelected(selection: Selection, ref: ItemRef): Selection {
  if (!isSelected(selection, ref)) return addSelected(selection, selectionOf(ref));
  const without = (uids: string[]) => uids.filter((uid) => uid !== ref.uid);
  return ref.layerId
    ? {
        ...selection,
        places: { ...selection.places, [ref.layerId]: without(selection.places[ref.layerId]) },
      }
    : { ...selection, stations: without(selection.stations) };
}

// ── What is on the map ─────────────────────────────────────────────────────

/** The question being looked at: the open one, else the one pointed at. */
export const focusedLayer = (
  doc: Pick<CreatorDoc, "layers">,
  { panel, highlight }: Pick<Shown, "panel" | "highlight">,
): Layer | undefined => {
  const id = panel.id === "question" ? panel.layerId : highlight?.layerId;
  return id === undefined ? undefined : doc.layers.find((l) => l.id === id);
};

/** The questions whose places are on the map: the one looked at or worked on, or all that are asked. */
export function shownPlaces(doc: Pick<CreatorDoc, "layers">, ui: Shown): Layer[] {
  const { panel, tool, selection, hasPlaces, workedOn } = ui;
  const focused = focusedLayer(doc, ui);
  const isWorkedOn = ({ id }: Layer) =>
    (workedOn === id && panel.id !== "question") ||
    selection.places[id]?.length > 0 ||
    (tool.id === "place" && tool.layerId === id);
  return doc.layers.filter(
    (l) =>
      l.family === "points" &&
      (l === focused ||
        isWorkedOn(l) ||
        (hasPlaces && panel.id !== "question" && playedKinds(l).length > 0)),
  );
}

const isShownStation = (s: Station, { showRemoved }: Pick<Shown, "showRemoved">) =>
  s.enabled || (showRemoved && s.off === "user");

/** Everything in the game that is on the map and in the wanted part of it. */
export function itemsWhere(
  doc: CreatorDoc,
  ui: Shown,
  isWanted: (lng: number, lat: number) => boolean,
): Selection {
  const places = shownPlaces(doc, ui).flatMap((l): [string, string[]][] => {
    const uids = l.items.filter((p) => p.enabled && isWanted(...placePosition(p)));
    return uids.length ? [[l.id, uids.map((p) => p.uid)]] : [];
  });
  return {
    stations: doc.stations.filter((s) => s.enabled && isWanted(s.lng, s.lat)).map((s) => s.uid),
    places: Object.fromEntries(places),
  };
}

/** How far from its middle a dot counts as hit: the small ones are hard to hit otherwise. */
const DOT_RADIUS = 7;

/** The item at a point on the map: the one drawn there, else the nearest within `reach` pixels. */
export function itemAt(
  doc: CreatorDoc,
  ui: Shown & { selection: Selection },
  view: View,
  [x, y]: [number, number],
  reach: number,
): ItemRef | null {
  let nearest: ItemRef | null = null;
  let least = Infinity;
  const furthest = Math.max(reach, PIN_RADIUS);
  const consider = (lng: number, lat: number, radius: number, handicap: number, ref: ItemRef) => {
    const dx = screenX(view, worldX(lng)) - x;
    if (Math.abs(dx) > furthest) return;
    const distance = Math.hypot(dx, screenY(view, worldY(lat)) - y);
    const isOn = distance <= radius;
    if (!isOn && distance > reach) return;
    const rank = distance + handicap + (isOn ? 0 : 2 * furthest);
    if (rank >= least) return;
    least = rank;
    nearest = ref;
  };
  const chosen = new Set(ui.selection.stations);
  for (const s of doc.stations) {
    const radius = chosen.has(s.uid) ? SELECTED_RADIUS : DOT_RADIUS;
    if (isShownStation(s, ui)) consider(s.lng, s.lat, radius, 0, { uid: s.uid });
  }
  const focused = focusedLayer(doc, ui);
  for (const layer of shownPlaces(doc, ui)) {
    // Stations are drawn above places, except those of the question looked at.
    const handicap = layer === focused ? -2 : 2;
    const places = layer.items.filter((p) => p.enabled);
    const isPin = hasIcons(view.zoom, layer === focused, places.length);
    const radius = isPin ? PIN_RADIUS : DOT_RADIUS;
    for (const p of places) {
      consider(...placePosition(p), radius, handicap, { uid: p.uid, layerId: layer.id });
    }
  }
  return nearest && ofOnePin(doc, ui, nearest);
}

/** The place of a train station in the question about them, where it is drawn on the station. */
function placeOn(doc: CreatorDoc, station: Station): Required<ItemRef> | null {
  const trains = railQuestion(doc);
  if (!trains) return null;
  const place = { uid: railPlaceOf(station.uid), layerId: trains.id };
  const found = findItem(doc, place);
  if (!found?.item.enabled) return null;
  return station.lng === found.at[0] && station.lat === found.at[1] ? place : null;
}

/**
 * A train station and its place on it look like one pin. It is the station, unless just the
 * place is selected or its question is looked at.
 */
function ofOnePin(doc: CreatorDoc, ui: Shown & { selection: Selection }, ref: ItemRef): ItemRef {
  const trains = railQuestion(doc);
  if (!trains || focusedLayer(doc, ui) === trains) return ref;
  if (ref.layerId && ref.layerId !== trains.id) return ref;
  const station = doc.stations.find((s) => (ref.layerId ? railPlaceOf(s.uid) : s.uid) === ref.uid);
  const place = station && isShownStation(station, ui) && placeOn(doc, station);
  if (!place) return ref;
  const { selection } = ui;
  const isJustPlace = isSelected(selection, place) && !isSelected(selection, station);
  return isJustPlace ? place : { uid: station.uid };
}

/** Adds the pin to what is selected or takes it out, a train station with its place on it. */
export function togglePin(doc: CreatorDoc, selection: Selection, ref: ItemRef): Selection {
  const next = toggleSelected(selection, ref);
  if (ref.layerId || !isSelected(selection, ref)) return next;
  const station = doc.stations.find((s) => s.uid === ref.uid);
  const place = station && placeOn(doc, station);
  return place && isSelected(next, place) ? toggleSelected(next, place) : next;
}

// ── Changes ────────────────────────────────────────────────────────────────

export const switchAction = (selection: Selection, on: boolean): CreatorAction => ({
  type: "all",
  actions: selectedKinds(selection).map(({ layerId, uids }) =>
    layerId ? { type: "places/on", id: layerId, uids, on } : { type: "stations/on", uids, on },
  ),
});

/** Leaves out all others of the kinds that are selected. */
export function keepOnlyAction(doc: CreatorDoc, selection: Selection): CreatorAction {
  const others = (items: { uid: string; enabled: boolean }[], kept: string[]) => {
    const keep = new Set(kept);
    return items.filter((item) => item.enabled && !keep.has(item.uid)).map((item) => item.uid);
  };
  return switchAction(
    {
      stations: selection.stations.length ? others(doc.stations, selection.stations) : [],
      places: Object.fromEntries(
        doc.layers.flatMap((l) =>
          selection.places[l.id]?.length ? [[l.id, others(l.items, selection.places[l.id])]] : [],
        ),
      ),
    },
    false,
  );
}

/**
 * Puts what is selected at a place, or moves all of it `by` some degrees. Moved
 * by hand counts as chosen by hand, so no rule drops it for being too close to another.
 */
export function moveAction(
  doc: CreatorDoc,
  selection: Selection,
  patch: { at: Position } | { by: Position },
): CreatorAction {
  const trains = railQuestion(doc)?.id;
  // Those go along with their stations already.
  const along = new Set(selection.stations.map(railPlaceOf));
  const actions = selectedKinds(selection).flatMap(({ layerId, uids }): CreatorAction[] => {
    if (!layerId) {
      return [
        { type: "stations/edit", uids, patch },
        { type: "stations/on", uids, on: true },
      ];
    }
    const own = layerId === trains ? uids.filter((uid) => !along.has(uid)) : uids;
    return [
      { type: "places/edit", id: layerId, uids: own, patch },
      { type: "places/on", id: layerId, uids, on: true },
    ];
  });
  return { type: "all", actions };
}

/** Further apart than this, stations aren't parts of one. */
const JOIN_WITHIN_METERS = 1000;

/** Makes one station of several near each other: the most important one stays. */
export function joining(
  doc: Pick<CreatorDoc, "stations">,
  selection: Selection,
): { kept: Station; action: CreatorAction } | null {
  if (selectedKinds(selection).some((k) => k.layerId)) return null;
  const chosen = new Set(selection.stations);
  const [kept, ...others] = doc.stations
    .filter((s) => chosen.has(s.uid))
    .sort(
      (a, b) =>
        (b.modePriority ?? 0) - (a.modePriority ?? 0) || (b.importance ?? 0) - (a.importance ?? 0),
    );
  if (!others.length || others.some((s) => metersBetween(s, kept) > JOIN_WITHIN_METERS))
    return null;
  const action: CreatorAction = {
    type: "all",
    actions: [
      { type: "stations/on", uids: others.map((s) => s.uid), on: false },
      { type: "stations/on", uids: [kept.uid], on: true },
    ],
  };
  return { kept, action };
}

export const renameAction = ({ uid, layerId }: ItemRef, name: string | null): CreatorAction =>
  layerId
    ? { type: "places/edit", id: layerId, uids: [uid], patch: { name } }
    : { type: "stations/edit", uids: [uid], patch: { name } };

/** "10 stations", "4 places" or, when mixed, "14 items". */
export function countText(selection: Selection): string {
  const kinds = selectedKinds(selection);
  const count = kinds.reduce((sum, { uids }) => sum + uids.length, 0);
  const isStations = kinds.every((k) => !k.layerId);
  const isPlaces = kinds.every((k) => k.layerId);
  const noun = isStations ? "station" : isPlaces ? "place" : "item";
  return `${count.toLocaleString("en")} ${noun}${count === 1 ? "" : "s"}`;
}

/** "Hardbrücke" or "10 stations". */
export function nameSelected(doc: CreatorDoc, selection: Selection): string {
  const only = onlySelected(selection);
  return (only && findItem(doc, only)?.item.name) || countText(selection);
}

/** Removes what is selected. */
export const removal = (doc: CreatorDoc, selection: Selection) => ({
  action: switchAction(selection, false),
  label: `${nameSelected(doc, selection)} removed`,
});

// ── Placing ────────────────────────────────────────────────────────────────

/** Somewhere a pin can snap to. */
export interface Spot {
  name: string;
  lng: number;
  lat: number;
}

/** A station or place that is left out, but could be in the game. */
export interface Candidate extends ItemRef, Spot {}

/** What the tool could bring back instead of making a new one. */
export function candidatesFor(
  doc: Pick<CreatorDoc, "stations" | "layers">,
  tool: Tool,
): Candidate[] {
  const isCandidate = (item: Station | Place) => !item.enabled && item.off !== "area";
  if (tool.id === "station") return doc.stations.filter(isCandidate);
  if (tool.id !== "place") return [];
  const layer = doc.layers.find((l) => l.id === tool.layerId);
  return (layer?.items ?? []).filter(isCandidate).map((p) => {
    const [lng, lat] = placePosition(p);
    return { uid: p.uid, layerId: layer!.id, name: p.name, lng, lat };
  });
}

/** Everything a pin about to be dropped can snap to. */
export const spotsFor = (
  doc: Pick<CreatorDoc, "stations" | "layers">,
  tool: Tool,
  found: Spot | null,
): (Spot & Partial<ItemRef>)[] => [...candidatesFor(doc, tool), ...(found ? [found] : [])];

/** The nearest spot within `reach` pixels, for a pin about to be dropped there. */
export function spotAt<T extends Spot>(
  spots: readonly T[],
  view: View,
  { x, y }: { x: number; y: number },
  reach = 14,
): T | undefined {
  let nearest: T | undefined;
  let least = reach;
  for (const spot of spots) {
    const dx = screenX(view, worldX(spot.lng)) - x;
    if (Math.abs(dx) >= least) continue;
    const distance = Math.hypot(dx, screenY(view, worldY(spot.lat)) - y);
    if (distance >= least) continue;
    least = distance;
    nearest = spot;
  }
  return nearest;
}
