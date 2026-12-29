import {
  coreName,
  LINE_TYPE,
  METRO_LINES,
  normalizeMatchName,
  STOP_NUMBER,
} from "@/lib/creator/names";
import { mapInSlices } from "@/lib/creator/sources/slices";

/** Words for the main station of a town, in the languages of the railways. */
const MAIN_STATION = `central centraal centrale centrala centralny centralna centrálna hauptbahnhof hbf hb
  główny główna hlavní hlavná glavni glavna glavno főpályaudvar principal päärautatieasema sentral
  sentralstasjon c главный центральный`;

/** Words that name no place by themselves: "Zürich HB" must not become "HB". */
const GENERIC = new Set(
  `${MAIN_STATION}
  airport flughafen lotnisko letiště aeropuerto aeroporto aéroport havalimanı lufthavn аэропорт
  station stop gare gara bahnhof bf bhf stadt stazione estación estação dworzec nádraží stanica kolodvor
  postaja pályaudvar asema stasjon istasyonu gar otogar terminal terminali terminus junction вокзал станция
  centre centro center centrum centru keskus merkez zentrum sentrum mitte rynek náměstí plac trg tér
  north south east west northern southern eastern western nord sud süd sued est ouest oost zuid noord
  norte sul sur este oeste leste ovest północny południowy wschodni zachodni sever jih východ západ
  allee bridge business campus city common cross docks dorf exhibition fields gate green grand hill
  hoofdstation lane main messe park penn place port post road rathaus square stadium stadion street tor
  tower town union university universität ville wall zoo de do da di du of the`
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

/** "KFS/CID" are two, "COCA COLA" are none. */
const LONGEST_ACRONYMS = 7;

/** "GLOVER at HIGHWAY 8" as "Glover at Highway 8", but "ETH" and "TAURON Arena" as they are. */
function withoutCapitals(name: string): string {
  const words = name.match(/\p{L}{3,}/gu) ?? [];
  const letters = name.replace(/[^\p{L}]/gu, "").length;
  const isShouted =
    (letters >= LONGEST_ACRONYMS || words.some((word) => word.length > 4)) &&
    words.length > 0 &&
    words.every((word) => word === word.toUpperCase() && word !== word.toLowerCase());
  if (!isShouted) return name;
  const language = /[İŞĞ]/.test(name) ? "tr" : "en";
  return name.replace(
    /\p{Lu}{2,}/gu,
    (word) => word[0] + word.slice(1).toLocaleLowerCase(language),
  );
}

/** What tells apart the platforms and poles of one stop. Players see one stop. */
const PLATFORM = [
  /\s+(-\s+)?Stop [A-Z]\d?(?=$|\s+-)/,
  /\s+(@\s+)?(platform|pltfrm|stand|bay|gleise?|(bus)?steig|spoor|perron|peron|binario|stanowisko)\s+[a-z]?\d{1,2}[a-z]?(\s*[-–]\s*\d+)?(?=$|[\s,)])/i,
  // Perth's numbers for the timetable by phone, and the house a stop is at in Wellington.
  /\s+cat id \d+$/i,
  /\s*\((near \d+|stopping area)[^)]*\)/i,
  /^(north|south|east|west)bound\s+|\s+\(?(north|south|east|west)bound\)?$/i,
  // "Quirinas 4398_Espelhada" is across the road from "Quirinas 4398".
  /_\p{L}+$/u,
];
/** "Białucha 01", the number of a pole. */
const POLE_NUMBER = /\s0\d(-\d+)?$/;
/** So many names, and this share of all, have one before it isn't a name like "Brama 01". */
const FEWEST_NUMBERED = 10;
const NUMBERED_SHARE = 0.05;

interface Called {
  name: string;
  altNames?: string[];
}

/** The stops of one source under the name of the whole stop: "Białucha 01" and "02" are one. */
export function withoutPlatforms<T extends Called>(stops: readonly T[]): T[] {
  const numbered = stops.filter((s) => POLE_NUMBER.test(s.name)).length;
  const areNumbered = numbered >= FEWEST_NUMBERED && numbered >= stops.length * NUMBERED_SHARE;
  const clean = (name: string): string => {
    const whole = [...PLATFORM, ...(areNumbered ? [POLE_NUMBER] : [])]
      .reduce((rest, addition) => rest.replace(addition, ""), name)
      .replace(/\s+/g, " ")
      .replace(/[\s,–-]+$/, "");
    return saysNothing(whole) ? name : whole;
  };
  return stops.map((stop) => {
    // "BTS เซนต์หลุยส์;BTS Saint Louis" is one name in two languages.
    const [name, ...others] = stop.name.split(";").map((part) => clean(part.trim()));
    const altNames = [...others, ...(stop.altNames ?? []).map(clean)];
    return { ...stop, name, ...(altNames.length > 0 && { altNames }) };
  });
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

const MAIN_STATIONS = new Set(MAIN_STATION.split(/\s+/).map(coreName).filter(Boolean));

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
  const withoutTownBefore = withoutStart(towns, " ");
  /** "Centraal Station" as "Amsterdam Centraal", if it is called that. */
  const mainStation = (name: string, others: readonly string[]): string => {
    const core = coreName(name);
    if (!MAIN_STATIONS.has(core)) return name;
    const isWithTown = (other: string) => {
      const rest = withoutTownBefore(other);
      return rest !== other && coreName(rest) === core;
    };
    return others.map(tidyName).find(isWithTown) ?? name;
  };
  const plainNames = await mapInSlices(names, signal, normalizeMatchName);
  const shorter = await mapInSlices([...stops.entries()], signal, ([i, { others, isHeavy }]) => {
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
    return capitalized(isHeavy ? mainStation(short, others) : short);
  });
  // Not when it is the name of another stop.
  const plainShorter = await mapInSlices(shorter, signal, normalizeMatchName);
  const uses = new Map<string, number>();
  plainShorter.forEach((short, i) => {
    for (const n of new Set([short, plainNames[i]])) uses.set(n, (uses.get(n) ?? 0) + 1);
  });
  return names.map((name, i) => (uses.get(plainShorter[i]) === 1 ? shorter[i] : name));
}
