import type {
  DistanceUnit,
  HidingZoneFeature,
  PlayAreaFeatureCollection,
} from "@searchlight/shared";

import type { AccessDecision, AccessibilityRule } from "@/lib/creator/accessibility";
import type {
  CreatorGeometryLayer,
  LayerSource,
  PreservedGameMetadata,
} from "@/lib/creator/assemble";
import { layerSlugOf } from "@/lib/creator/assemble";
import { RADAR_STEPS, toUsual, ZONE_STEPS } from "@/lib/creator/distance";
import { buildPlayAreaMask, pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { sumFeatureVertices } from "@/lib/creator/geometry/shapes";
import type { CreatorReplaceTarget } from "@/lib/creator/handoff";
import { shareName } from "@/lib/creator/names";
import type { GameScale, StationTypeId } from "@/lib/creator/presets";
import type { AccessibilityLookup } from "@/lib/creator/sources/accessibility";
import type { AccessSourceInfo } from "@/lib/creator/sources/accessibility/service";
import type { CountedDepartures, DepartureDays } from "@/lib/creator/sources/departures";
import type { FareZone } from "@/lib/creator/sources/fareZones/service";
import type { CreatorGeoFeatureItem } from "@/lib/creator/sources/types";
import type { CreatorPointItem } from "@/lib/creator/sources/types";
import {
  type Curated,
  curatePlaces,
  curateStations,
  type DepartureRule,
  isLimiting,
  isSameWindow,
  mergeDownload,
  type StationRules,
} from "@/lib/creator/state/curate";
import type { PublishedIds } from "@/lib/creator/state/publishedIds";

export type Station = CreatorPointItem;
export type Place = CreatorGeoFeatureItem;
export type Layer = CreatorGeometryLayer;

/** Everything the map being made consists of. All of it can be undone. */
export interface CreatorDoc {
  /** Tells maps apart in the list of recent maps. */
  mapId: string;
  name: string;
  /** The game's ID when chosen by hand, else derived from the name. */
  customId: string;
  size: GameScale;
  unit: DistanceUnit;
  radius: number;
  /** Zone sizes other than `radius`, by name. */
  tiers: Record<string, number>;
  /** Radar sizes; `true` offers any size, `false` no radar. */
  radars: number[] | boolean;
  thermometer: boolean;
  stationNameLength: boolean;
  playArea: PlayAreaFeatureCollection | null;
  stations: Station[];
  stationRules: StationRules;
  /** Every fare zone the stations are in, to choose from. Undefined when that isn't known. */
  fareZones?: FareZone[];
  /** The tickets chosen so far, also those that aren't any more. */
  tickets?: FareZone[];
  /** What to know about the days that departures were counted on. */
  departureDays?: DepartureDays;
  /** Modes and source attribution of the regional accessibility dataset(s) loaded for this area. */
  accessibilityInfo?: { coveredModes: StationTypeId[]; sources: AccessSourceInfo[] };
  /** Zones that are shapes rather than a circle around a station. */
  extraZones: HidingZoneFeature[];
  layers: Layer[];
  /** English names where the map data has them. */
  englishNames: boolean;
  /** Its unit and names were set to what is usual in its country, so they are the user's now. */
  isAdapted?: true;
  kml: { maxLayers: number; playArea: boolean; circles: boolean };
  /** Kept from a loaded game. */
  preserved: PreservedGameMetadata | null;
  /** The hosted game this map updates. */
  replaces: ReplacedGame | null;
  /** What is still to come for this play area, or was looked for in vain. */
  downloads?: Download[];
  /** The sizes before the unit was changed, for changing it back to be without loss. */
  converted?: { from: Sizes & { unit: DistanceUnit }; to: Sizes };
}

/** What is measured in the map's unit. */
type Sizes = Pick<CreatorDoc, "radius" | "tiers" | "radars">;

/**
 * Something to download: "stations", "regions" or what a question is about. Kept
 * with the map, so that it goes on after the page was closed.
 */
export interface Download extends LayerSource {
  name: string;
  /** Nobody asked for it: only added when it suits the map. */
  draft?: true;
  /** There are none in this play area; a larger one may have some. */
  none?: boolean;
  /** It is there, but without these sources, as they didn't answer. */
  lacking?: string[];
}

/** Whether it still has to be downloaded. */
export const isToCome = ({ none, lacking }: Download) => !none && !lacking;

/** Finds out which sets of regions there are, then lists those chosen instead of itself. */
export const REGIONS_KEY = "regions";
const isRegionSet = ({ source }: Layer) => source?.key.startsWith(`${REGIONS_KEY}:`) ?? false;

/** Something to list only in some of the steps: where it was removed, nobody waits for it. */
export type NewDownload = Download & {
  /** Source keys: where one of them is on the map or listed. */
  ifHas?: readonly string[];
  /** Kinds of transport: where one of them is chosen, or it is listed already. */
  ifMode?: readonly StationTypeId[];
};

interface ReplacedGame extends CreatorReplaceTarget {
  /** The map as it was opened, to tell what updating the game changes. */
  before?: CreatorDoc;
  /** What its zones and places are called there: sessions keep zones that are off by their ids. */
  ids?: PublishedIds;
}

/** Settings that are just replaced. */
type Settings = Pick<
  CreatorDoc,
  | "name"
  | "customId"
  | "size"
  | "radius"
  | "tiers"
  | "radars"
  | "thermometer"
  | "stationNameLength"
  | "englishNames"
  | "isAdapted"
  | "kml"
  | "preserved"
  | "replaces"
  | "extraZones"
>;

/** What can be changed on a station or place by hand. */
interface ItemPatch {
  /** `null` brings back the original one. */
  name?: string | null;
  at?: [lng: number, lat: number];
  /** Moves all of them this far, in degrees. */
  by?: [lng: number, lat: number];
  tier?: string | null;
}

export type CreatorAction =
  | { type: "load"; doc: CreatorDoc }
  /** It is on Searchlight as this game now. `preserved` replaces only what it has. */
  | {
      type: "published";
      game: ReplacedGame;
      gameKey: string;
      /** A copy gets a name of its own, unless the user renames it meanwhile. */
      renamed?: { from: string; to: string };
      preserved: PreservedGameMetadata;
    }
  | { type: "set"; patch: Partial<Settings> }
  | { type: "unit"; unit: DistanceUnit }
  /** `outdates`: source keys of the questions that are downloaded again for it. */
  | { type: "area"; playArea: PlayAreaFeatureCollection | null; outdates?: readonly string[] }
  /** Adds what is to come, in place of the one with the key `instead` if given. */
  | { type: "downloads/add"; downloads: NewDownload[]; instead?: string }
  | { type: "downloads/end"; key: string; none: boolean; lacking?: string[] }
  /**
   * `isPartial`: a source didn't answer, so stations that are missing here stay. So do the
   * fare zones when there are none here, as they couldn't be found out.
   */
  | {
      type: "stations/fetched";
      stations: Station[];
      fareZones?: FareZone[];
      /** The ones looked up. What is known of others from before stays. */
      tickets?: FareZone[];
      /** Looked up as well, but didn't come again: only steps that have them use this. */
      others?: Station[];
      /** Bus stops weren't looked up: they keep their fare zones and tickets. */
      withoutBuses?: boolean;
      isPartial?: boolean;
    }
  /** Tells at which stations a ticket is valid, without choosing it. */
  | { type: "stations/ticket"; ticket: FareZone; uids: readonly string[] }
  /** Another rule for departures, with what was counted for it if its time changed. */
  | { type: "stations/departures"; rule: DepartureRule; counted?: CountedDepartures }
  /** What was counted for a rule arrived: only where the rule has the same time, or there is none. */
  | {
      type: "stations/counted";
      rule: DepartureRule;
      counted: CountedDepartures;
      /** Only adds what wasn't known yet, and leaves the other stations as they are. */
      onlyMissing?: true;
    }
  /** Sets or clears the step-free accessibility rule. */
  | { type: "stations/accessibility"; rule: AccessibilityRule | undefined }
  /** Enriches stations with fetched regional accessibility data. */
  | {
      type: "stations/accessibilityData";
      data: AccessibilityLookup;
      onlyMissing?: true;
    }
  /** Sets or clears a host's review verdict and optional player note on one or more stations. */
  | {
      type: "stations/accessDecision";
      uids: readonly string[];
      decision: AccessDecision | undefined;
    }
  | { type: "stations/add"; stations: Station[]; replace?: boolean }
  | { type: "stations/edit"; uids: readonly string[]; patch: ItemPatch }
  | { type: "stations/on"; uids: readonly string[]; on: boolean }
  /** `instead`: only where these are the rules, not in steps with others. */
  | { type: "stations/rules"; patch: Partial<StationRules>; instead?: StationRules }
  /**
   * Adds the layer, or refreshes the one from the same source and keeps its edits.
   * `order` lists source keys, to put it before the ones that come after it there.
   * `ifWanted`: only where it is still waited for, not where it was removed.
   */
  | { type: "layer/fetched"; layer: Layer; order?: readonly string[]; ifWanted?: boolean }
  | { type: "layer/add"; layer: Layer }
  | { type: "layer/edit"; id: string; patch: Partial<Omit<Layer, "id" | "items">> }
  /** `isNone`: this area has none, but a larger one may: it stays listed. */
  | { type: "layer/remove"; id: string; isNone?: boolean }
  /** Swaps the shapes, for example for simpler ones. */
  | { type: "layer/shapes"; id: string; items: Place[]; noOverlaps?: boolean }
  | { type: "places/add"; id: string; places: Place[] }
  | { type: "places/edit"; id: string; uids: readonly string[]; patch: Omit<ItemPatch, "tier"> }
  | { type: "places/on"; id: string; uids: readonly string[]; on: boolean }
  | { type: "places/move"; from: string; to: string; uids: readonly string[] }
  /** Several changes as one step. */
  | { type: "all"; actions: CreatorAction[] };

/** Stations as close as this with the same name are the same one. */
const TWIN_DEGREES = 0.004;
const close = (a: [number, number], b: [number, number]) =>
  Math.abs(a[0] - b[0]) < TWIN_DEGREES * 1.5 && Math.abs(a[1] - b[1]) < TWIN_DEGREES;

/** The uid a station has as a place of the rail station question. */
export const railPlaceOf = (uid: string) => `rail_station-${uid}`;
/** The question whose places are the train stations themselves. */
export const railQuestion = (doc: Pick<CreatorDoc, "layers">): Layer | undefined =>
  doc.layers.find((l) => l.source?.key === "rail_station");

type Spot = Pick<Station, "name" | "lng" | "lat">;
export const isSameStation = (a: Spot, b: Spot): boolean =>
  close([a.lng, a.lat], [b.lng, b.lat]) && shareName(a, b);

const editItems = <T extends { uid: string }>(
  items: T[],
  uids: readonly string[],
  edit: (item: T) => T,
): T[] => {
  const chosen = new Set(uids);
  return items.map((item) => (chosen.has(item.uid) ? edit(item) : item));
};

const renamed = <T extends Curated & { name: string }>(item: T, name: string | null): T => {
  const { originalName = item.name } = item;
  return name === null || name === originalName
    ? { ...item, name: originalName, nameEdited: undefined, originalName: undefined }
    : { ...item, name, nameEdited: true, originalName };
};

type Degrees = [lng: number, lat: number];
const stationPosition = ({ lng, lat }: Station): Degrees => [lng, lat];

/** Where a change puts something that is at `from`; undefined when it doesn't move it. */
const movedTo = ({ at, by }: ItemPatch, from: Degrees): Degrees | undefined =>
  at ?? (by && (from.map((value, i) => Math.round((value + by[i]) * 1e6) / 1e6) as Degrees));

/** What else changes with a position chosen by hand. */
const handPlaced = ([lng, lat]: Degrees, { playArea }: CreatorDoc) => ({
  moved: true,
  outside: (playArea !== null && !pointInPlayAreaMask(lng, lat, playArea)) || undefined,
});

const switched = <T extends { enabled: boolean }>(item: T, on: boolean): T =>
  on
    ? { ...item, enabled: true, off: undefined, pinned: true, removed: undefined }
    : { ...item, enabled: false, off: "user", pinned: undefined, removed: true };

const areSameRules = (a: StationRules, b: StationRules) =>
  a === b || JSON.stringify(a) === JSON.stringify(b);

const curatedStations = (
  doc: CreatorDoc,
  stations = doc.stations,
  { respace = false }: { respace?: boolean | "gaps" } = {},
): CreatorDoc => {
  const next = curateStations(
    stations,
    doc.stationRules,
    doc.playArea,
    respace,
    doc.accessibilityInfo?.coveredModes,
  );
  return next === doc.stations ? doc : { ...doc, stations: next };
};

const withItems = (layer: Layer, items: Place[], doc: CreatorDoc): Layer => {
  const curated =
    layer.family === "points"
      ? curatePlaces(
          items,
          layer.limit,
          doc.playArea && buildPlayAreaMask(doc.playArea, layer.source?.marginKm),
        )
      : items;
  return curated === layer.items
    ? layer
    : { ...layer, items: curated, vertexCount: sumFeatureVertices(curated) };
};

const editLayer = (doc: CreatorDoc, id: string, edit: (layer: Layer) => Layer): CreatorDoc => {
  const layers = doc.layers.map((l) => (l.id === id ? edit(l) : l));
  return { ...doc, layers };
};

/** `name`, or `name 2`, `name 3`… when another layer already uses it. */
export function freeLayerName(layers: readonly Layer[], name: string, exceptId?: string): string {
  const used = new Set(layers.filter((l) => l.id !== exceptId).map((l) => layerSlugOf(l.name)));
  let free = name;
  for (let n = 2; used.has(layerSlugOf(free)); n++) free = `${name} ${n}`;
  return free;
}

const withTickets = (doc: CreatorDoc, tickets: readonly FareZone[] = []): CreatorDoc => {
  const others = doc.tickets?.filter(({ id }) => !tickets.some((ticket) => ticket.id === id)) ?? [];
  return tickets.length > 0 ? { ...doc, tickets: [...others, ...tickets] } : doc;
};

/** What stops at a station. A partial download can get that wrong. */
export const serviceOf = ({ modes, modePriority, importance, lines, unserved }: Station) => ({
  ...{ modes, modePriority, importance, lines, unserved },
});

type StationsFetched = Extract<CreatorAction, { type: "stations/fetched" }>;

/** The fare zones and tickets of a station, as before where they weren't looked up this time. */
function coverageOf(
  now: Station,
  old: Station,
  { fareZones, tickets: lookedUp = [], withoutBuses }: StationsFetched,
): Pick<Station, "fareZones" | "tickets"> {
  if (withoutBuses && now.modes?.[0] === "bus") {
    return { fareZones: old.fareZones, tickets: old.tickets };
  }
  // Such as one chosen after the lookup.
  const unasked = old.tickets?.filter((id) => !lookedUp.some((ticket) => ticket.id === id)) ?? [];
  const tickets = [...(now.tickets ?? []), ...unasked];
  return {
    fareZones: fareZones ? now.fareZones : old.fareZones,
    tickets: tickets.length > 0 ? tickets : undefined,
  };
}

/** The stations that came; what couldn't be found out about them is as before. */
function knownAsBefore(action: StationsFetched, before: readonly Station[]): Station[] {
  const known = new Map(before.map((s) => [s.osmId, s]));
  return action.stations.map((s) => {
    const old = known.get(s.osmId);
    if (!old) return s;
    return {
      ...{ ...s, wikipedias: s.wikipedias ?? old.wikipedias, ...coverageOf(s, old, action) },
      ...(old.departures && { departures: old.departures }),
      // Explicit !== undefined: null means "looked up, no match" and must not drop back to undefined.
      ...(old.accessibility !== undefined && { accessibility: old.accessibility }),
      ...(old.accessDecision && { accessDecision: old.accessDecision }),
    };
  });
}

/** The map's stations, with what was found out about those that didn't come again. */
function othersLookedUp(action: StationsFetched, before: Station[]): Station[] {
  if (!action.others?.length) return before;
  const others = new Map(action.others.map((s) => [s.osmId, s]));
  return before.map((old) => {
    const now = old.custom ? undefined : others.get(old.osmId);
    // The lookup went by this transport, which can be another one in steps to undo.
    return now ? { ...old, ...serviceOf(now), ...coverageOf(now, old, action) } : old;
  });
}

/**
 * Places that couldn't be rated are what they were on the map, and those that were in the
 * game stay ahead of the others.
 */
function ratedAsBefore(places: Place[], before: readonly Place[]): Place[] {
  if (!places.some((p) => p.isUnrated)) return places;
  const known = new Map(before.map((p) => [p.ref, p]));
  const wasOn = (p: Place) => Number(known.get(p.ref)?.enabled ?? false);
  return places
    .map((p) => {
      const old = p.isUnrated && known.get(p.ref);
      return old ? { ...p, extra: old.extra } : p;
    })
    .sort((a, b) => wasOn(b) - wasOn(a));
}

function mergeLayer(
  doc: CreatorDoc,
  { layer: incoming, order = [], ifWanted }: Extract<CreatorAction, { type: "layer/fetched" }>,
): CreatorDoc {
  const known = doc.layers.find((l) => l.source && l.source.key === incoming.source?.key);
  const isListed = doc.downloads?.some((d) => d.key === incoming.source?.key);
  if (ifWanted && !known && !isListed) return doc;
  if (!known) {
    const layer = { ...incoming, name: freeLayerName(doc.layers, incoming.name) };
    const place = order.indexOf(incoming.source?.key ?? "");
    const next =
      place < 0 ? -1 : doc.layers.findIndex((l) => order.indexOf(l.source?.key ?? "") > place);
    const layers = [...doc.layers];
    layers.splice(next < 0 ? layers.length : next, 0, withItems(layer, layer.items, doc));
    return { ...doc, layers };
  }
  const items = mergeDownload(known.items, ratedAsBefore(incoming.items, known.items), {
    refOf: (p) => p.ref,
    isOwn: (p) => !p.ref,
    isTwin: (own, p) =>
      p.geometry.type === "Point" &&
      own.geometry.type === "Point" &&
      close(own.geometry.coordinates, p.geometry.coordinates) &&
      shareName(own, p),
    position: (p) => ({ geometry: p.geometry }),
  });
  return editLayer(doc, known.id, (l) =>
    withItems(
      {
        ...l,
        family: incoming.family,
        source: incoming.source,
        noOverlaps: incoming.noOverlaps,
        isOutdated: undefined,
      },
      items,
      doc,
    ),
  );
}

function inUnit(doc: CreatorDoc, unit: DistanceUnit): CreatorDoc {
  const { radius, tiers, radars, converted } = doc;
  const now: Sizes = { radius, tiers, radars };
  const isBack = converted && (converted.from.unit === "miles") === (unit === "miles");
  if (isBack && JSON.stringify(converted.to) === JSON.stringify(now)) {
    return { ...doc, ...converted.from, converted: undefined };
  }
  const zone = (size: number) => toUsual(size, doc.unit, unit, ZONE_STEPS, 0.1);
  // The cards in miles and in meters match one another only roughly.
  const cards = (share: number) =>
    Array.isArray(radars) ? radars.map((r) => toUsual(r, doc.unit, unit, RADAR_STEPS, share)) : [];
  const usual = cards(0.25);
  const isSame = new Set(usual).size === usual.length;
  const to: Sizes = {
    radius: zone(radius),
    tiers: Object.fromEntries(Object.entries(tiers).map(([name, size]) => [name, zone(size)])),
    // Two sizes never become one card.
    radars: Array.isArray(radars) ? (isSame ? usual : cards(0)) : radars,
  };
  return { ...doc, ...to, unit, converted: { from: { ...now, unit: doc.unit }, to } };
}

/** What is known of the days, with what came for the stations that lacked it. */
const joinedDays = (old: DepartureDays | undefined, more: DepartureDays): DepartureDays => {
  const { substitutes = [], unusual = [] } = old ?? {};
  const known = new Set(substitutes.map(({ operator }) => operator));
  return {
    substitutes: [...substitutes, ...more.substitutes.filter((s) => !known.has(s.operator))],
    unusual: [...new Set([...unusual, ...more.unusual])],
  };
};

function withDepartures(
  doc: CreatorDoc,
  departures: DepartureRule,
  counted?: CountedDepartures,
  respace: true | "gaps" = true,
): CreatorDoc {
  const next = { ...doc, stationRules: { ...doc.stationRules, departures } };
  let { stations } = doc;
  if (counted) {
    const { counts, substitutes, unusual } = counted;
    next.departureDays = { substitutes, unusual };
    const before = doc.stationRules.departures;
    const isSameTime = before && isSameWindow(before, departures);
    stations = stations.map((s) => {
      // Those outside the area weren't counted, and are once they are back in it.
      const old = isSameTime && s.off !== "area" ? s.departures : undefined;
      const own = counts.get(s.uid) ?? old;
      return own === s.departures ? s : { ...s, departures: own };
    });
  }
  // Only when a station comes or goes: others may be next to one that was added by hand.
  const settled = curatedStations(next, stations);
  const isSettled = settled.stations.every((s, i) => s.enabled === doc.stations[i].enabled);
  return isSettled ? settled : curatedStations(next, stations, { respace });
}

export function reduce(doc: CreatorDoc, action: CreatorAction): CreatorDoc {
  switch (action.type) {
    case "load":
      return action.doc;
    case "published":
      return {
        ...doc,
        ...(doc.name === action.renamed?.from && { name: action.renamed.to }),
        customId: action.gameKey,
        preserved: { ...doc.preserved, ...action.preserved },
        replaces: action.game,
      };
    case "set":
      return { ...doc, ...action.patch };
    case "unit":
      return inUnit(doc, action.unit);
    case "area": {
      const next: CreatorDoc = {
        ...doc,
        playArea: action.playArea,
        downloads: undefined,
        // The view a loaded game opened on was made for its own area.
        preserved: doc.preserved && { ...doc.preserved, bounds: undefined, center: undefined },
      };
      return {
        ...curatedStations(next, next.stations, { respace: true }),
        layers: next.layers.map((l) => {
          const isOutdated = l.source && action.outdates?.includes(l.source.key);
          return withItems(isOutdated ? { ...l, isOutdated } : l, l.items, next);
        }),
      };
    }
    case "downloads/add": {
      const isListed = (key: string) => doc.downloads?.some((d) => d.key === key);
      const has = (key: string) => doc.layers.some((l) => l.source?.key === key) || isListed(key);
      const isOn = (mode: StationTypeId) => doc.stationRules.modes.includes(mode);
      const added = action.downloads.flatMap(({ ifHas, ifMode, ...d }) =>
        (ifHas?.some(has) ?? true) && (!ifMode || ifMode.some(isOn) || isListed(d.key)) ? d : [],
      );
      const keys = new Set([action.instead, ...added.map((d) => d.key)]);
      const others = (doc.downloads ?? []).filter((d) => !keys.has(d.key));
      if (added.length === 0 && others.length === (doc.downloads ?? []).length) return doc;
      return { ...doc, downloads: [...others, ...added] };
    }
    case "downloads/end":
      if (!doc.downloads?.some((d) => d.key === action.key)) return doc;
      return {
        ...doc,
        downloads: doc.downloads.flatMap((d) =>
          d.key !== action.key
            ? [d]
            : action.none
              ? [{ ...d, none: true }]
              : action.lacking
                ? [{ ...d, lacking: action.lacking }]
                : [],
        ),
        // None in this area is an answer, too.
        ...(action.none && {
          layers: doc.layers.map((l) =>
            l.isOutdated && l.source?.key === action.key ? { ...l, isOutdated: undefined } : l,
          ),
        }),
      };
    case "stations/fetched": {
      const before = othersLookedUp(action, doc.stations);
      const stations = mergeDownload(before, knownAsBefore(action, before), {
        keepsAll: action.isPartial,
        refOf: (s) => s.osmId,
        isOwn: (s) => Boolean(s.custom),
        isTwin: isSameStation,
        position: ({ lng, lat }, source) => ({ lng, lat, originalAt: stationPosition(source) }),
      });
      let { fareZones } = doc;
      if (action.fareZones) {
        // Other steps can have other stations, and not all of those here were looked up.
        const used = new Set(stations.flatMap((s) => s.fareZones ?? []));
        const found = new Set(action.fareZones.map(({ id }) => id));
        const old = doc.fareZones?.filter(({ id }) => !found.has(id)) ?? [];
        fareZones = [...action.fareZones, ...old].filter(({ id }) => used.has(id));
      }
      const next = withTickets({ ...doc, fareZones }, action.tickets);
      return curatedStations(next, stations, { respace: true });
    }
    case "stations/ticket": {
      const { ticket, uids } = action;
      const covered = new Set(uids);
      const stations = doc.stations.map((s) => {
        const others = s.tickets?.filter((id) => id !== ticket.id) ?? [];
        if (covered.has(s.uid)) return { ...s, tickets: [...others, ticket.id] };
        return s.tickets?.includes(ticket.id) ? { ...s, tickets: others } : s;
      });
      return curatedStations(withTickets(doc, [ticket]), stations);
    }
    case "stations/departures":
      return withDepartures(doc, action.rule, action.counted);
    case "stations/accessibility": {
      const next: CreatorDoc = {
        ...doc,
        stationRules: { ...doc.stationRules, accessibility: action.rule },
      };
      // Only respace when enabling/changing the rule actually changes which stations are enabled.
      const settled = curatedStations(next, next.stations);
      const isSettled = settled.stations.every((s, i) => s.enabled === doc.stations[i].enabled);
      return isSettled ? settled : curatedStations(next, next.stations, { respace: true });
    }
    case "stations/accessibilityData": {
      const { data, onlyMissing } = action;
      const next: CreatorDoc = {
        ...doc,
        accessibilityInfo: { coveredModes: data.coveredModes, sources: data.sources },
      };
      const stations = doc.stations.map((s) => {
        if (onlyMissing && s.accessibility !== undefined) return s;
        if (!data.records.has(s.uid)) return s;
        const nextRec = data.records.get(s.uid) ?? null;
        return nextRec === s.accessibility ? s : { ...s, accessibility: nextRec };
      });
      const settled = curatedStations(next, stations);
      const isSettled = settled.stations.every((s, i) => s.enabled === doc.stations[i].enabled);
      return isSettled
        ? settled
        : curatedStations(next, stations, { respace: onlyMissing ? "gaps" : true });
    }
    case "stations/accessDecision": {
      const stations = editItems(doc.stations, action.uids, (s) => {
        if (!action.decision) {
          if (!s.accessDecision) return s;
          const next = { ...s };
          delete next.accessDecision;
          return next;
        }
        return {
          ...s,
          accessDecision: action.decision,
          // A host verdict supersedes a manual pin/remove so spacing can fill gaps cleanly.
          ...(action.decision.verdict === "no" && { pinned: undefined, removed: undefined }),
          ...(action.decision.verdict === "ok" && { removed: undefined }),
        };
      });
      return curatedStations(doc, stations, { respace: "gaps" });
    }
    case "stations/counted": {
      const { departures: own } = doc.stationRules;
      // A step from before there was a limit gets none.
      if (own ? !isSameWindow(own, action.rule) : isLimiting(action.rule)) return doc;
      const { counted, onlyMissing } = action;
      // This step may have buses, which others did without.
      const before = own ? doc.stations : [];
      const counts = new Map(counted.counts);
      for (const { uid, departures } of before) {
        const now = counts.get(uid);
        if (now)
          counts.set(uid, onlyMissing ? { ...now, ...departures } : { ...departures, ...now });
      }
      const days = onlyMissing && own ? joinedDays(doc.departureDays, counted) : counted;
      const rule = own ?? action.rule;
      return withDepartures(doc, rule, { ...days, counts }, onlyMissing && "gaps");
    }
    case "stations/add":
      return curatedStations(
        action.replace ? { ...doc, extraZones: [] } : doc,
        action.replace ? action.stations : [...doc.stations, ...action.stations],
      );
    case "stations/edit": {
      const { name, tier } = action.patch;
      const stations = editItems(doc.stations, action.uids, (s) => {
        const to = movedTo(action.patch, [s.lng, s.lat]);
        return {
          ...(name === undefined ? s : renamed(s, name)),
          ...(to && {
            lng: to[0],
            lat: to[1],
            ...handPlaced(to, doc),
            originalAt: s.moved || s.custom ? s.originalAt : stationPosition(s),
          }),
          ...(tier !== undefined && { tier: tier ?? undefined }),
        };
      });
      const isMoved = action.patch.at || action.patch.by;
      const next = isMoved ? curatedStations(doc, stations) : { ...doc, stations };
      // The same train stations are places of a question.
      const trains = railQuestion(doc);
      if (!trains) return next;
      const uids = action.uids.map(railPlaceOf);
      return reduce(next, { type: "places/edit", id: trains.id, uids, patch: action.patch });
    }
    case "stations/on":
      return curatedStations(
        doc,
        editItems(doc.stations, action.uids, (s) => switched(s, action.on)),
      );
    case "stations/rules": {
      if (action.instead && !areSameRules(action.instead, doc.stationRules)) return doc;
      const next = {
        ...doc,
        stationRules: {
          ...doc.stationRules,
          ...{ auto: undefined, unthinned: undefined },
          ...action.patch,
        },
      };
      return curatedStations(next, next.stations, { respace: true });
    }
    case "layer/fetched":
      return mergeLayer(doc, action);
    case "layer/add": {
      const layer = { ...action.layer, name: freeLayerName(doc.layers, action.layer.name) };
      return { ...doc, layers: [...doc.layers, withItems(layer, layer.items, doc)] };
    }
    case "layer/edit":
      return editLayer(doc, action.id, (l) => {
        const next = { ...l, ...action.patch };
        return "limit" in action.patch ? withItems(next, next.items, doc) : next;
      });
    case "layer/remove": {
      const gone = doc.layers.find((l) => l.id === action.id);
      if (!gone) return doc;
      const layers = doc.layers.filter((l) => l !== gone);
      if (action.isNone && gone.source) {
        const none: Download = { ...gone.source, name: gone.name, none: true };
        const others = (doc.downloads ?? []).filter((d) => d.key !== none.key);
        return { ...doc, layers, downloads: [...others, none] };
      }
      // Its download isn't waited for any more, or it would come back.
      const isObsolete = ({ key }: Download) =>
        key === gone.source?.key ||
        (key === REGIONS_KEY && isRegionSet(gone) && !layers.some(isRegionSet));
      return { ...doc, layers, downloads: doc.downloads?.filter((d) => !isObsolete(d)) };
    }
    case "layer/shapes":
      return editLayer(doc, action.id, (l) => ({
        ...l,
        items: action.items,
        vertexCount: sumFeatureVertices(action.items),
        noOverlaps: action.noOverlaps,
      }));
    case "places/add":
      return editLayer(doc, action.id, (l) => withItems(l, [...action.places, ...l.items], doc));
    case "places/edit": {
      const { name } = action.patch;
      return editLayer(doc, action.id, (l) =>
        withItems(
          l,
          editItems(l.items, action.uids, (p) => {
            const to =
              p.geometry.type === "Point" &&
              movedTo(action.patch, p.geometry.coordinates as Degrees);
            return {
              ...(name === undefined ? p : renamed(p, name)),
              ...(to && { geometry: { type: "Point", coordinates: to }, ...handPlaced(to, doc) }),
            };
          }),
          doc,
        ),
      );
    }
    case "places/on":
      return editLayer(doc, action.id, (l) =>
        withItems(
          l,
          editItems(l.items, action.uids, (p) => switched(p, action.on)),
          doc,
        ),
      );
    case "places/move": {
      const chosen = new Set(action.uids);
      const moving = doc.layers
        .find((l) => l.id === action.from)
        ?.items.filter((p) => chosen.has(p.uid))
        .map((p) => switched(p, true));
      if (!moving) return doc;
      const without = editLayer(doc, action.from, (l) =>
        withItems(
          l,
          l.items.filter((p) => !chosen.has(p.uid)),
          doc,
        ),
      );
      return editLayer(without, action.to, (l) => withItems(l, [...moving, ...l.items], doc));
    }
    case "all":
      return action.actions.reduce(reduce, doc);
  }
}
