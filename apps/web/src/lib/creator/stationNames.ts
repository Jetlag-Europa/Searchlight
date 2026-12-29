import {
  allNamesOf,
  coreName,
  coreNamesOf,
  type Named,
  normalizeMatchName,
  withoutGeneric,
} from "@/lib/creator/names";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

export interface StationNameMatches {
  uids: Set<string>;
  notFound: string[];
  /** Names that fit several stations, or one only nearly, which the user has to decide on. */
  unsure: { name: string; options: string[] }[];
}

/** "1. Peel", "• Peel" or "[x] Peel" → "Peel" */
export const withoutBullet = (line: string) =>
  line.replace(/^\s*(?:\d{1,3}[.)]\s+|[-–—*•·▪◦]\s*|\[.?\]\s*)/u, "").trim();

/** Letters to change, add, leave out or swap to get from one to the other; `most` + 1 when more. */
function typos(a: string, b: string, most: number): number {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const isSame = a[i - 1] === b[j - 1];
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (isSame ? 0 : 1));
      const isSwapped = i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1];
      if (isSwapped) row[j] = Math.min(row[j], beforeLast[j - 2] + 1);
    }
    if (Math.min(...row) > most) return most + 1;
    [beforeLast, last] = [last, row];
  }
  return last[b.length];
}

/** Short names differ by a letter without being the same ("Bern", "Berg"). */
function isTypo(typed: string, name: string): boolean {
  const most = typed.length < 5 ? 0 : typed.length < 9 ? 1 : 2;
  return most > 0 && typos(typed, name, most) <= most;
}

interface Candidate<S> {
  station: S;
  /** Its names as they are compared: the one shown, the others, and what they come down to. */
  name: string;
  others: Set<string>;
  cores: string[];
}

/**
 * Looks for stations by any of their names. `find` finds "Swinton (Manchester)" for "Swinton"
 * and "Zürich Hauptbahnhof" for "Zurich HB", but for "Bolton" only `suggest` has
 * "Bolton-upon-Dearne", and for "Oxford Road" "Manchester Oxford Road": lists often name
 * stations outside the play area, which aren't loaded. A likely typo is only suggested, too.
 */
export function stationFinder<S extends CreatorPointItem>(stations: readonly S[]) {
  const candidates = stations.map((station): Candidate<S> => {
    const [name, ...others] = allNamesOf(station).map(normalizeMatchName);
    return { station, name, others: new Set(others), cores: [...coreNamesOf(station)] };
  });
  const findAll = (name: string): Candidate<S>[] => {
    const wanted = normalizeMatchName(name);
    const same = candidates.filter((c) => c.name === wanted);
    if (same.length > 0) return same;
    const called = candidates.filter((c) => c.others.has(wanted));
    // What is left out of a short form may be what tells it apart: "Bury (Suffolk)".
    if (called.length > 0 || /[,(]/.test(name)) return called;
    const core = coreName(name);
    return core ? candidates.filter((c) => c.cores.includes(core)) : [];
  };
  /** Nobody means the closed station of a museum railway when there is one with trains. */
  const find = (name: string): Candidate<S>[] => {
    const found = findAll(name);
    const served = found.filter((c) => !c.station.unserved);
    return served.length > 0 ? served : found;
  };
  const suggest = (name: string): Candidate<S>[] => {
    const wanted = coreName(name);
    if (!wanted) return [];
    const partly = candidates.filter((c) =>
      c.cores.some(
        (core) => core === wanted || core.startsWith(`${wanted} `) || core.endsWith(` ${wanted}`),
      ),
    );
    if (partly.length > 0) return partly;
    // "Porter Sq" is the station "Porter".
    const base = withoutGeneric(wanted);
    const called = base ? candidates.filter((c) => c.cores.includes(base)) : [];
    if (called.length > 0) return called;
    const plain = normalizeMatchName(name);
    return candidates.filter(
      (c) =>
        isTypo(plain, c.name) ||
        [...c.others].some((other) => isTypo(plain, other)) ||
        c.cores.some((core) => isTypo(wanted, core)),
    );
  };

  return { find, suggest };
}

const knownCores = new WeakMap<Named, string[]>();
function coresOf(item: Named): string[] {
  let cores = knownCores.get(item);
  if (!cores) knownCores.set(item, (cores = [...coreNamesOf(item)]));
  return cores;
}

/** Shorter, it would be in most names. */
const SHORTEST_CORE = 3;

/** The items with this in one of their names, however it is written: "porter sq" is in "Porter Square". */
export function searchNames<T extends Named>(items: readonly T[], query: string): readonly T[] {
  const typed = normalizeMatchName(query);
  if (!typed) return items;
  const core = coreName(query);
  const found = items.filter(
    (item) =>
      allNamesOf(item).some((name) => normalizeMatchName(name).includes(typed)) ||
      (core.length >= SHORTEST_CORE && coresOf(item).some((c) => c.includes(core))),
  );
  const base = found.length === 0 && withoutGeneric(core);
  return base ? items.filter((item) => coresOf(item).includes(base)) : found;
}

/** Finds pasted station names, one per line or separated by commas, among the loaded stations. */
export function matchStationNames(
  text: string,
  stations: readonly CreatorPointItem[],
): StationNameMatches {
  const { find, suggest } = stationFinder(stations);
  // Some names contain a comma ("Dübendorf, Ringwiesen"), so try the whole line first.
  const names = text
    .split(/[\n;\t]/)
    .flatMap((line) => (find(withoutBullet(line)).length > 0 ? [line] : line.split(",")))
    .map((name) => (find(name).length > 0 ? name.trim() : withoutBullet(name)))
    // Numbers on their own are from the first column of a table.
    .filter((name) => /\p{L}/u.test(name) || find(name).length > 0);

  const result: StationNameMatches = { uids: new Set(), notFound: [], unsure: [] };
  for (const name of new Set(names)) {
    const found = find(name);
    const options = new Map(
      (found.length > 0 ? found : suggest(name)).map((c) => [c.name, c.station.name]),
    );
    if (options.size === 0) result.notFound.push(name);
    else if (found.length > 0 && options.size === 1) {
      for (const c of found) result.uids.add(c.station.uid);
    } else result.unsure.push({ name, options: [...options.values()] });
  }
  return result;
}
