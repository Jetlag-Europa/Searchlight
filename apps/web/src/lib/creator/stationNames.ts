import { normalizeMatchName } from "@/lib/creator/names";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

export interface StationNameMatches {
  uids: Set<string>;
  notFound: string[];
  /** Names that fit several stations, or one only nearly, which the user has to decide on. */
  unsure: { name: string; options: string[] }[];
}

// "Hayes and Harlington" = "Hayes & Harlington", as normalizeMatchName drops the "&".
const normalize = (name: string) => normalizeMatchName(name.replace(/\band\b/gi, "&"));
const withoutStation = (normalized: string) =>
  normalized.replace(/( (underground|dlr|rail|railway))? station$/, "");
/** "Swinton (Manchester)" → "swinton", "Bank Underground Station" → "bank". */
const baseName = (name: string) => withoutStation(normalize(name.replace(/\(.*?\)/g, " ")));

/** "1. Peel", "• Peel" or "[x] Peel" → "Peel" */
const withoutBullet = (line: string) =>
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
const mostTypos = (name: string) => (name.length < 5 ? 0 : name.length < 9 ? 1 : 2);

/**
 * Finds pasted station names (one per line, or separated by commas) among the
 * loaded stations. "Swinton" finds "Swinton (Manchester)" and "Bank" finds "Bank
 * Underground Station", but "Bolton" only suggests "Bolton-upon-Dearne": lists
 * often name stations outside the play area, which aren't loaded. A likely typo
 * is only suggested, too.
 */
export function matchStationNames(
  text: string,
  stations: readonly CreatorPointItem[],
): StationNameMatches {
  const candidates = stations.map((station) => ({
    station,
    full: normalize(station.name),
    base: baseName(station.name),
  }));
  const find = (name: string) => {
    const wanted = normalize(name);
    const same = candidates.filter((c) => c.full === wanted);
    return same.length > 0 ? same : candidates.filter((c) => c.base === withoutStation(wanted));
  };
  const suggest = (name: string) => {
    const partly = candidates.filter(
      (c) => c.base === baseName(name) || c.full.startsWith(`${normalize(name)} `),
    );
    if (partly.length > 0) return partly;
    const wanted = baseName(name);
    const most = mostTypos(wanted);
    return most ? candidates.filter((c) => typos(wanted, c.base, most) <= most) : [];
  };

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
      (found.length > 0 ? found : suggest(name)).map((c) => [c.full, c.station.name]),
    );
    if (options.size === 0) result.notFound.push(name);
    else if (found.length > 0 && options.size === 1) {
      for (const c of found) result.uids.add(c.station.uid);
    } else result.unsure.push({ name, options: [...options.values()] });
  }
  return result;
}
