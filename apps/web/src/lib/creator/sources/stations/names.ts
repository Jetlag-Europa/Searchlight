import { LINE_TYPE, normalizeMatchName } from "@/lib/creator/names";

/** Words that name no place by themselves: "Zürich HB" must not become "HB". */
const GENERIC = new Set(
  `airport allee bahnhof bf bhf bridge business campus central centraal centrale centre centro center
  city common cross docks dorf east eastern est exhibition fields flughafen gare gate green grand hauptbahnhof
  hb hbf hill hoofdstation junction lane main messe mitte nord north northern oost ost ouest park penn place
  port post road rathaus sentrum sentral south southern square stadium stadion stadt station street sud
  sued süd sur terminal tor tower town union university universität ville wall west western zentrum zoo zuid`
    .split(/\s+/)
    .map(normalizeMatchName),
);

const saysNothing = (name: string) =>
  (/^[\P{L}\p{Script=Latin}]*$/u.test(name) && name.replace(/[^\p{L}]/gu, "").length < 3) ||
  normalizeMatchName(name)
    .split(" ")
    .every((word) => GENERIC.has(word) || /^\d+$/.test(word));

const STATION_BEFORE = /^(station|estación|estação|stazione|stacja|métro|metro)( de| di)? /i;
const STATION_AFTER =
  /( (underground|dlr|mrt|lrt|subway|metro|railway|rail|train|tram))?( (station|stop|bhf\.?|metroasema|rautatieasema|stasjon|istasyonu)|駅)$/i;
/** "(Berlin)", "(Elizabeth line)" and "(京都府)", which tell apart stations of a whole country. */
const REMARK = /\s*\((Berlin|[^)]* line|\p{Script=Han}+[都道府県市営])\)$/u;

function withoutCapitals(name: string): string {
  const letters = name.replace(/[^\p{L}]/gu, "");
  if (
    letters.length < 5 ||
    letters !== letters.toUpperCase() ||
    letters === letters.toLowerCase()
  ) {
    return name;
  }
  const language = /[İŞĞ]/.test(name) ? "tr" : "en";
  return name
    .toLocaleLowerCase(language)
    .replace(/(?<!\p{L})\p{L}/gu, (letter) => letter.toLocaleUpperCase(language));
}

/** A name as on a map: "S Ostkreuz Bhf (Berlin)" is "Ostkreuz", but "Union Station" stays. */
export function cleanStopName(name: string): string {
  let clean = withoutCapitals(name);
  for (const addition of [LINE_TYPE, REMARK, STATION_BEFORE, STATION_AFTER]) {
    const rest = clean.replace(addition, "").trim();
    const last = normalizeMatchName(rest).split(" ").at(-1) ?? "";
    const isNeeded = saysNothing(rest) || (addition === STATION_AFTER && GENERIC.has(last));
    if (!isNeeded) clean = rest;
  }
  return clean;
}

/**
 * Drops the town in front of stop names, as everything on the map is there:
 * "Zürich, Kreuzplatz" and "Zürich Binz" become "Kreuzplatz" and "Binz".
 * Not when what is left says nothing, or is the name of another stop.
 */
export function withoutTown(names: readonly string[], towns: readonly string[]): string[] {
  const starts = towns.map((town) => town.toLowerCase());
  const shorter = names.map((name) => {
    const comma = /^[^,(]+,\s+(.+)$/.exec(name)?.[1];
    const lower = name.toLowerCase();
    const town = starts.find((start) => lower.startsWith(`${start} `));
    const rest = comma ?? (town && name.slice(town.length).trim());
    if (!rest || saysNothing(rest)) return name;
    return rest.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());
  });
  const uses = new Map<string, number>();
  shorter.forEach((name, i) => {
    for (const n of new Set([name, names[i]].map(normalizeMatchName))) {
      uses.set(n, (uses.get(n) ?? 0) + 1);
    }
  });
  return names.map((name, i) =>
    uses.get(normalizeMatchName(shorter[i])) === 1 ? shorter[i] : name,
  );
}
