import { coreName, coreNamesOf } from "@/lib/creator/names";
import { metersBetween } from "@/lib/creator/sources/grid";
import type { Station } from "@/lib/creator/state/doc";
import { stationFinder, withoutBullet } from "@/lib/creator/stationNames";

/** A line of a list without coordinates. */
export interface ListEntry {
  name: string;
  /** Its street and town, when they have columns of their own. */
  address?: string;
}

/** Somewhere an entry may be. */
export interface Candidate {
  name: string;
  /** Tells it from others of its name. */
  where: string;
  lng: number;
  lat: number;
  /** One of those the map knows, with its kinds of transport. */
  station?: Station;
}

export type Finding =
  /** To be looked up, though some have a similar name. */
  | { state: "waiting"; options: Candidate[] }
  | { state: "found"; at: Candidate }
  /** For the user to choose from; none when nothing was found. */
  | { state: "unsure"; options: Candidate[] };

const NAME_HEADER =
  /^(names?|title|label|station(s|sname)?|stops?|address(es)?|places?|haltestelle|ort|nom|nombre|nome|naam)$/i;

/** The lines of a pasted text, or the names in its only one. */
export function readLines(text: string): ListEntry[] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const [only] = lines;
  const isInOneLine = lines.length === 1 && !/\d/.test(only) && only.split(/[,;]/).length > 2;
  return (isInOneLine ? only.split(/[,;]/) : lines)
    .map((line) => withoutBullet(line).replace(/\s*[\t;]\s*/g, ", "))
    .filter((name, i) => /\p{L}/u.test(name) && !(i === 0 && NAME_HEADER.test(name)))
    .map((name) => ({ name }));
}

const cores = (text: string) => text.split(/[,()]/).map(coreName).filter(Boolean);

/** Whether a place found for an entry is it, rather than one with a similar name. */
function isSame({ name, address = "" }: ListEntry, found: Candidate): boolean {
  const [own, ...rest] = cores(name);
  if (own && own === coreName(found.name)) return true;
  // An address is found when its street and number are.
  const known = new Set(cores(`${found.name}, ${found.where}`).flatMap((c) => c.split(" ")));
  const wanted = [own, ...rest, ...cores(address)].flatMap((c) => c?.split(" ") ?? []);
  return wanted.some((w) => /\d/.test(w)) && wanted.every((w) => known.has(w));
}

/** Nearer than this, two of the same name are parts of one. */
const SAME_METERS = 500;

const areOne = ([first, ...others]: readonly Candidate[]) =>
  first !== undefined && others.every((o) => metersBetween(first, o) < SAME_METERS);

/** What a search found for an entry: it, or what it may be. */
export function judge(entry: ListEntry, similar: Candidate[], found: Candidate[]): Finding {
  const same = found.filter((o) => isSame(entry, o));
  return areOne(same)
    ? { state: "found", at: same[0] }
    : { state: "unsure", options: [...similar, ...found] };
}

const asCandidate = (station: Station): Candidate => ({
  name: station.name,
  where: (station.lines ?? []).slice(0, 4).join(", "),
  lng: station.lng,
  lat: station.lat,
  station,
});

/** Finds the entries that are stations of the map; the others are still to be looked up. */
export function findAmongStations(
  entries: readonly ListEntry[],
  stations: readonly Station[],
): Finding[] {
  const { find, suggest } = stationFinder(stations);
  return entries.map(({ name }) => {
    const found = find(name).map((c) => asCandidate(c.station));
    if (areOne(found)) return { state: "found", at: found[0] };
    return found.length
      ? { state: "unsure", options: found }
      : { state: "waiting", options: suggest(name).map((c) => asCandidate(c.station)) };
  });
}

/** "Café X" of "Café X, Bahnhofstrasse 1" */
const nameOf = (line: string): string => line.split(/,\s/, 1)[0].trim();

/** What a place is called on the map: as on the list, unless that only spells it differently. */
export function nameFor({ name }: ListEntry, { name: known, station }: Candidate): string {
  const listed = station ? name : nameOf(name);
  const isSpelling = coreName(known) === coreName(listed);
  const isOther = station && !coreNamesOf(station).has(coreName(listed));
  return isSpelling || isOther ? known : listed;
}

export function stationFor(entry: ListEntry, at: Candidate): Station {
  const { station, lng, lat } = at;
  const name = nameFor(entry, at);
  return {
    ...(station ?? { uid: crypto.randomUUID(), lng, lat }),
    name,
    ...(station &&
      name !== station.name && {
        altNames: [station.name, ...(station.altNames ?? [])],
      }),
    enabled: true,
    off: undefined,
    custom: true,
  };
}
