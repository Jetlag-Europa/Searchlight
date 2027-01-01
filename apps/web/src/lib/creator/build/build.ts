import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";

import type { LayerSource } from "@/lib/creator/assemble";
import {
  type Downloads,
  downloadsFor,
  followOpenMap,
  NEEDS_STATIONS,
} from "@/lib/creator/build/downloads";
import { fetchedStations } from "@/lib/creator/build/fetchedStations";
import {
  allPlaces,
  countOf,
  isRegions,
  lastLayerWith,
  type LayerOptions,
  layerWith,
  loadWanted,
} from "@/lib/creator/build/layers";
import { $missing } from "@/lib/creator/build/missing";
import { chooseStations, newDoc, rulesChanged, rulesForMore } from "@/lib/creator/build/settings";
import { hasRoomFor } from "@/lib/creator/build/suits";
import { CATALOGUE, categoryOf, REGIONS_PREFIX } from "@/lib/creator/catalogue";
import { buildPlayAreaMask, pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { buildSurroundingPlayArea } from "@/lib/creator/import/area";
import { $exchanged, $jobs, $rechosen, $replaced } from "@/lib/creator/jobs";
import { type GameScale, type StationTypeId } from "@/lib/creator/presets";
import { withoutSea } from "@/lib/creator/sources/coast";
import { COUNTRIES, OTHER_SCRIPTS } from "@/lib/creator/sources/countries";
import { isValidIn, lookUpFareZones, stopsInZones } from "@/lib/creator/sources/fareZones";
import { asFareZone, type Ticket } from "@/lib/creator/sources/fareZones/service";
import { type PlaceSuggestion, suggestPlaces } from "@/lib/creator/sources/geocode";
import { forgetAnswers, SourceError } from "@/lib/creator/sources/net";
import type { Region } from "@/lib/creator/sources/osmRegions";
import { countryAt, loadOutline } from "@/lib/creator/sources/outlines";
import { noteChange } from "@/lib/creator/sources/parts";
import { isPlaceCategory, loadPlaces } from "@/lib/creator/sources/places";
import {
  draftSets,
  findRegionSets,
  loadRegionsAround,
  type RegionSet,
} from "@/lib/creator/sources/regions";
import { loadStations } from "@/lib/creator/sources/stations";
import type { FetchContext } from "@/lib/creator/sources/types";
import { forgetWikipedias } from "@/lib/creator/sources/wikipedias";
import { chosenFareZones, type StationRules } from "@/lib/creator/state/curate";
import {
  type CreatorAction,
  type CreatorDoc,
  type Download,
  isToCome,
  type Layer,
  type NewDownload,
  reduce,
  REGIONS_KEY,
  type Station,
} from "@/lib/creator/state/doc";
import { $doc, $ui, dispatch, openDoc, openPanel, stepsWith } from "@/lib/creator/state/store";
import { groupedBy } from "@/lib/newerBrowsers";

export { isValidIn, loadOutline, type PlaceSuggestion, suggestPlaces };

export interface Town {
  id: string;
  name: string;
  areaKm2: number;
  outline: PlayAreaFeatureCollection["features"][number]["geometry"];
}

/**
 * The towns (or districts, regions) in and around the play area, for the area editor. Those
 * already known, which are the ones inside, come first through `onFirst`.
 */
export async function loadTowns(
  playArea: PlayAreaFeatureCollection,
  level: "towns" | "districts" | "regions",
  signal: AbortSignal,
  onFirst?: (towns: Town[]) => void,
): Promise<Town[]> {
  const map = $doc.get();
  // The answers for the map's own area are still there.
  if (map.playArea && map.playArea !== playArea) noteChange(map.playArea, playArea);
  const ctx = downloadsFor(playArea).context({ signal });
  const toTowns = async (regions: readonly Region[]): Promise<Town[]> => {
    const dry = await withoutSea(regions, signal);
    const towns = dry.map(({ ref, name, nameEn, shape }) => ({
      id: ref,
      name: (ctx.englishNames && nameEn) || name,
      areaKm2: turf.area({ type: "Feature", properties: {}, geometry: shape }) / 1e6,
      outline: shape,
    }));
    return towns.sort((a, b) => a.name.localeCompare(b.name));
  };
  const { inside, around } = await loadRegionsAround(
    ctx,
    level,
    regionsIn(map).map((l) => idOf(l.source)),
  );
  let isDone = false;
  void inside.then(toTowns).then(
    (towns) => !isDone && towns.length > 0 && onFirst?.(towns),
    () => {}, // The other ones say what is wrong.
  );
  const towns = await toTowns(await around);
  isDone = true;
  return towns;
}

// ── Questions ──────────────────────────────────────────────────────────────

const CATALOGUE_ORDER = CATALOGUE.map((c) => c.id);

const suits = (layer: Layer, doc: CreatorDoc) =>
  layer.enabledFor.length > 0 && hasRoomFor(doc, layer);

/** Downloads a question and puts it on the map in the order of the list. */
const runWanted = (downloads: Downloads, wanted: Download) =>
  downloads.run(wanted.key, async (ctx) => {
    const layer = await loadWanted(downloads, wanted, ctx);
    const isOnMap = lastLayerWith(wanted.key, downloads) !== undefined;
    if (!layer || (countOf(layer.items) === 0 && !isOnMap)) return "none";
    if (wanted.draft && !suits(layer, downloads.doc ?? $doc.get())) return "done";
    const regions = Object.keys(downloads.jobs).filter(isRegions);
    const order = [...regions, ...CATALOGUE_ORDER];
    downloads.deliver({ type: "layer/fetched", layer, order, ifWanted: true });
    return "done";
  });

/**
 * Adds or refreshes the question from a source key (see `LayerSource`), in place of the one
 * with the id `replaces` if given. Resolves to its layer's id, or null when there is nothing
 * of the kind, it can't be had, or the question to refresh or replace was removed meanwhile.
 *
 * The question to replace stays as it is until the other one is there. Then they change
 * places as one step of the user's, if it is still on the map and nothing else was chosen
 * for it since. No other step loses it, nor does a map opened again.
 */
export async function loadLayer(
  key: string,
  { replaces, ...options }: LayerOptions & { replaces?: string } = {},
): Promise<string | null> {
  const { playArea } = $doc.get();
  const category = categoryOf(key);
  if (!playArea || !category) return null;
  const downloads = downloadsFor(playArea);
  const before = layerWith(key);
  if (replaces) downloads.replacements.set(replaces, key);
  if (before && options.toleranceMeters === undefined && options.marginKm === undefined) {
    // "Get again" wants what is new.
    await forgetAnswers();
    forgetWikipedias();
    downloads.places.clear();
  }
  const name =
    before?.name ?? (isRegions(key) ? await regionSetName(downloads, key) : null) ?? category.name;
  const wanted: Download = { ...before?.source, ...options, key, name };
  if (replaces) downloads.expect([wanted]);
  // Not where the question was removed in the time that took.
  else downloads.announce([{ ...wanted, ...(before && { ifHas: [key] }) }]);
  await downloads.run(key, async (ctx) => {
    const layer = await loadWanted(downloads, wanted, ctx);
    if (!layer) return "none";
    const action: CreatorAction = { type: "layer/fetched", layer, ifWanted: true };
    const doc = $doc.get();
    if (replaces) {
      const isChosen = downloads.replacements.get(replaces) === key && !ctx.signal.aborted;
      const old = doc.layers.find((l) => l.id === replaces);
      if (isChosen && downloads.isCurrent && old) {
        downloads.replacements.delete(replaces);
        const { panel } = $ui.get();
        const actions: CreatorAction[] = [
          { type: "layer/remove", id: replaces },
          { type: "layer/fetched", layer },
        ];
        dispatch({ type: "all", actions });
        const id = layerWith(key)?.id;
        // Only one who still looks at the old question goes on to the new one.
        if (id && panel.id === "question" && panel.layerId === replaces) {
          openPanel({ id: "question", layerId: id });
        }
        // It may have been edited or forgotten about since, as when this is tried again much later.
        $exchanged.set({ gone: old.name, instead: lastLayerWith(key, downloads)?.name ?? name });
      }
      // Steps that have it anyway get it like any other.
      downloads.deliver(action);
      return "done";
    }
    const isWanted = layerWith(key) || doc.downloads?.some((d) => d.key === key);
    // Removed meanwhile, or for the area before: it is there when that is undone.
    if (downloads.isCurrent && isWanted) dispatch(action);
    else downloads.deliver(action);
    return "done";
  });
  const isThere = downloads.isCurrent && downloads.jobs[key]?.state === "done";
  return isThere ? (layerWith(key)?.id ?? null) : null;
}

/** How far outside the play area the nearest place is looked for, in kilometers. */
const LOOKED_WITHIN_KM = [10, 40];

export interface NearestPlace {
  name: string;
  /** How far outside the play area it is. */
  km: number;
  /** The `marginKm` that takes it in. */
  marginKm: number;
}

/** The nearest place of a kind the play area has none of, such as its airport. */
export async function findNearest(
  categoryId: string,
  signal: AbortSignal,
): Promise<NearestPlace | null> {
  const { playArea } = $doc.get();
  const category = categoryOf(categoryId);
  if (!playArea || !category || !isPlaceCategory(category)) return null;
  const areas = buildPlayAreaMask(playArea).features as Feature<Polygon | MultiPolygon>[];
  const ctx = downloadsFor(playArea).context({ signal });
  for (const within of LOOKED_WITHIN_KM) {
    const found = (await loadPlaces([category], ctx, { marginKm: within })).get(categoryId);
    const places = found.flatMap(({ name, extra, geometry }) => {
      if (extra || geometry.type !== "Point") return [];
      const { coordinates: at } = geometry;
      const km = Math.min(...areas.map((area) => turf.pointToPolygonDistance(at, area)));
      return [{ name, km, marginKm: Math.ceil(km + 0.5) }];
    });
    if (places.length > 0) return places.reduce((a, b) => (b.km < a.km ? b : a));
  }
  return null;
}

// ── Regions ────────────────────────────────────────────────────────────────

/** A set of regions covering the play area, such as 12 "Kreis". */
export interface RegionLevel {
  /** The `LayerSource` key that loads it. */
  key: string;
  name: string;
  count: number;
  /** Zones that are in none of them. */
  outside: number;
  /** One of them that people know, to explain the name; empty when it isn't known yet. */
  example: string;
}

/** The sets of regions this play area can be divided into, coarse to fine. */
export async function findRegionLevels(
  playArea: PlayAreaFeatureCollection,
): Promise<RegionLevel[]> {
  const sets = await findRegionSets(
    downloadsFor(playArea).context(),
    regionsIn($doc.get()).map((l) => idOf(l.source)),
  );
  return sets.map(({ id, name, count, outside, example }) => ({
    key: REGIONS_PREFIX + id,
    ...{ name, count, outside, example },
  }));
}

async function regionSetName(downloads: Downloads, key: string): Promise<string | null> {
  try {
    const levels = await findRegionLevels(downloads.area);
    return levels.find((level) => level.key === key)?.name ?? null;
  } catch {
    return null;
  }
}

const DRAFT_REGION_SETS: Record<GameScale, number> = { small: 1, medium: 2, large: 2 };

const asWanted = ({ id, name }: RegionSet): Download => ({ key: REGIONS_PREFIX + id, name });

/** Finds out which sets of regions there are and downloads those chosen, in place of the job "regions". */
const runRegions = (downloads: Downloads) =>
  downloads.run(REGIONS_KEY, async (ctx) => {
    const before = regionsBefore(downloads);
    const sets = await findRegionSets(ctx, before.map(idOf));
    const chosen = chooseRegions(downloads, sets);
    if (chosen.length === 0) return "none";
    await Promise.all(chosen.map((wanted) => runWanted(downloads, wanted)));
    return "done";
  });

/** The questions about regions, with where they are from. */
const regionsIn = ({ layers }: CreatorDoc) =>
  layers.flatMap(({ source, ...layer }) =>
    source && isRegions(source.key) ? [{ ...layer, source }] : [],
  );
const idOf = ({ key }: LayerSource) => key.slice(REGIONS_PREFIX.length);

/**
 * Every question about regions the map has, or had until an area without any. Also those only
 * in steps to undo, as when one was just removed.
 */
function regionsBefore({ area }: Downloads): Download[] {
  const steps = stepsWith(area);
  const all = [
    ...steps.flatMap(regionsIn).map(({ source, name }): Download => ({ ...source, name })),
    ...steps
      .flatMap(({ downloads = [] }) => downloads)
      .filter((d) => d.none && isRegions(d.key))
      .map((d) => ({ ...d, none: undefined })),
  ];
  return all.filter((d, i) => all.findIndex(({ key }) => key === d.key) === i);
}

/**
 * Lists the sets that suit a new map; or those the map has. Only one that can't cover the new area
 * makes room for another, unless it was edited. When there is no other, it waits for an area
 * that has it.
 */
function chooseRegions(downloads: Downloads, sets: RegionSet[]): Download[] {
  const before = regionsBefore(downloads);
  if (before.length === 0) {
    const { size } = downloads.doc ?? $doc.get();
    const drafted = draftSets(sets, DRAFT_REGION_SETS[size]).map(asWanted);
    if (drafted.length > 0) downloads.announce(drafted, REGIONS_KEY);
    return drafted;
  }
  const layers = stepsWith(downloads.area).flatMap(regionsIn);
  const stays = (d: Download) =>
    sets.some((set) => set.id === idOf(d)) ||
    layers.some((layer) => layer.source.key === d.key && isEdited(layer));
  const kept = before.filter(stays);
  const gone = before.filter((d) => !stays(d)).map((d) => d.key);
  const others = sets.filter((set) => !before.some((d) => idOf(d) === set.id));
  const instead = draftSets(others, gone.length);
  const chosen: NewDownload[] = [
    ...instead.map((set) => ({ ...asWanted(set), ifHas: gone })),
    ...kept.map((d) => ({ ...d, ifHas: [d.key] })),
  ];
  if (chosen.length > 0) downloads.announce(chosen, REGIONS_KEY);
  const isGone = ({ source }: (typeof layers)[number]) => gone.includes(source.key);
  const goneHere = downloads.isCurrent ? regionsIn($doc.get()).filter(isGone) : [];
  if (goneHere.length > 0) {
    $replaced.set({ gone: goneHere.map((l) => l.name), instead: instead.map((s) => s.name) });
  }
  const isNone = instead.length === 0;
  for (const id of new Set(layers.filter(isGone).map((l) => l.id))) {
    downloads.deliver({ type: "layer/remove", id, isNone });
  }
  // The others took the place of those that were waiting, too.
  if (!isNone)
    for (const key of gone) downloads.deliver({ type: "downloads/end", key, none: false });
  return chosen;
}

const isEdited = (layer: Pick<Layer, "items">) =>
  layer.items.some((p) => p.nameEdited || p.pinned || p.removed);

// ── Whole maps ─────────────────────────────────────────────────────────────

/** Miles and English names where people use those. */
async function adaptToCountry(downloads: Downloads, doc: CreatorDoc): Promise<void> {
  const country = await countryAt(downloads.area, downloads.signal).catch(() => undefined);
  if (COUNTRIES[country ?? ""]?.miles && doc.unit !== "miles") {
    const { radius, radars } = newDoc(doc.name, downloads.area, "miles");
    downloads.deliver({
      type: "all",
      actions: [
        { type: "unit", unit: "miles" },
        { type: "set", patch: { radius, radars } },
      ],
    });
  }
  if (country) {
    const names = OTHER_SCRIPTS.test(country) && { englishNames: true };
    downloads.deliver({ type: "set", patch: { ...names, isAdapted: true } });
  }
}

/** What to tell `loadStations` about those the map has in its area. */
const asOnMap = (stations: readonly Station[]): FetchContext["onMap"] =>
  stations.flatMap(({ custom, osmId, modes, off }) =>
    custom || off === "area" ? [] : { ref: osmId, modes },
  );

const hasStations = ({ stations }: CreatorDoc) => stations.some((s) => !s.custom);

/** Whether the app still has to choose which stations are zones. */
const isFirstChoice = (doc: CreatorDoc) =>
  Boolean(doc.stationRules.auto) &&
  // Maps that were saved before downloads said so have no stations yet.
  (!hasStations(doc) || Boolean(doc.downloads?.some((d) => d.key === STATIONS.key && isDraft(d))));

/** Keep a selected zone visible when its only stations are disabled bus stops. */
function needsBusesForZones(doc: CreatorDoc): boolean {
  const chosen = chosenFareZones(doc);
  if (chosen.length === 0) return false;
  const withBuses = new Set<string>();
  const withOthers = new Set<string>();
  for (const { off, modes, fareZones = [], tickets = [] } of doc.stations) {
    if (off === "area") continue;
    const zones = modes?.[0] === "bus" ? withBuses : withOthers;
    for (const id of [...fareZones, ...tickets]) zones.add(id);
  }
  return chosen.some((id) => withBuses.has(id) && !withOthers.has(id));
}

/** Whether a step that waits for the stations has buses, or gets them back in a smaller area. */
const needsBuses = ({ area }: Downloads) =>
  stepsWith(area).some(
    (doc) =>
      !isFirstChoice(doc) &&
      doc.downloads?.some((d) => d.key === STATIONS.key) &&
      ((doc.stationRules.unthinned ?? doc.stationRules).modes.includes("bus") ||
        needsBusesForZones(doc)),
  );

/**
 * Downloads the stations. The first time, the app chooses which of them are zones; after that
 * only when there would be far too many, and never once the user did.
 */
function runStations(downloads: Downloads): Promise<void> {
  const ready = downloads.run(STATIONS.key, async (ctx) => {
    const { area } = downloads;
    const doc = () => downloads.doc ?? $doc.get();
    const { stationRules: before, stations: old } = doc();
    const hadStations = hasStations(doc());
    const isFirst = isFirstChoice(doc());
    let isPartial = false;
    const lacks = (source: string) => {
      isPartial = true;
      ctx.lacks(source);
    };
    let buses = needsBuses(downloads);
    // Also those of steps to undo, where the stations come as well.
    const chosenZones = () => stepsWith(area).flatMap((step) => step.stationRules.fareZones ?? []);
    const withFareZones = lookUpFareZones(ctx, buses, chosenZones);
    for (;;) {
      const loading = loadStations({ ...ctx, lacks, onMap: asOnMap(old) }, buses);
      const found = await fetchedStations(area, loading, withFareZones, {
        withBuses: buses,
        isPartial: () => isPartial,
      });
      const { action: fetched, failedTickets, ticketsWithoutBuses } = found;
      const { stations, fareZones } = fetched;
      const now = doc();
      checkTickets(failedTickets, now);
      const after = reduce(now, fetched).stations;
      const choiceFor = (step: CreatorDoc) => {
        const { stationRules: rules, size } = step;
        if (isFirst) {
          const { fareZones } = rules;
          const isWithoutBuses =
            !!fareZones?.length && fareZones.every((id) => ticketsWithoutBuses.includes(id));
          return chooseStations(stations, size, area, buses || isWithoutBuses, fareZones);
        }
        const known = step === now ? after : reduce(step, fetched).stations;
        return { rules: rulesForMore(rules, known, size, area), needsBuses: false };
      };
      // Unless the user changed them meanwhile.
      const isAuto = now.stationRules.auto;
      const choice = choiceFor(now);
      // Steps with other fare zones have rules of their own, for as many stations as those have.
      const byRules = groupedBy(
        stepsWith(area).filter((step) => step.stationRules.auto),
        (step) => JSON.stringify(step.stationRules),
      );
      const changes = [...byRules.values()].map(
        ([step]): CreatorAction => ({
          type: "stations/rules",
          patch: (step === now ? choice : choiceFor(step)).rules,
          instead: step.stationRules,
        }),
      );
      downloads.deliver({ type: "all", actions: [...changes, fetched] });
      if (isAuto && choice.needsBuses) {
        buses = true;
        continue;
      }
      // Not after the first round, as they may be there after the second.
      if (!fareZones) ctx.lacks("Fare zones");
      const news = isAuto ? rulesChanged(before, choice.rules, after, now.unit) : [];
      // The first draft is all new.
      if (news.length > 0 && hadStations && downloads.isCurrent) $rechosen.set(news);
      return stations.length > 0 ? "done" : "none";
    }
  });
  downloads.stationsReady = ready;
  return ready;
}

/** Stations that the chosen ticket doesn't cover would get into the game without anybody noticing. */
function checkTickets(failed: readonly string[], { stationRules }: CreatorDoc): void {
  if (stationRules.fareZones?.some((id) => failed.includes(id))) {
    throw new SourceError("Couldn't find out where the ticket is valid");
  }
}

const STATIONS: Download = { key: "stations", name: "Stations" };
const REGIONS: Download = { key: REGIONS_KEY, name: "Regions" };

/** For stations: the app still has to choose which ones are zones. */
const isDraft = (d: Download) => Boolean(d.draft) && isToCome(d);

/**
 * The stations to download for an area. They are chosen as for a new map when that wasn't done
 * yet, or when none of those the map has is in it.
 */
function stationsFor({ stations, downloads }: CreatorDoc, area: PlayAreaFeatureCollection) {
  const isLeft = (s: Station) =>
    s.enabled && !s.custom && !s.outside && pointInPlayAreaMask(s.lng, s.lat, area);
  const isNew =
    downloads?.some((d) => d.key === STATIONS.key && isDraft(d)) || !stations.some(isLeft);
  return isNew ? { ...STATIONS, draft: true as const } : STATIONS;
}

/** Downloads what a map waits for: a new one, one with another play area, or one opened again. */
async function runDownloads(
  downloads: Downloads,
  doc: CreatorDoc,
  wanted: readonly Download[],
): Promise<void> {
  // Listed already, but not in steps where it was removed.
  downloads.expect(wanted);
  const { signal } = downloads;
  const isWanted = ({ key }: Download) => wanted.some((w) => w.key === key);
  const isNew = isWanted(REGIONS) && !doc.isAdapted && !doc.layers.some((l) => l.source);
  if (isNew) await adaptToCountry(downloads, doc);
  if (signal.aborted) return;
  const questions = wanted.filter((w) => categoryOf(w.key));
  const isLate = ({ key }: Download) => Boolean(downloads.jobs[key].isLate);
  await Promise.all([
    isWanted(STATIONS) && runStations(downloads),
    isWanted(REGIONS) && runRegions(downloads),
    ...questions.filter((w) => !isLate(w)).map((w) => runWanted(downloads, w)),
  ]);
  // The services answer only so much a minute.
  if (signal.aborted) return;
  // One after the other, so that the first in the list have a place in My Maps.
  for (const w of questions.filter(isLate)) await runWanted(downloads, w);
}

/**
 * Downloads what the open map waits for, whichever is opened, as long as the Creator is on
 * screen. Returns how to stop.
 */
export function keepDownloading(): () => void {
  const stopFollowing = followOpenMap();
  const stop = $doc.subscribe((doc) => {
    if (!doc.playArea || !doc.downloads?.some(isToCome)) return;
    const downloads = downloadsFor(doc.playArea);
    // Also what comes back with a step that is undone after the page was closed.
    const wanted = doc.downloads.filter((d) => isToCome(d) && !downloads.jobs[d.key]);
    if (wanted.length > 0) void runDownloads(downloads, doc, wanted);
  });
  return () => {
    stop();
    stopFollowing();
  };
}

/**
 * Starts a new map from an outline: picks the size, then downloads a complete draft. What
 * it starts with, such as from a list, takes the place of what would be downloaded. With a
 * `ticket`, its stations are only those this is valid at.
 */
export function startMap(
  name: string,
  playArea: PlayAreaFeatureCollection,
  {
    stations = [],
    layers = [],
    ticket,
  }: Partial<Pick<CreatorDoc, "stations" | "layers">> & { ticket?: Ticket } = {},
): void {
  // A copy, as picking the same place again is another map.
  const doc = newDoc(name, { ...playArea }, "meters");
  if (ticket) {
    doc.tickets = [asFareZone(ticket)];
    doc.stationRules.fareZones = doc.tickets.map(({ id }) => id);
  }
  const drafted = CATALOGUE.filter(
    (c) => c.draftIn.includes(doc.size) && !layers.some((l) => l.name === c.name),
  ).map(({ id, name }): Download => ({ key: id, name, draft: true }));
  openDoc({
    ...doc,
    stations,
    layers,
    downloads: [...(stations.length ? [] : [stationsFor(doc, doc.playArea!)]), REGIONS, ...drafted],
  });
}

/** Another play area for the current map, with a list of what has to be downloaded for it. */
export function areaChange(playArea: PlayAreaFeatureCollection): CreatorAction {
  const doc = $doc.get();
  const { layers, stations, playArea: old, downloads: before = [] } = doc;
  if (old) noteChange(old, playArea);
  const onMap = layers.flatMap(({ source, name }): Download[] =>
    source && categoryOf(source.key) ? [{ ...source, name }] : [],
  );
  const isListed = (key: string) => onMap.some((w) => w.key === key);
  // Also what the smaller area had none of: it may be in the larger one.
  const wanted = [...onMap, ...before.filter((d) => categoryOf(d.key) && !isListed(d.key))];
  const wantsRegions = [...before, ...onMap].some((d) => d.key === REGIONS.key || isRegions(d.key));
  // They come back if the new area has them, which is found out first.
  const waiting = before.filter((d) => isRegions(d.key) && !isListed(d.key));
  // Stations from a file are the organiser's choice: nothing is added to them.
  const wantsStations = stations.length === 0 || stations.some((s) => !s.custom);
  const downloads = [
    ...(wantsStations ? [stationsFor(doc, playArea)] : []),
    ...(wantsRegions ? [REGIONS] : []),
    ...waiting.map((d) => ({ ...d, none: true, lacking: undefined })),
    ...wanted
      .filter((w) => !isRegions(w.key))
      .map((w) => ({ ...w, none: undefined, lacking: undefined })),
  ];
  return {
    type: "all",
    actions: [
      { type: "area", playArea, outdates: onMap.map((d) => d.key) },
      { type: "downloads/add", downloads },
    ],
  };
}

/** Changes the play area of the current map and downloads what is missing. */
export const changeArea = (playArea: PlayAreaFeatureCollection): void =>
  dispatch(areaChange(playArea), { label: "Play area changed" });

/** Switches kinds of stations on or off as one step, downloading them the first time. */
export function setStationModes(modes: readonly StationTypeId[], on: boolean): void {
  const { playArea, stations, stationRules } = $doc.get();
  const others = stationRules.modes.filter((m) => !modes.includes(m));
  dispatch({ type: "stations/rules", patch: { modes: on ? [...others, ...modes] : others } });
  const isKnown = stations.some((s) => !s.custom && s.modes?.some((m) => modes.includes(m)));
  // The steps before it don't need them, nor a tip when they can't be had.
  if (on && playArea && !isKnown) void findStations({ ifMode: modes });
}

/** Chooses a ticket, next to the fare zones and tickets that are chosen already. */
export function chooseTicket(ticket: Ticket, uids: readonly string[]): void {
  const zone = asFareZone(ticket);
  const others = chosenFareZones($doc.get()).filter((id) => id !== zone.id);
  chooseFareZones([...others, zone.id], { type: "stations/ticket", ticket: zone, uids });
}

/**
 * Reconsider automatic transport choices for the selected fare zones. `known` tells first where
 * one of them is.
 */
export function chooseFareZones(fareZones: readonly string[], known?: CreatorAction): void {
  const doc = $doc.get();
  const choose = (patch: Partial<StationRules>) => {
    const rules: CreatorAction = { type: "stations/rules", patch: { ...patch, fareZones } };
    dispatch(known ? { type: "all", actions: [known, rules] } : rules);
  };
  const { playArea, stations, stationRules, size } = known ? reduce(doc, known) : doc;
  if (!stationRules.auto || !playArea) return choose({});
  const { rules } = chooseStations(stations, size, playArea, true, fareZones);
  // Buses that aren't downloaded are the user's to add: there may be thousands around the zones.
  const hasBuses = stations.some((s) => s.modes?.includes("bus"));
  const modes = rules.modes.filter((mode) => mode !== "bus" || hasBuses);
  choose({ ...rules, modes });
}

/** Room around the outermost stations of the fare zones, in kilometers: for the largest zones. */
const AROUND_ZONES_KM = 1;

/** The play area for all that fare zones and tickets cover. */
async function areaOfFareZones(
  ids: readonly string[],
  withBuses: boolean,
  name: string,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const stops = await stopsInZones(ids, withBuses, signal);
  const spots = stops.map((s): [number, number] => [s.lng, s.lat]);
  const area = buildSurroundingPlayArea(spots, AROUND_ZONES_KM, name);
  if (!area) throw new Error("No stops in these fare zones");
  return area;
}

/** Everything a ticket covers, to start a map with. */
export const loadTicketArea = (ticket: Ticket, signal: AbortSignal) =>
  areaOfFareZones([asFareZone(ticket).id], false, ticket.name, signal);

/**
 * Makes the chosen fare zones and tickets the play area, also where they go on outside of it. It keeps its
 * name: stations go by theirs without that of the town.
 */
export async function fitAreaToFareZones(): Promise<void> {
  const doc = $doc.get();
  const { signal } = new AbortController();
  const withBuses = doc.stationRules.modes.includes("bus");
  const old = doc.playArea?.features.find((f) => f.properties?.name)?.properties?.name;
  const name = typeof old === "string" ? old : doc.name;
  const area = await areaOfFareZones(chosenFareZones(doc), withBuses, name, signal);
  const { playArea, stationRules } = $doc.get();
  // Not when either was changed meanwhile.
  if (playArea === doc.playArea && stationRules.fareZones === doc.stationRules.fareZones) {
    changeArea(area);
  }
}

/** Downloads the stations there are, of which the rules choose: none of a loaded game's area. */
export async function findStations(where: Pick<NewDownload, "ifHas" | "ifMode"> = {}) {
  const doc = $doc.get();
  if (!doc.playArea) return;
  const downloads = downloadsFor(doc.playArea);
  downloads.announce([{ ...stationsFor(doc, doc.playArea), ...where }]);
  await runStations(downloads);
}

/**
 * Shows English or local names, and keeps the names given by hand. Resolves to the questions
 * that keep theirs as they didn't load; to null when those of the stations didn't, or the area
 * was changed meanwhile, and all stays as it was.
 */
export async function setEnglishNames(on: boolean): Promise<string[] | null> {
  const doc: CreatorDoc = $doc.get();
  const actions: CreatorAction[] = [{ type: "set", patch: { englishNames: on } }];
  const failed: string[] = [];
  if (doc.playArea) {
    const downloads = downloadsFor(doc.playArea);
    const stations = (async (): Promise<CreatorAction | null> => {
      if (doc.stations.every((s) => s.custom)) return null;
      const withBuses = doc.stationRules.modes.includes("bus") || needsBusesForZones(doc);
      let isPartial = false;
      const ctx = downloads.context({
        englishNames: on,
        lacks: () => (isPartial = true),
        onMap: asOnMap(doc.stations),
      });
      const chosen = () => $doc.get().stationRules.fareZones ?? [];
      const { action, failedTickets } = await fetchedStations(
        downloads.area,
        loadStations(ctx, withBuses),
        lookUpFareZones(ctx, withBuses, chosen),
        { withBuses, isPartial: () => isPartial },
      );
      checkTickets(failedTickets, $doc.get());
      return action;
    })();
    const ctx = downloads.context({
      englishNames: on,
      // Questions are named after the stations as they will be, not as they are still called.
      stations: async () => {
        const change = await stations.catch(() => null);
        return (change ? reduce(doc, change) : doc).stations;
      },
    });
    const questions = doc.layers.map(async ({ name, source }) => {
      if (!source || !categoryOf(source.key)) return;
      try {
        const layer = await loadWanted(downloads, { ...source, name }, ctx);
        if (layer) actions.push({ type: "layer/fetched", layer, ifWanted: true });
      } catch {
        failed.push(name);
      }
    });
    const change = await stations.catch(() => "failed" as const);
    await Promise.all(questions);
    if (change === "failed" || $doc.get().playArea !== doc.playArea) return null;
    if (change) actions.splice(1, 0, change);
  }
  dispatch({ type: "all", actions });
  return failed;
}

/** Tries a failed download again, or what was never downloaded for this play area. */
export function retryJob(key: string): void {
  const { playArea, downloads: listed } = $doc.get();
  if (!playArea) return;
  const downloads = downloadsFor(playArea);
  const known = listed?.find((d) => d.key === key);
  const isKept = Boolean(known?.lacking);
  if (downloads.jobs[key]) void downloads.retry(key);
  else if (key === STATIONS.key) void findStations(known && { ifHas: [key] });
  else again(downloads, key, known);
  // Its places are the stations, which may be others now.
  if (key === STATIONS.key && isKept) again(downloads, "rail_station");
}

/** Downloads a question once more: the one on the map, or else what was listed for it. */
function again(downloads: Downloads, key: string, listed?: Download): void {
  const layer = layerWith(key);
  const wanted = layer?.source ? { ...layer.source, name: layer.name } : listed;
  if (!wanted) return;
  const fresh: Download = { ...wanted, lacking: undefined };
  downloads.announce([{ ...fresh, ifHas: [key] }]);
  void runWanted(downloads, fresh);
}

/** Tries everything again that is missing on the map. */
export function retryMissing(): void {
  const { stations, ...jobs } = $jobs.get();
  // Brings with it what failed for want of the stations.
  if (stations?.state === "failed") retryJob("stations");
  const keys = new Set($missing.get().map((m) => m.key));
  for (const key of keys) {
    if (stations?.state !== "failed" || jobs[key]?.error !== NEEDS_STATIONS) retryJob(key);
  }
}

/** Stops everything still downloading; what arrived stays. */
export function stopBuild(): void {
  const { playArea } = $doc.get();
  if (playArea) downloadsFor(playArea).stop();
}

/** How many of a category there are in the play area, once known from the last places download. */
export function knownCount(categoryId: string): number | null {
  const { playArea, downloads } = $doc.get();
  if (!playArea) return null;
  const isNone = downloads?.some((d) => d.key === categoryId && d.none);
  return downloadsFor(playArea).counts.get(categoryId) ?? (isNone ? 0 : null);
}

/** Finds out `knownCount` for all kinds of places, as for a map opened again. */
export async function countPlaces(): Promise<void> {
  const { playArea } = $doc.get();
  if (!playArea) return;
  const downloads = downloadsFor(playArea);
  if (downloads.counts.size === 0) await allPlaces(downloads, downloads.context());
}
