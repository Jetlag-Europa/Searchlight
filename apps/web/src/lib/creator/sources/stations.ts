import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { round6 } from "@/lib/creator/geometry/positions";
import { normalizeMatchName } from "@/lib/creator/names";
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

/** Bus stops of the first source that has any, with the bus stations of the others. */
async function loadBuses(ctx: FetchContext, sources: readonly StationSource[]): Promise<Stop[]> {
  const inOrder = sources
    .flatMap(({ name, buses }) => (buses ? [{ name, ...buses }] : []))
    .sort((a, b) => a.priority - b.priority);
  let failure: { reason: unknown } | undefined;
  const ask = (name: string, load: BusSource["load"]): Promise<Stop[]> =>
    fromParts(
      ctx.playArea,
      (part) => load({ ...ctx, playArea: part }),
      (stop) => stop.ref,
    ).catch((reason) => {
      ctx.signal.throwIfAborted();
      ctx.lacks(name);
      failure = { reason };
      return [];
    });
  const stations = inOrder.map(({ name, loadStations }) =>
    loadStations ? ask(name, loadStations) : [],
  );
  for (const [i, { name, load }] of inOrder.entries()) {
    const stops = await ask(name, load);
    if (stops.length === 0) continue;
    const others = await Promise.all(stations.filter((_, n) => n !== i));
    return [...others.flat(), ...stops];
  }
  if (failure) throw failure.reason;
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

/** What the sources have; one that doesn't answer is done without, unless none knows a stop. */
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
  if (failed && data.every((d) => d.stops.length === 0)) throw failed.reason;
  answers.forEach((a, i) => a.status === "rejected" && ctx.lacks(sources[i].name));
  return data;
}

const byNumber = new Intl.Collator("en", { numeric: true });

const isTrainStation = ({ members }: MergedStation) =>
  members.some((m) => m.modes.some((mode) => mode === "rail" || mode === "suburban"));

/** Whose service the sources know, so that a station without any has none. */
interface Known {
  lines: boolean;
  /** Timetables have most train stations. */
  trains: boolean;
  buses: boolean;
}

function toStation(station: MergedStation, englishNames: boolean, known: Known): Station {
  const { members, lines, lineModes } = station;
  const [best] = members;
  const english = englishNames && members.find((m) => m.nameEn)?.nameEn;
  const modes = modesOf(station);
  // A train without a number that no timetable has is for tourists: Puffing Billy near Melbourne.
  const isOnLine = lineModes.size > 0 && !(known.trains && station.isUnnumbered);
  const isServed = isOnLine || members.some((m) => m.isScheduled);
  return {
    uid: `st-${best.ref}`,
    osmId: best.ref,
    name: english || best.name,
    lng: round6(best.lng),
    lat: round6(best.lat),
    enabled: true,
    modes,
    modePriority: MODE_PRIORITY[modes[0]],
    importance: Math.max(...members.map((m) => m.importance ?? 0)),
    ...(lines.size > 0 && { lines: [...lines].sort(byNumber.compare) }),
    ...((modes[0] === "bus" ? known.buses : known.lines) && !isServed && { unserved: true }),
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
  const areScheduled = (all: readonly MergedStation[]) =>
    all.filter((m) => m.members.some((s) => s.isScheduled)).length > all.length / 2;
  const known: Known = {
    lines: lines.length > 0 || areScheduled(merged),
    trains: areScheduled(merged.filter(isTrainStation)),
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
  const itemsOf = ({ members }: MergedStation) =>
    members.flatMap((m) => /Q\d+/.exec(m.wikidata ?? "")?.[0] ?? []);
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
