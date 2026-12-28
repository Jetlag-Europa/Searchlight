import type { FeatureEnabledFor, PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import type { LayerSource } from "@/lib/creator/assemble";
import { type Downloads, downloadsFor } from "@/lib/creator/build/downloads";
import { chooseStations, newDoc } from "@/lib/creator/build/settings";
import { CATALOGUE, categoryOf, REGIONS_PREFIX } from "@/lib/creator/catalogue";
import { sumFeatureVertices } from "@/lib/creator/importFile";
import { type GameScale, REGION_POLY_PALETTE, type StationTypeId } from "@/lib/creator/presets";
import {
  countryAt,
  loadOutline,
  type PlaceSuggestion,
  suggestPlaces,
} from "@/lib/creator/sources/geocode";
import { forgetAnswers } from "@/lib/creator/sources/net";
import { isPlaceCategory, loadPlaces } from "@/lib/creator/sources/places";
import {
  draftSets,
  findRegionSets,
  loadRegions,
  loadRegionsAround,
  type RegionSet,
} from "@/lib/creator/sources/regions";
import { loadStations } from "@/lib/creator/sources/stations";
import type { Category, FetchContext } from "@/lib/creator/sources/types";
import type { CreatorAction, CreatorDoc, Layer, Place } from "@/lib/creator/state/doc";
import { $doc, dispatch, openDoc } from "@/lib/creator/state/store";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";

export { loadOutline, type PlaceSuggestion, suggestPlaces };

export interface Town {
  id: string;
  name: string;
  areaKm2: number;
  outline: PlayAreaFeatureCollection["features"][number]["geometry"];
}

/** The towns (or districts, regions) in and around the play area, for the area editor. */
export async function loadTowns(
  playArea: PlayAreaFeatureCollection,
  level: "towns" | "districts" | "regions",
  signal: AbortSignal,
): Promise<Town[]> {
  const ctx = downloadsFor(playArea).context({ signal });
  const regions = await loadRegionsAround(ctx, level);
  return regions
    .map(({ ref, name, nameEn, shape }) => ({
      id: ref,
      name: (ctx.englishNames && nameEn) || name,
      areaKm2: turf.area({ type: "Feature", properties: {}, geometry: shape }) / 1e6,
      outline: shape,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ── Questions ──────────────────────────────────────────────────────────────

type LayerOptions = Omit<LayerSource, "key">;

/** A question to download. */
type Wanted = LayerSource & { name: string };

const isRegions = (key: string) => key.startsWith(REGIONS_PREFIX);

/** The kinds of question that make sense about this many places. */
function kindsFor(category: Category, count: number, size: GameScale): FeatureEnabledFor[] {
  // With a single one, everybody's nearest is the same.
  if (count === 1) return category.kinds.filter((kind) => kind === "measuring");
  return category.kinds.filter(
    (kind) => kind !== "tentacle" || category.tentaclesIn?.includes(size),
  );
}

const countOf = (items: readonly Place[]) => items.filter((p) => !p.extra).length;

const PLACE_CATEGORIES = CATALOGUE.filter(isPlaceCategory);

/** Places of every kind in the catalogue, downloaded together once. */
function allPlaces(downloads: Downloads, ctx: FetchContext): Promise<Map<string, Place[]>> {
  const key = `${ctx.englishNames}`;
  let places = downloads.places.get(key);
  if (!places) {
    places = loadPlaces(PLACE_CATEGORIES, ctx);
    downloads.places.set(key, places);
    places.then(
      (found) => {
        for (const [id, items] of found) downloads.counts.set(id, countOf(items));
      },
      () => downloads.places.delete(key),
    );
  }
  return places;
}

function itemsFor(
  downloads: Downloads,
  category: Category,
  ctx: FetchContext,
  { toleranceMeters, marginKm }: LayerOptions,
): Promise<Place[]> {
  if (isRegions(category.id)) {
    return loadRegions(category.id.slice(REGIONS_PREFIX.length), ctx, toleranceMeters);
  }
  if ("load" in category.source) return category.source.load(ctx, toleranceMeters);
  if (!isPlaceCategory(category)) return Promise.resolve([]);
  const isShared = !marginKm && PLACE_CATEGORIES.includes(category);
  const places = isShared ? allPlaces(downloads, ctx) : loadPlaces([category], ctx, marginKm);
  return places.then((found) => found.get(category.id) ?? []);
}

/** Up to here, regions are checked and mended so that none overlap, which makes the game faster. */
const MOST_MENDED = 400;

async function withoutOverlaps(items: Place[]): Promise<{ items: Place[]; noOverlaps: boolean }> {
  if (items.length > MOST_MENDED) return { items, noOverlaps: false };
  try {
    const regions = items.map(({ name, geometry }) => ({
      type: "Feature" as const,
      properties: { name },
      geometry: geometry as Polygon | MultiPolygon,
    }));
    const mended = await requestGeometry({ kind: "removeRegionOverlaps", regions });
    return {
      items: items.map((item, i) => ({
        ...item,
        geometry: mended[i].geometry as Place["geometry"],
      })),
      noOverlaps: true,
    };
  } catch {
    return { items, noOverlaps: false };
  }
}

/** The layer from a source, or null when the play area has nothing of the kind. */
async function loadWanted(
  downloads: Downloads,
  { name, ...source }: Wanted,
  ctx: FetchContext,
): Promise<Layer | null> {
  const category = categoryOf(source.key);
  if (!category) throw new Error(`Unknown source ${source.key}`);
  const found = await itemsFor(downloads, category, ctx, source);
  if (found.length === 0) return null;
  const { items, noOverlaps } = isRegions(source.key)
    ? await withoutOverlaps(found)
    : { items: found, noOverlaps: false };
  const { size, layers } = $doc.get();
  const sets = layers.filter((l) => l.source && isRegions(l.source.key)).length;
  return {
    id: crypto.randomUUID(),
    name,
    family: category.family,
    enabledFor: kindsFor(category, countOf(items) || items.length, size),
    color: isRegions(source.key)
      ? REGION_POLY_PALETTE[sets % REGION_POLY_PALETTE.length]
      : category.color,
    ...(category.icon && { icon: category.icon }),
    ...(category.limit && { limit: category.limit }),
    kmlGroup: category.kmlGroup,
    source,
    noOverlaps,
    items,
    vertexCount: sumFeatureVertices(items),
  };
}

const layerWith = (key: string) => $doc.get().layers.find((l) => l.source?.key === key);

/** Downloads a question and puts it on the map in the order of the list. */
const runWanted = (downloads: Downloads, wanted: Wanted) =>
  downloads.run(wanted.key, async (signal) => {
    const layer = await loadWanted(downloads, wanted, downloads.context({ signal }));
    if (!layer || (countOf(layer.items) === 0 && !layerWith(wanted.key))) return "none";
    downloads.deliver({ type: "layer/fetched", layer, order: Object.keys(downloads.jobs) });
    return "done";
  });

/**
 * Adds or refreshes the question from a source key (see `LayerSource`). Resolves to
 * its layer's id, or null when there is nothing of the kind or it can't be had.
 */
export async function loadLayer(
  key: string,
  { silent, ...options }: LayerOptions & { silent?: boolean } = {},
): Promise<string | null> {
  const { playArea } = $doc.get();
  const category = categoryOf(key);
  if (!playArea || !category) return null;
  const downloads = downloadsFor(playArea);
  const before = layerWith(key);
  if (before && options.toleranceMeters === undefined && options.marginKm === undefined) {
    // "Get again" wants what is new.
    await forgetAnswers();
    downloads.places.clear();
  }
  const name =
    before?.name ?? (isRegions(key) ? await regionSetName(downloads, key) : null) ?? category.name;
  const wanted: Wanted = { ...before?.source, ...options, key, name };
  if (!downloads.jobs[key]) downloads.announce({ [key]: name });
  await downloads.run(key, async (signal) => {
    const layer = await loadWanted(downloads, wanted, downloads.context({ signal }));
    if (!layer) return "none";
    const action: CreatorAction = { type: "layer/fetched", layer };
    if (silent || !downloads.isCurrent) downloads.deliver(action);
    else dispatch(action);
    return "done";
  });
  return downloads.jobs[key]?.state === "done" ? (layerWith(key)?.id ?? null) : null;
}

// ── Regions ────────────────────────────────────────────────────────────────

/** A set of regions covering the play area, such as 12 "Kreis". */
export interface RegionLevel {
  /** The `LayerSource` key that loads it. */
  key: string;
  name: string;
  count: number;
}

/** The sets of regions this play area can be divided into, coarse to fine. */
export async function findRegionLevels(
  playArea: PlayAreaFeatureCollection,
): Promise<RegionLevel[]> {
  const sets = await findRegionSets(downloadsFor(playArea).context());
  return sets.map(({ id, name, count }) => ({ key: REGIONS_PREFIX + id, name, count }));
}

async function regionSetName(downloads: Downloads, key: string): Promise<string | null> {
  try {
    const levels = await findRegionLevels(downloads.area);
    return levels.find((level) => level.key === key)?.name ?? null;
  } catch {
    return null;
  }
}

const DRAFT_REGION_SETS: Record<GameScale, number> = { small: 1, medium: 2, large: 3 };

const asWanted = ({ id, name }: RegionSet): Wanted => ({ key: REGIONS_PREFIX + id, name });

/** Finds out which sets of regions there are and downloads those chosen, in place of the job "regions". */
const runRegions = (downloads: Downloads, choose: (sets: RegionSet[]) => Wanted[]) =>
  downloads.run("regions", async (signal) => {
    const chosen = choose(await findRegionSets(downloads.context({ signal })));
    if (chosen.length === 0) return "none";
    downloads.announce(namesOf(chosen), "regions");
    await Promise.all(chosen.map((wanted) => runWanted(downloads, wanted)));
    return "done";
  });

const namesOf = (wanted: readonly Wanted[]) =>
  Object.fromEntries(wanted.map(({ key, name }) => [key, name]));

// ── Whole maps ─────────────────────────────────────────────────────────────

/** Countries where signs aren't in Latin letters: English names are easier to play with. */
const OTHER_SCRIPTS =
  /^(AE|AM|BG|BH|BY|CN|DZ|EG|GE|GR|HK|IL|IQ|IR|JO|JP|KH|KR|KW|KZ|LA|LB|LK|MA|MK|MM|MN|MO|NP|OM|QA|RU|SA|SY|TH|TN|TW|UA)$/;

/** Miles and English names where people use those. */
async function adaptToCountry(
  downloads: Downloads,
  name: string,
  outline: PlayAreaFeatureCollection,
): Promise<void> {
  const country = await countryAt(outline, downloads.signal);
  if (country === "US") {
    const { radius, radars } = newDoc(name, downloads.area, "miles");
    downloads.deliver({
      type: "all",
      actions: [
        { type: "unit", unit: "miles" },
        { type: "set", patch: { radius, radars } },
      ],
    });
  }
  if (country && OTHER_SCRIPTS.test(country)) {
    downloads.deliver({ type: "set", patch: { englishNames: true } });
  }
}

/** Downloads the stations, at first also choosing which of them are zones. */
function runStations(downloads: Downloads, choose = false): Promise<void> {
  const ready = downloads.run("stations", async (signal) => {
    const ctx = downloads.context({ signal });
    const { size, stationRules } = $doc.get();
    let buses = !choose && stationRules.modes.includes("bus");
    for (;;) {
      const stations = await loadStations(ctx, buses);
      const actions: CreatorAction[] = [{ type: "stations/fetched", stations }];
      const choice = choose && chooseStations(stations, size, downloads.area, buses);
      if (choice) actions.unshift({ type: "stations/rules", patch: choice.rules });
      downloads.deliver({ type: "all", actions });
      if (choice && choice.needsBuses) buses = true;
      else return stations.length > 0 ? "done" : "none";
    }
  });
  downloads.stationsReady = ready;
  return ready;
}

/** Starts a new map from an outline: picks the size, then downloads a complete draft. */
export function startMap(name: string, playArea: PlayAreaFeatureCollection): void {
  // A copy, as picking the same place again is another map.
  const area = { ...playArea };
  const downloads = downloadsFor(area);
  const doc = newDoc(name, area, "meters");
  const drafted = CATALOGUE.filter((c) => c.draftIn.includes(doc.size)).map(
    ({ id, name }): Wanted => ({ key: id, name }),
  );
  downloads.announce({ stations: "Stations", regions: "Regions", ...namesOf(drafted) });
  openDoc(doc);
  downloads.show();
  void adaptToCountry(downloads, name, playArea)
    .catch(() => {})
    .then(() => {
      if (downloads.signal.aborted) return;
      void runStations(downloads, true);
      void runRegions(downloads, (sets) =>
        draftSets(sets, DRAFT_REGION_SETS[doc.size]).map(asWanted),
      );
      for (const wanted of drafted) void runWanted(downloads, wanted);
    });
}

const isEdited = (layer: Layer) =>
  layer.items.some((p) => p.nameEdited || p.pinned || p.off === "user");

/** Changes the play area of the current map and downloads what is missing. */
export function changeArea(playArea: PlayAreaFeatureCollection): void {
  const { playArea: areaBefore, layers, stations } = $doc.get();
  const jobsBefore = areaBefore ? downloadsFor(areaBefore).jobs : {};
  dispatch({ type: "area", playArea }, { label: "Play area changed" });

  const onMap = layers.flatMap(({ source, name }): Wanted[] =>
    source && categoryOf(source.key) ? [{ ...source, name }] : [],
  );
  // What the smaller area had none of may be in the larger one.
  const missing = Object.entries(jobsBefore)
    .filter(([key, { state }]) => categoryOf(key) && !isRegions(key) && state !== "done")
    .map(([key, { name }]): Wanted => ({ key, name }));
  const wanted = [...onMap.filter((w) => !isRegions(w.key)), ...missing];
  const regions = layers.filter((l) => l.source && isRegions(l.source.key));
  // Stations from a file are the organiser's choice: nothing is added to them.
  const hasDownloaded = stations.length === 0 || stations.some((s) => !s.custom);

  const downloads = downloadsFor(playArea);
  downloads.announce({
    ...(hasDownloaded && { stations: "Stations" }),
    ...((regions.length > 0 || jobsBefore.regions) && { regions: "Regions" }),
    ...namesOf(wanted),
  });
  if (hasDownloaded) void runStations(downloads);
  if (downloads.jobs.regions) {
    void runRegions(downloads, (sets) => regionsAfter(downloads, regions, sets));
  }
  for (const w of wanted) void runWanted(downloads, w);
}

/** As many sets of regions as before: other ones instead of those that don't cover the new area, unless edited. */
function regionsAfter(downloads: Downloads, before: Layer[], sets: RegionSet[]): Wanted[] {
  const offered = new Set(sets.map((set) => asWanted(set).key));
  const kept = before.filter((l) => offered.has(l.source!.key) || isEdited(l));
  for (const layer of before) {
    if (!kept.includes(layer)) downloads.deliver({ type: "layer/remove", id: layer.id });
  }
  const keys = new Set(kept.map((l) => l.source!.key));
  const others = sets.filter((set) => !keys.has(asWanted(set).key));
  return [
    ...draftSets(others, Math.max(1, before.length) - kept.length).map(asWanted),
    ...kept.map((l): Wanted => ({ ...l.source!, name: l.name })),
  ];
}

/** Switches a kind of station on or off, downloading it the first time. */
export function setStationMode(mode: StationTypeId, on: boolean): void {
  const { playArea, stations, stationRules } = $doc.get();
  const others = stationRules.modes.filter((m) => m !== mode);
  dispatch({ type: "stations/rules", patch: { modes: on ? [...others, mode] : others } });
  if (!on || !playArea || stations.some((s) => !s.custom && s.modes?.includes(mode))) return;
  const downloads = downloadsFor(playArea);
  if (!downloads.jobs.stations) downloads.announce({ stations: "Stations" });
  void runStations(downloads);
}

/** Shows English or local names, and keeps the names given by hand. */
export async function setEnglishNames(on: boolean): Promise<void> {
  const doc: CreatorDoc = $doc.get();
  const actions: CreatorAction[] = [{ type: "set", patch: { englishNames: on } }];
  if (doc.playArea) {
    const downloads = downloadsFor(doc.playArea);
    const ctx = downloads.context({ englishNames: on });
    const renamed = await Promise.allSettled([
      ...(doc.stations.some((s) => !s.custom)
        ? [
            loadStations(ctx, doc.stationRules.modes.includes("bus")).then(
              (stations): CreatorAction => ({ type: "stations/fetched", stations }),
            ),
          ]
        : []),
      ...doc.layers.flatMap(({ name, source }) =>
        source && categoryOf(source.key)
          ? [
              loadWanted(downloads, { ...source, name }, ctx).then(
                (layer) => layer && ({ type: "layer/fetched", layer } as const),
              ),
            ]
          : [],
      ),
    ]);
    if ($doc.get().playArea !== doc.playArea) return;
    for (const result of renamed) {
      if (result.status === "fulfilled" && result.value) actions.push(result.value);
    }
  }
  dispatch({ type: "all", actions });
}

/** Tries a failed download again. */
export function retryJob(key: string): void {
  const { playArea } = $doc.get();
  if (playArea) downloadsFor(playArea).retry(key);
}

/** Stops everything still downloading; what arrived stays. */
export function stopBuild(): void {
  const { playArea } = $doc.get();
  if (playArea) downloadsFor(playArea).stop();
}

/** How many of a category there are in the play area, once known from the last places download. */
export function knownCount(categoryId: string): number | null {
  const { playArea } = $doc.get();
  if (!playArea) return null;
  const { counts, jobs } = downloadsFor(playArea);
  return counts.get(categoryId) ?? (jobs[categoryId]?.state === "none" ? 0 : null);
}

/** Finds out `knownCount` for all kinds of places, as for a map opened again. */
export async function countPlaces(): Promise<void> {
  const { playArea } = $doc.get();
  if (!playArea) return;
  const downloads = downloadsFor(playArea);
  if (downloads.counts.size === 0) await allPlaces(downloads, downloads.context());
}
