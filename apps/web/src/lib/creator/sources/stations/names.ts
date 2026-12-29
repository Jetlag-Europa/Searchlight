import { LINE_TYPE, METRO_LINES, normalizeMatchName, STOP_NUMBER } from "@/lib/creator/names";
import { mapInSlices } from "@/lib/creator/sources/slices";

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

/** "(Berlin)", "(Elizabeth line)" and "(京都府)", which tell apart stations of a whole country. */
const REMARK = /\s*\((Berlin|[^)]* line|\p{Script=Han}+[都道府県市営])\)$/u;
/** Always added to a name: nothing is called "Railway Station" itself. */
const KIND_OF_STATION =
  /( (underground|dlr|mrt|mtr|lrt|subway|metro|railway|train|tram) (station|stop)|(?<! (speed|central)) rail station| bhf\.?|(?<=.)駅)$/i;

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

/** Without what a source adds to all its names: "S Ostkreuz Bhf (Berlin)" is "Ostkreuz". */
export function tidyName(name: string): string {
  let tidy = withoutCapitals(name.trim());
  for (const addition of [STOP_NUMBER, LINE_TYPE, REMARK, METRO_LINES, KIND_OF_STATION]) {
    const rest = tidy.replace(addition, "").trim();
    if (!saysNothing(rest)) tidy = rest;
  }
  return tidy;
}

// ── Words that may belong to the name ──────────────────────────────────────

const STATION_BEFORE = /^(station|estación|estação|stazione|stacja|métro|metro)( de| di)? /i;
const STATION_AFTER = / (station|stop|metroasema|rautatieasema|stasjon|istasyonu)$/i;

type Shorten = (name: string) => string;

const isPlain = (rest: string) => /^[\p{L}\p{N}]/u.test(rest) && !saysNothing(rest);
const capitalized = (name: string) => name.replace(/^\p{Ll}/u, (letter) => letter.toUpperCase());

/** Drops one of these towns, with a space or a comma behind it. "Zurich" is "Zürich", too. */
export const withoutStart = (towns: readonly string[], separator: "," | " "): Shorten => {
  const plain = towns.map(normalizeMatchName);
  return (name) => {
    const end = towns.findIndex(
      ({ length }, i) =>
        name[length] === separator && normalizeMatchName(name.slice(0, length)) === plain[i],
    );
    return end < 0 ? name : name.slice(towns[end].length + 1).trim();
  };
};

export interface StopNames {
  name: string;
  /** What it is called elsewhere: by other sources, or officially. */
  others: readonly string[];
  /** Trains or metros stop there. */
  isHeavy: boolean;
}

/** This many names of a map's stations have to have the word before it is a habit. */
const HABIT = 4;

/**
 * Names as people on the map say them: "Zürich, Kreuzplatz" is "Kreuzplatz". A word is only
 * dropped when the station goes by the rest as well, or when most train and metro stations
 * have it, as with "Zürich Enge". So "Battersea Power Station" and "Boston Landing" stay.
 */
export async function namesOnMap(
  stops: readonly StopNames[],
  towns: readonly string[],
  signal: AbortSignal,
): Promise<string[]> {
  const withoutTown = withoutStart(towns, ",");
  const names = await mapInSlices(stops, signal, (s) => {
    const tidy = tidyName(s.name);
    const short = withoutTown(tidy);
    return isPlain(short) ? capitalized(short) : tidy;
  });
  const heavy = names.filter((_, i) => stops[i].isHeavy);
  const steps: Shorten[] = [
    (name) => name.replace(STATION_BEFORE, ""),
    (name) => name.replace(STATION_AFTER, ""),
    withoutStart(towns, " "),
  ];
  const habits = steps.map((shorten) => {
    const having = heavy.filter((name) => shorten(name) !== name).length;
    return having >= HABIT && having >= heavy.length / 2;
  });
  const plainNames = await mapInSlices(names, signal, normalizeMatchName);
  const shorter = await mapInSlices([...stops.entries()], signal, ([i, { others }]) => {
    const name = names[i];
    // Whatever it is called elsewhere, with none, one or all of the words.
    const known = new Set<string>();
    for (const other of others.map(tidyName)) {
      if (normalizeMatchName(other) === plainNames[i]) continue;
      for (const form of [other, withoutTown(other), ...steps.map((shorten) => shorten(other))]) {
        known.add(normalizeMatchName(form));
      }
    }
    let short = name;
    steps.forEach((shorten, step) => {
      const rest = shorten(short);
      const isKnown = habits[step] || known.has(normalizeMatchName(rest));
      if (rest !== short && isKnown && isPlain(rest)) short = rest;
    });
    return capitalized(short);
  });
  // Not when it is the name of another stop.
  const plainShorter = await mapInSlices(shorter, signal, normalizeMatchName);
  const uses = new Map<string, number>();
  plainShorter.forEach((short, i) => {
    for (const n of new Set([short, plainNames[i]])) uses.set(n, (uses.get(n) ?? 0) + 1);
  });
  return names.map((name, i) => (uses.get(plainShorter[i]) === 1 ? shorter[i] : name));
}
