import type { Bounds } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";
import type { LngLat } from "@/lib/creator/sources/grid";
import { ask } from "@/lib/creator/sources/net";

/**
 * Has what leaves at every stop in some countries, to the minute and for each day the timetables are
 * out: https://github.com/Jetlag-Europa/frequencies. Its README explains the files, and new regions
 * are added there.
 */
export const DEPARTURES_URL = "https://frequencies.dev.jl-e.org";
const TIMEOUT_MS = 30_000;

/** Kinds of transport in timetables, which don't tell an S-Bahn from other trains. */
export type ServiceKind = Exclude<StationTypeId, "suburban">;
export const serviceKindOf = (mode: StationTypeId): ServiceKind =>
  mode === "suburban" ? "rail" : mode;

/** Degrees that a file covers. Those of buses are smaller, as there are so many stops. */
const SQUARES = { stations: 1, buses: 0.5 } as const;
export type DepartureGroup = keyof typeof SQUARES;

interface Region {
  id: string;
  bounds: Bounds;
  /** The squares there are files for, by their south-western corner. */
  stations: string[];
  buses: string[];
}

/** The next station by its place in `names`, then minutes, each from the one before, by set of days. */
type Direction = [to: number, ...groups: [days: number, ...steps: number[]][]];
export type Service = [kind: ServiceKind, operator: number, ...directions: Direction[]];

export interface DepartureFile {
  region: string;
  dates: string[];
  /** What is known of each of `dates`: "0" not out yet, "1" unlike others of its weekday, "2" ordinary. */
  operators: [name: string, days: string][];
  /** Sets of days, with a "1" for each of `dates` in it. */
  days: string[];
  names: string[];
  stops: [name: string, lng: number, lat: number, services: Service[]][];
}

const load = <T>(path: string, signal: AbortSignal): Promise<T> =>
  ask(`${DEPARTURES_URL}/v1/${path}.json`, {
    signal,
    timeoutMs: TIMEOUT_MS,
    read: (text) => JSON.parse(text) as T,
  });

const overlap = ([w, s, e, n]: Bounds, [west, south, east, north]: Bounds) =>
  w <= east && e >= west && s <= north && n >= south;

async function regionsIn(box: Bounds, signal: AbortSignal): Promise<Region[]> {
  const { regions } = await load<{ regions: Region[] }>("regions", signal);
  return regions.filter(({ bounds }) => overlap(bounds, box));
}

const squaresIn = (region: Region, group: DepartureGroup, box: Bounds): string[] =>
  region[group].filter((square) => {
    const [west, south] = square.split("_").map((n) => Number(n) * SQUARES[group]);
    return overlap([west, south, west + SQUARES[group], south + SQUARES[group]], box);
  });

/** Whether there are timetables for any part of the box. */
export async function hasDepartures(box: Bounds, signal: AbortSignal): Promise<boolean> {
  const regions = await regionsIn(box, signal);
  return regions.some((region) =>
    (["stations", "buses"] as const).some((group) => squaresIn(region, group, box).length > 0),
  );
}

/** Files of the last lookup, as other times of the same day need them again. */
let kept = new Map<string, Promise<DepartureFile>>();

/** Not stopped with who asked first, as others may wait for the same file. */
function loadFile(region: string, path: string): Promise<DepartureFile> {
  const file = load<DepartureFile>(path, new AbortController().signal).then((data) => ({
    ...data,
    region,
  }));
  // One that failed is asked for again the next time.
  file.catch(() => kept.get(path) === file && kept.delete(path));
  return file;
}

/** The files of a box for a day's weekday. */
export async function loadDepartures(
  box: Bounds,
  date: string,
  group: DepartureGroup,
  signal: AbortSignal,
): Promise<DepartureFile[]> {
  const weekday = weekdayOf(date);
  const part = weekday === 6 ? "sat" : weekday === 0 ? "sun" : "week";
  const regions = await regionsIn(box, signal);
  const files = regions.flatMap((region) =>
    squaresIn(region, group, box).map((square) => {
      const path = `${region.id}/${group}/${square}-${part}`;
      return [path, kept.get(path) ?? loadFile(region.id, path)] as const;
    }),
  );
  const others = [...kept].filter(([path]) => !path.includes(`/${group}/`) && path.endsWith(part));
  kept = new Map([...others, ...files]);
  const loaded = await Promise.all(files.map(([, file]) => file));
  signal.throwIfAborted();
  return loaded;
}

/** 0 is Sunday. */
export const weekdayOf = (date: string): number => new Date(date).getUTCDay();

/** Calls `found` with each minute of a day of the file that something leaves in a direction, out of order. */
function eachMinute(
  { days }: DepartureFile,
  [, ...groups]: Direction,
  day: number,
  found: (minute: number) => void,
): void {
  for (const [set, ...steps] of groups) {
    if (days[set][day] !== "1") continue;
    let minute = 0;
    for (const step of steps) found((minute += step));
  }
}

/** How often something leaves in a direction from and until a minute. */
export function countIn(
  file: DepartureFile,
  direction: Direction,
  day: number,
  { from, until }: { from: number; until: number },
): number {
  let count = 0;
  eachMinute(file, direction, day, (minute) => {
    if (minute >= from && minute < until) count++;
  });
  return count;
}

export function minutesIn(
  file: DepartureFile,
  direction: Direction,
  day: number,
  { from, until }: { from: number; until: number },
): number[] {
  const minutes: number[] = [];
  eachMinute(file, direction, day, (minute) => {
    if (minute >= from && minute < until) minutes.push(minute);
  });
  return minutes.sort((a, b) => a - b);
}

/** A stop as its file has it, with where it is. */
export const placeOf = ([, lng, lat]: DepartureFile["stops"][number]): LngLat => ({ lng, lat });
