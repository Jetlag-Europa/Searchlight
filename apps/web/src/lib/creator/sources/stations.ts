import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { round6 } from "@/lib/creator/geometry/positions";
import {
  addLines,
  type MergedStation,
  mergeStops,
  MODE_PRIORITY,
  modesOf,
} from "@/lib/creator/sources/stations/merge";
import { cleanStopName, withoutTown } from "@/lib/creator/sources/stations/names";
import { openStreetMap } from "@/lib/creator/sources/stations/osm";
import type { StationData, StationSource, Stop } from "@/lib/creator/sources/stations/source";
import { timetables } from "@/lib/creator/sources/stations/timetables";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Station } from "@/lib/creator/state/doc";

/** Where stations come from, those with the best names and places first. */
const STATION_SOURCES: readonly StationSource[] = [openStreetMap, timetables];

/**
 * Bus stops of the timetables, which know how important each is, with the stations
 * OpenStreetMap has; all of its stops where there are no timetables.
 */
async function loadBuses(ctx: FetchContext): Promise<Stop[]> {
  const [stops, stations] = await Promise.all([
    timetables.loadBuses(ctx),
    openStreetMap.loadBusStations(ctx).catch(() => []),
  ]);
  ctx.signal.throwIfAborted();
  return stops.length > 0 ? [...stations, ...stops] : openStreetMap.loadBuses(ctx);
}

/** What the sources have; one that doesn't answer is done without, unless none knows a stop. */
async function askSources(ctx: FetchContext): Promise<StationData[]> {
  const answers = await Promise.allSettled(STATION_SOURCES.map((source) => source.load(ctx)));
  ctx.signal.throwIfAborted();
  const data = answers.map((a) => (a.status === "fulfilled" ? a.value : { stops: [] }));
  const failed = answers.find((a) => a.status === "rejected");
  if (failed && data.every((d) => d.stops.length === 0)) throw failed.reason;
  return data;
}

const byNumber = new Intl.Collator("en", { numeric: true });

function toStation(station: MergedStation, englishNames: boolean, allKnown: boolean): Station {
  const { members, lines } = station;
  const [best] = members;
  const english = englishNames && members.find((m) => m.nameEn)?.nameEn;
  const modes = modesOf(station);
  const isServed = lines.size > 0 || members.some((m) => m.isScheduled);
  return {
    uid: `st-${best.ref}`,
    osmId: best.ref,
    name: cleanStopName(english || best.name),
    lng: round6(best.lng),
    lat: round6(best.lat),
    enabled: true,
    modes,
    modePriority: MODE_PRIORITY[modes[0]],
    importance: Math.max(...members.map((m) => m.importance ?? 0)),
    ...(lines.size > 0 && { lines: [...lines].sort(byNumber.compare) }),
    ...(allKnown && !isServed && { unserved: true }),
  };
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
export async function loadStations(ctx: FetchContext, withBuses: boolean): Promise<Station[]> {
  const [data, buses] = await Promise.all([askSources(ctx), withBuses ? loadBuses(ctx) : []]);
  const inside = [...data.map((d) => d.stops), buses].map((stops) =>
    stops.filter((s) => pointInPlayAreaMask(s.lng, s.lat, ctx.playArea)),
  );
  const merged = mergeStops(inside);
  const lines = data.flatMap((d) => d.lines ?? []);
  addLines(merged, lines);
  // A station that no line or timetable has is a museum railway's or closed, if they have the others.
  const scheduled = merged.filter((m) => m.members.some((s) => s.isScheduled)).length;
  const allKnown = lines.length > 0 || scheduled > merged.length / 2;
  const stations = merged.map((m) => toStation(m, ctx.englishNames, allKnown));
  const names = withoutTown(
    stations.map((s) => s.name),
    townsOf(ctx, data),
  );
  return stations
    .map((s, i) => ({ ...s, name: names[i] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
