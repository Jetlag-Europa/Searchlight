import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { round6 } from "@/lib/creator/geometry/positions";
import { normalizeMatchName } from "@/lib/creator/names";
import type { StationTypeId } from "@/lib/creator/presets";
import { fromParts } from "@/lib/creator/sources/parts";
import { mapInSlices } from "@/lib/creator/sources/slices";
import {
  addLines,
  type MergedStation,
  mergeStops,
  MODE_PRIORITY,
  modesOf,
} from "@/lib/creator/sources/stations/merge";
import { namesOnMap, withoutPlatforms } from "@/lib/creator/sources/stations/names";
import { openStreetMap } from "@/lib/creator/sources/stations/osm";
import type {
  BusSource,
  StationData,
  StationSource,
  Stop,
} from "@/lib/creator/sources/stations/source";
import { timetables } from "@/lib/creator/sources/stations/timetables";
import type { FetchContext } from "@/lib/creator/sources/types";
import { askStationWikipedias } from "@/lib/creator/sources/wikipedias";
import { isHeavy } from "@/lib/creator/spacing";
import type { Station } from "@/lib/creator/state/doc";

/** Where stations come from, those with the best names and places first. */
const STATION_SOURCES: readonly StationSource[] = [openStreetMap, timetables];

/** Whether the map has something from this source, such as bus stops. */
const isOnMap = ({ onMap = [] }: FetchContext, { refs }: StationSource, mode?: StationTypeId) =>
  onMap.some((s) => s.ref && refs?.test(s.ref) && (!mode || s.modes?.[0] === mode));

/** Bus stops of the first source that has any, with the bus stations of the others. */
async function loadBuses(ctx: FetchContext, sources: readonly StationSource[]): Promise<Stop[]> {
  const inOrder = sources
    .flatMap((source) => (source.buses ? [{ source, name: source.name, ...source.buses }] : []))
    .sort((a, b) => a.priority - b.priority);
  const failures = new Map<BusSource["load"], unknown>();
  const ask = (name: string, load: BusSource["load"]): Promise<Stop[]> =>
    fromParts(
      ctx.playArea,
      (part) => load({ ...ctx, playArea: part }),
      (stop) => stop.ref,
    ).catch((reason) => {
      ctx.signal.throwIfAborted();
      ctx.lacks(name);
      failures.set(load, reason);
      return [];
    });
  const stations = inOrder.map(({ name, loadStations }) =>
    loadStations ? ask(name, loadStations) : [],
  );
  for (const [i, { source, name, load }] of inOrder.entries()) {
    const stops = await ask(name, load);
    // Those of another source would go by other names and ids.
    if (failures.has(load) && isOnMap(ctx, source, "bus")) break;
    if (stops.length === 0) continue;
    const others = await Promise.all(stations.filter((_, n) => n !== i));
    return [...others.flat(), ...stops];
  }
  for (const reason of failures.values()) throw reason;
  return [];
}

/** A source's data for all parts of the play area. */
async function loadParts(
  load: NonNullable<StationSource["load"]>,
  ctx: FetchContext,
): Promise<StationData> {
  const parts: StationData[] = [];
  const stops = await fromParts(
    ctx.playArea,
    async (part) => {
      const data = await load({ ...ctx, playArea: part });
      parts.push(data);
      return data.stops;
    },
    (stop) => stop.ref,
  );
  return {
    stops,
    lines: parts.flatMap((p) => p.lines ?? []),
    cities: [...new Set(parts.flatMap((p) => p.cities ?? []))],
  };
}

/**
 * What the sources have; one that doesn't answer is done without, unless none knows a stop.
 * The main one has to answer when the map has stations from it: those of the others go by
 * other names and ids.
 */
async function askSources(
  ctx: FetchContext,
  sources: readonly StationSource[],
): Promise<StationData[]> {
  const answers = await Promise.allSettled(
    sources.map(({ load }) => (load ? loadParts(load, ctx) : { stops: [] })),
  );
  ctx.signal.throwIfAborted();
  const data = answers.map((a) => (a.status === "fulfilled" ? a.value : { stops: [] }));
  const failed = answers.find((a) => a.status === "rejected");
  const isMainNeeded = answers[0].status === "rejected" && isOnMap(ctx, sources[0]);
  if (failed && (isMainNeeded || data.every((d) => d.stops.length === 0))) throw failed.reason;
  answers.forEach((a, i) => a.status === "rejected" && ctx.lacks(sources[i].name));
  return data;
}

const byNumber = new Intl.Collator("en", { numeric: true });

const isTrainStation = ({ members }: MergedStation) =>
  members.some((m) => m.modes.some((mode) => mode === "rail" || mode === "suburban"));

/** Its stops, without those of buses: they don't make a tram stop more important. */
function mainStops({ members }: MergedStation): Stop[] {
  const others = members.filter((m) => m.modes.some((mode) => mode !== "bus"));
  return others.length > 0 ? others : members;
}

const isMapped = ({ members }: MergedStation) => members.some((m) => !m.isScheduled);
const isScheduled = (station: MergedStation) => mainStops(station).some((m) => m.isScheduled);

/** Whose service the sources know, so that a station without any has none. */
interface Known {
  lines: boolean;
  /** Timetables have most train stations. */
  trains: boolean;
  /** The map has most train stations. */
  mapped: boolean;
  buses: boolean;
}

function toStation(station: MergedStation, englishNames: boolean, known: Known): Station {
  const { members, lines, lineModes } = station;
  const [best] = members;
  const english = englishNames && members.find((m) => m.nameEn)?.nameEn;
  // A train without a number that no timetable has is for tourists: Puffing Billy near Melbourne.
  const isOnLine = lineModes.size > 0 && !(known.trains && station.isUnnumbered);
  // A train's stop that the map lacks is a junction or a signal: "Km 11,000 +0,010" in Prague.
  const isDoubtful = known.mapped && isTrainStation(station) && !isMapped(station);
  const isServed = isOnLine || (isScheduled(station) && !isDoubtful);
  const main = mainStops(station);
  const buses = members.filter((m) => m.modes.includes("bus"));
  // Where buses run instead of the trams, it is a bus stop.
  const isBusStop = buses.length > 0 && (main === members || (known.lines && !isServed));
  const modes: StationTypeId[] = isBusStop ? ["bus"] : modesOf(station);
  const isUnserved = isBusStop
    ? known.buses && !buses.some((m) => m.isScheduled)
    : known.lines && !isServed;
  return {
    uid: `st-${best.ref}`,
    osmId: best.ref,
    name: english || best.name,
    lng: round6(best.lng),
    lat: round6(best.lat),
    enabled: true,
    modes,
    modePriority: MODE_PRIORITY[modes[0]],
    importance: Math.max(...(isBusStop ? buses : main).map((m) => m.importance ?? 0)),
    ...(lines.size > 0 && { lines: [...lines].sort(byNumber.compare) }),
    ...(isUnserved && { unserved: true }),
  };
}

/** Every name its stops have, but the one it goes by. */
function altNamesOf({ members }: MergedStation, name: string): string[] {
  const others = new Map([[normalizeMatchName(name), name]]);
  for (const other of members.flatMap((m) => [m.name, ...(m.altNames ?? [])])) {
    const plain = normalizeMatchName(other);
    if (!others.has(plain)) others.set(plain, other);
  }
  return [...others.values()].slice(1);
}

/** The city the map is about; a map with several cities needs their names. */
function townsOf({ playArea }: FetchContext, data: readonly StationData[]): string[] {
  const cities = data.flatMap((d) => d.cities ?? []);
  const names = playArea.features.map((f): unknown => f.properties?.name);
  return [
    ...(cities.length === 1 ? cities : []),
    ...names.flatMap((name) =>
      typeof name === "string" ? [name.replace(/ and around$/, "")] : [],
    ),
  ];
}

/** All stations in the play area with their lines, one entry each however many sources have it. */
export async function loadStations(
  ctx: FetchContext,
  withBuses: boolean,
  sources = STATION_SOURCES,
): Promise<Station[]> {
  const [data, buses] = await Promise.all([
    askSources(ctx, sources),
    withBuses ? loadBuses(ctx, sources) : [],
  ]);
  const inside = [...data.map((d) => d.stops), buses].map((stops) =>
    withoutPlatforms(stops.filter((s) => pointInPlayAreaMask(s.lng, s.lat, ctx.playArea))),
  );
  const towns = townsOf(ctx, data);
  const merged = await mergeStops(inside, towns, ctx.signal);
  const lines = data.flatMap((d) => d.lines ?? []);
  await addLines(merged, lines, ctx.signal);
  // A station that no line or timetable has is a museum railway's or closed, if they have the others.
  const areMost = (all: readonly MergedStation[], are: (station: MergedStation) => boolean) =>
    all.filter(are).length > all.length / 2;
  const trains = merged.filter(isTrainStation);
  const known: Known = {
    lines: lines.length > 0 || areMost(merged, isScheduled),
    trains: areMost(trains, isScheduled),
    mapped: areMost(trains, isMapped),
    // Only timetables have the lines of buses.
    buses: buses.some((stop) => stop.isScheduled),
  };
  const stations = await mapInSlices(merged, ctx.signal, (m) =>
    toStation(m, ctx.englishNames, known),
  );
  const stops = merged.map(({ members }, i) => ({
    name: stations[i].name,
    others: members.flatMap((m) => [m.name, ...(m.altNames ?? [])]),
    isHeavy: isHeavy(stations[i]),
  }));
  const names = await namesOnMap(stops, towns, ctx.signal);
  const itemsOf = (station: MergedStation) =>
    mainStops(station).flatMap((m) => /Q\d+/.exec(m.wikidata ?? "")?.[0] ?? []);
  const served = merged.filter((_, i) => !stations[i].unserved);
  const wikipedias = await askStationWikipedias(
    [...new Set(served.flatMap(itemsOf))].sort(),
    ctx.signal,
  );
  const fameOf = (station: MergedStation) => {
    const counts = itemsOf(station).map((item) => wikipedias.get(item));
    return counts.includes(undefined) ? undefined : Math.max(0, ...(counts as number[]));
  };
  const named = await mapInSlices([...stations.entries()], ctx.signal, ([i, station]) => ({
    ...station,
    wikipedias: fameOf(merged[i]),
    name: names[i],
    altNames: altNamesOf(merged[i], names[i]),
  }));
  return named.sort((a, b) => byNumber.compare(a.name, b.name));
}
