import { normalizeMatchName } from "@/lib/creator/names";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

export interface StationNameMatches {
  uids: Set<string>;
  notFound: string[];
  /** Names that fit several stations, or one only partly, which the user has to decide on. */
  unsure: { name: string; options: string[] }[];
}

// "Hayes and Harlington" = "Hayes & Harlington", as normalizeMatchName drops the "&".
const normalize = (name: string) => normalizeMatchName(name.replace(/\band\b/gi, "&"));
const withoutStation = (normalized: string) =>
  normalized.replace(/( (underground|dlr|rail|railway))? station$/, "");
/** "Swinton (Manchester)" → "swinton", "Bank Underground Station" → "bank". */
const baseName = (name: string) => withoutStation(normalize(name.replace(/\(.*?\)/g, " ")));

/**
 * Finds pasted station names (one per line, or separated by commas) among the
 * loaded stations. "Swinton" finds "Swinton (Manchester)" and "Bank" finds "Bank
 * Underground Station", but "Bolton" only suggests "Bolton-upon-Dearne": lists
 * often name stations outside the play area, which aren't loaded.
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
  const suggest = (name: string) =>
    candidates.filter((c) => c.base === baseName(name) || c.full.startsWith(`${normalize(name)} `));

  // Some names contain a comma ("Dübendorf, Ringwiesen"), so try the whole line first.
  const names = text
    .split(/[\n;\t]/)
    .flatMap((line) => (find(line).length > 0 ? [line] : line.split(",")))
    .map((name) => name.trim())
    .filter((name) => normalize(name));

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
