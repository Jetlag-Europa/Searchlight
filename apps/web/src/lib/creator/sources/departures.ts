import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { coreName, coreNamesOf } from "@/lib/creator/names";
import type { StationTypeId } from "@/lib/creator/presets";
import { areaBox } from "@/lib/creator/sources/areaShape";
import {
  type DepartureFile,
  type DepartureGroup,
  hasDepartures,
  loadDepartures,
  minutesIn,
  placeOf,
  type Service,
  type ServiceKind,
  serviceKindOf,
  weekdayOf,
} from "@/lib/creator/sources/departures/service";
import { fareStation, SAME_NAME_METERS } from "@/lib/creator/sources/fareZones";
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import { mapInSlices } from "@/lib/creator/sources/slices";
import type { DepartureCount, DepartureCounts, DepartureWindow } from "@/lib/creator/state/curate";
import type { Station } from "@/lib/creator/state/doc";

/** With another name, a stop has to be right there; those of buses are close to one another. */
const OTHER_NAME_METERS: Record<DepartureGroup, number> = { stations: 150, buses: 60 };
/** What some call trams, others call trains or a metro. */
const ON_RAILS: readonly ServiceKind[] = ["rail", "metro", "tram"];

const boxOf = (area: PlayAreaFeatureCollection): Bounds => areaBox(area, SAME_NAME_METERS / 1000);

export const mayHaveDepartures = (area: PlayAreaFeatureCollection, signal: AbortSignal) =>
  hasDepartures(boxOf(area), signal);

/** An operator whose timetable isn't out for the day, and the day to go by instead. */
export interface Substitute {
  operator: string;
  date: string;
}

/** What to know about the days that departures were counted on. */
export interface DepartureDays {
  /** Those with the most stations first. */
  substitutes: Substitute[];
  /** Operators for whom the day isn't like others of the same weekday. */
  unusual: string[];
}

// ── Which stop of the timetables a station is ──────────────────────────────

interface Found {
  file: DepartureFile;
  service: Service;
}
type Finder = (station: Station, kinds?: readonly ServiceKind[]) => Found[];

/**
 * Finds what stops at a station: for each kind of transport the nearest stop called like it, or one
 * right there. Several for a kind only from different regions, as at a border.
 */
async function finderFor(
  files: readonly DepartureFile[],
  group: DepartureGroup,
  box: Bounds,
  signal: AbortSignal,
): Promise<Finder> {
  const [west, south, east, north] = box;
  const stops = files.flatMap((file) =>
    file.stops.flatMap((stop) => {
      const [, lng, lat] = stop;
      return lng >= west && lng <= east && lat >= south && lat <= north ? { file, stop } : [];
    }),
  );
  const nearby = new Grid<(typeof stops)[number] & { core: string }>(SAME_NAME_METERS);
  await mapInSlices(stops, signal, (found) =>
    nearby.add(placeOf(found.stop), { ...found, core: coreName(found.stop[0]) }),
  );
  return (station, kinds) => {
    const names = coreNamesOf(station);
    const best = new Map<string, Found & { score: number }>();
    let others: (Found & { score: number })[] = [];
    for (const { file, stop, core } of nearby.near(station)) {
      const meters = metersBetween(station, placeOf(stop));
      const isNamesake = names.has(core) && meters <= SAME_NAME_METERS;
      if (!isNamesake && meters > OTHER_NAME_METERS[group]) continue;
      const score = Number(isNamesake) - meters / (SAME_NAME_METERS + 1);
      for (const service of stop[3]) {
        const found = { file, service, score };
        const [kind] = service;
        const key = `${file.region}:${kind}`;
        if (kinds && !kinds.includes(kind)) {
          if (isNamesake && ON_RAILS.includes(kind)) others.push(found);
        } else if (score > (best.get(key)?.score ?? -Infinity)) best.set(key, found);
      }
    }
    if (best.size > 0) return [...best.values()];
    // A light railway can be a tram on the map and a train in the timetable.
    if (!kinds?.some((kind) => ON_RAILS.includes(kind))) return [];
    others = others.sort((a, b) => b.score - a.score);
    return others.slice(0, 1);
  };
}

// ── Which day to go by ─────────────────────────────────────────────────────

const isOut = (state: string | undefined) => state === "1" || state === "2";

/**
 * Which of the file's dates tells about an operator: the day itself, or where its timetable isn't out
 * yet the latest ordinary day of the same weekday, which is the closest to it.
 */
function dayFor(
  { dates, operators }: DepartureFile,
  operator: number,
  { date, basedOn }: Pick<DepartureWindow, "date" | "basedOn">,
): number | undefined {
  const [, states] = operators[operator];
  for (const wanted of [date, basedOn]) {
    const day = wanted ? dates.indexOf(wanted) : -1;
    if (isOut(states[day])) return day;
  }
  const same = [...dates.keys()].filter((day) => weekdayOf(dates[day]) === weekdayOf(date));
  return same.findLast((day) => states[day] === "2") ?? same.findLast((day) => states[day] === "1");
}

/** `dayFor` for many stations, of few operators. */
function daysFor(window: DepartureWindow): (found: Found) => number | undefined {
  const known = new Map<DepartureFile, Map<number, number | undefined>>();
  return ({ file, service: [, operator] }) => {
    let days = known.get(file);
    if (!days) known.set(file, (days = new Map()));
    if (!days.has(operator)) days.set(operator, dayFor(file, operator, window));
    return days.get(operator);
  };
}

// ── What leaves then ───────────────────────────────────────────────────────

const bestOf = (a: DepartureCount, b: DepartureCount): DepartureCount => ({
  count: Math.max(a.count, b.count),
  longestWait: Math.min(a.longestWait, b.longestWait),
});

/** The longest time without a departure, also before the first and after the last one. */
const longestWaitIn = (minutes: readonly number[], { from, until }: DepartureWindow): number =>
  Math.max(...[...minutes, until].map((minute, i) => minute - (minutes[i - 1] ?? from)));

function countAt({ file, service }: Found, day: number, window: DepartureWindow): DepartureCount {
  const [, , ...directions] = service;
  return directions
    .map((to) => {
      const minutes = minutesIn(file, to, day, window);
      return { count: minutes.length, longestWait: longestWaitIn(minutes, window) };
    })
    .reduce(bestOf, { count: 0, longestWait: longestWaitIn([], window) });
}

// ── What the Creator asks for ──────────────────────────────────────────────

async function findersFor(
  area: PlayAreaFeatureCollection,
  date: string,
  groups: readonly DepartureGroup[],
  signal: AbortSignal,
): Promise<{ files: DepartureFile[]; find: Finder }> {
  const box = boxOf(area);
  const all = await Promise.all(
    groups.map(async (group) => {
      const files = await loadDepartures(box, date, group, signal);
      return { files, find: await finderFor(files, group, box, signal) };
    }),
  );
  return {
    files: all.flatMap(({ files }) => files),
    find: (station, kinds) => all.flatMap(({ find }) => find(station, kinds)),
  };
}

const kindsOf = ({ modes }: Pick<Station, "modes">): ServiceKind[] | undefined =>
  modes && [...new Set(modes.map(serviceKindOf))];

/** Whether the lookup of a station leaves out its buses, which have large files of their own. */
const withoutBuses = (kinds: readonly ServiceKind[] | undefined) =>
  kinds?.filter((kind) => kind !== "bus");

/** Nobody needs to know about a boat with two piers on a map of a whole country. */
const TOLD_SHARE = 0.02;

export interface CountedDepartures extends DepartureDays {
  counts: Map<string, DepartureCounts>;
}

/**
 * Counts what leaves at stations by kind of transport. Buses only when asked, or where nobody knows
 * what stops at a station, as in a loaded game.
 */
export async function countDepartures(
  stations: readonly Station[],
  area: PlayAreaFeatureCollection,
  window: DepartureWindow,
  withBuses: boolean,
  signal: AbortSignal,
): Promise<CountedDepartures> {
  const main = await findersFor(area, window.date, ["stations"], signal);
  const first = await mapInSlices(stations, signal, (station) => {
    const kinds = withoutBuses(kindsOf(station));
    return { station, found: kinds?.length === 0 ? [] : main.find(fareStation(station), kinds) };
  });
  const isLeft = ({ station }: (typeof first)[number]) =>
    station.modes ? withBuses && station.modes.includes("bus") : true;
  const buses = first.some(isLeft)
    ? await findersFor(area, window.date, ["buses"], signal)
    : undefined;

  const counts = new Map<string, DepartureCounts>();
  const substitutes = new Map<string, Substitute & { stations: number }>();
  const unusual = new Map<string, number>();
  const dayOf = daysFor(window);
  let listed = 0;
  await mapInSlices(first, signal, (looked) => {
    const { station } = looked;
    const ofBuses = buses && isLeft(looked) ? buses.find(fareStation(station), ["bus"]) : [];
    const found = [...looked.found, ...ofBuses];
    const own: DepartureCounts = {};
    for (const kind of kindsOf(station) ?? []) if (kind !== "bus" || withBuses) own[kind] = null;
    const asked = Object.keys(own) as ServiceKind[];
    for (const at of found) {
      const [kind, operator] = at.service;
      const day = dayOf(at);
      // Null when no timetable says.
      const count = day === undefined ? null : countAt(at, day, window);
      // One for another kind of transport on rails tells about the one it was found for.
      const isAsked = !station.modes || asked.includes(kind);
      for (const to of isAsked ? [kind] : asked.filter((k) => ON_RAILS.includes(k))) {
        const known = own[to] ?? null;
        own[to] = count && known ? bestOf(count, known) : (count ?? known);
      }
      if (day === undefined) continue;
      listed++;
      const [name, states] = at.file.operators[operator];
      const date = at.file.dates[day];
      if (date !== window.date) {
        const key = `${name} ${date}`;
        const known = substitutes.get(key)?.stations ?? 0;
        substitutes.set(key, { operator: name, date, stations: known + 1 });
      } else if (states[day] === "1") unusual.set(name, (unusual.get(name) ?? 0) + 1);
    }
    counts.set(station.uid, own);
  });
  const isWorthTelling = (stations: number) => stations >= listed * TOLD_SHARE;
  return {
    counts,
    substitutes: [...substitutes.values()]
      .filter((substitute) => isWorthTelling(substitute.stations))
      .sort((a, b) => b.stations - a.stations)
      .map(({ operator, date }) => ({ operator, date })),
    unusual: [...unusual]
      .filter(([, stations]) => isWorthTelling(stations))
      .sort(([, a], [, b]) => b - a)
      .map(([name]) => name),
  };
}

/** What leaves a station for one of the next ones. */
export interface DirectionAt {
  kind: ServiceKind;
  to: string;
  minutes: number[];
  longestWait: number;
  /** The day the times are from. */
  date: string;
}

/** Everything that leaves a station, the best directions first; only the `chosen` kinds if they are known. */
export async function departuresAt(
  station: Station,
  area: PlayAreaFeatureCollection,
  window: DepartureWindow,
  chosen: readonly StationTypeId[],
  signal: AbortSignal,
): Promise<DirectionAt[]> {
  const modes = station.modes?.filter((mode) => chosen.includes(mode));
  const kinds = modes && kindsOf({ modes });
  const isBus = !kinds || kinds.includes("bus");
  const groups = isBus ? (["stations", "buses"] as const) : (["stations"] as const);
  const { find } = await findersFor(area, window.date, groups, signal);
  const all: DirectionAt[] = [];
  for (const found of find(fareStation(station), kinds)) {
    const { file, service } = found;
    const [kind, operator, ...directions] = service;
    const day = dayFor(file, operator, window);
    if (day === undefined) continue;
    for (const direction of directions) {
      const to = file.names[direction[0]];
      const minutes = minutesIn(file, direction, day, window);
      const longestWait = longestWaitIn(minutes, window);
      if (minutes.length > 0) all.push({ kind, to, minutes, longestWait, date: file.dates[day] });
    }
  }
  const directions: DirectionAt[] = [];
  const byCount = (a: DirectionAt, b: DirectionAt) =>
    b.minutes.length - a.minutes.length || a.longestWait - b.longestWait;
  for (const own of all.sort(byCount)) {
    // At a border, two countries can have the same trains.
    const isKnown = directions.some(
      ({ kind, to, longestWait }) =>
        kind === own.kind && to === own.to && longestWait <= own.longestWait,
    );
    if (!isKnown) directions.push(own);
  }
  return directions;
}

/** Files that tell which days are ordinary: those of buses only where there is nothing else. */
async function filesForDays(
  area: PlayAreaFeatureCollection,
  date: string,
  signal: AbortSignal,
): Promise<DepartureFile[]> {
  const files = await loadDepartures(boxOf(area), date, "stations", signal);
  return files.length > 0 ? files : loadDepartures(boxOf(area), date, "buses", signal);
}

/** Share of the stops whose operators know a day as an ordinary one. */
function ordinaryShare(files: readonly DepartureFile[], date: string): number {
  let [ordinary, all] = [0, 0];
  for (const { dates, operators, stops } of files) {
    const day = dates.indexOf(date);
    for (const [, , , services] of stops)
      for (const [, operator] of services) {
        all++;
        if (operators[operator][1][day] === "2") ordinary++;
      }
  }
  return all && ordinary / all;
}

const sameWeekday = (files: readonly DepartureFile[], date: string): string[] =>
  [...new Set(files.flatMap(({ dates }) => dates))]
    .filter((other) => weekdayOf(other) === weekdayOf(date))
    .sort();

/** How near a day has to come to the one that is ordinary for the most stops. */
const NEARLY = 0.9;
/** How many weeks the first choice can be put off for a more ordinary day. */
const WEEKS_AHEAD = 8;

const nearlyBest = (files: readonly DepartureFile[], dates: readonly string[]): string[] => {
  const shares = new Map(dates.map((date) => [date, ordinaryShare(files, date)]));
  const most = Math.max(0, ...shares.values());
  return dates.filter((date) => most > 0 && shares.get(date)! >= most * NEARLY);
};

/** The first day from `date` on, and on its weekday, without a holiday or works; else `date`. */
export async function ordinaryDay(
  area: PlayAreaFeatureCollection,
  date: string,
  signal: AbortSignal,
): Promise<string> {
  const files = await filesForDays(area, date, signal);
  const later = sameWeekday(files, date).filter((other) => other >= date);
  return nearlyBest(files, later.slice(0, WEEKS_AHEAD))[0] ?? date;
}

/** Days to go by instead of `date`, the latest first: those most timetables are out for. */
export async function daysInstead(
  area: PlayAreaFeatureCollection,
  date: string,
  signal: AbortSignal,
): Promise<string[]> {
  const files = await filesForDays(area, date, signal);
  return nearlyBest(files, sameWeekday(files, date)).reverse();
}
