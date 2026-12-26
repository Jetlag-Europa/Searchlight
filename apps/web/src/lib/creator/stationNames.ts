import { type CreatorPointItem, normalizeMatchName } from "@/lib/creator/overpass";

export interface StationNameMatches {
  uids: Set<string>;
  notFound: string[];
  /** Names that fit several stations, which the user has to pick from. */
  ambiguous: { name: string; options: string[] }[];
}

// "Hayes and Harlington" = "Hayes & Harlington", as normalizeMatchName drops the "&".
const normalize = (name: string) => normalizeMatchName(name.replace(/\band\b/gi, "&"));

/** "Swinton (Manchester)" → "swinton", "Bank Underground Station" → "bank". */
const baseName = (name: string) =>
  normalize(name.replace(/\(.*?\)/g, " ")).replace(
    /( (underground|dlr|rail|railway))? station$/,
    "",
  );

/**
 * Finds pasted station names (one per line, or separated by commas) among the
 * loaded stations: the same name, else the same name without a "(Manchester)" or
 * "Underground Station" ending, else a station that starts with it.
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
    if (!wanted) return [];
    const same = candidates.filter((c) => c.full === wanted);
    if (same.length > 0) return same;
    const sameBase = candidates.filter((c) => c.base === wanted);
    if (sameBase.length > 0) return sameBase;
    return candidates.filter((c) => c.full.startsWith(`${wanted} `));
  };

  // Some names contain a comma ("Dübendorf, Ringwiesen"), so try the whole line first.
  const names = text
    .split(/[\n;\t]/)
    .flatMap((line) => (find(line).length > 0 ? [line] : line.split(",")))
    .map((name) => name.trim())
    .filter((name) => normalize(name));

  const result: StationNameMatches = { uids: new Set(), notFound: [], ambiguous: [] };
  for (const name of new Set(names)) {
    const found = find(name);
    const options = [...new Map(found.map((c) => [c.full, c.station.name])).values()];
    if (options.length === 0) result.notFound.push(name);
    else if (options.length > 1) result.ambiguous.push({ name, options });
    else for (const c of found) result.uids.add(c.station.uid);
  }
  return result;
}
