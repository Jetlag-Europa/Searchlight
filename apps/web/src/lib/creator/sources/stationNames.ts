import { normalizeMatchName } from "@/lib/creator/names";

/** "Station" and the like, which some sources add to a name and others don't. */
const NOISE =
  /\b(underground|tube|dlr|metro|railway|rail|train|tram)? ?(station|stop)\b|\b(bahnhof|bhf|ferry terminal|pier)\b|\bgare( de| du| des| d)?( la| l)?\b/g;

const SHORT_FORMS: Record<string, string> = {
  avenue: "av",
  ave: "av",
  avenues: "av",
  avs: "av",
  street: "st",
  streets: "st",
  sts: "st",
  saint: "st",
  str: "strasse",
  square: "sq",
  boulevard: "blvd",
  heights: "hts",
  center: "ctr",
  centre: "ctr",
  parkway: "pkwy",
  road: "rd",
  highway: "hwy",
  junction: "jct",
  hauptbahnhof: "hbf",
  hb: "hbf",
  place: "pl",
  park: "pk",
  east: "e",
  west: "w",
  north: "n",
  south: "s",
  turnpike: "tpke",
  mount: "mt",
  drive: "dr",
  lane: "ln",
  and: "",
  at: "",
  of: "",
};

const LINE_TYPE = /^(S\+U|S|U)\s+(?=\p{Lu})/u;

/**
 * What a name comes down to, whoever wrote it: "S+U Zoologischer Garten Bhf (Berlin)"
 * and "Zoologischer Garten" are the same, and so are "23 St" and "23rd Street".
 */
export function coreName(name: string): string {
  const plain = name
    .normalize("NFKC")
    .replace(/\([^)]*\)/g, " ")
    .replace(LINE_TYPE, "")
    .trim();
  const japanese = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々ヶケ・]+/u.exec(
    plain,
  );
  if (japanese) {
    return japanese[0]
      .replace(/(?<=.)駅$/, "")
      .replace(/ヶ/g, "ケ")
      .replace(/麴/g, "麹");
  }
  const [town, stop] = plain.split(/,\s+(.*)/);
  // "Adliswil, Bahnhof" is the station of Adliswil.
  return (stop && withoutNoise(stop)) || withoutNoise(town) || shorten(wordsOf(plain));
}

const wordsOf = (name: string) =>
  normalizeMatchName(
    name
      .replace(/\b([dl])['’]/gi, "$1 ")
      .replace(/['’`]/g, "")
      .replace(/ß/g, "ss")
      .replace(/str\./gi, "strasse"),
  ).replace(/(\d)(st|nd|rd|th)\b/g, "$1");

const shorten = (words: string) =>
  words
    .split(" ")
    // "Zuerich" is "Zürich", whose dots are gone by now.
    .map((w) => SHORT_FORMS[w] ?? w.replace(/([aou])e/g, "$1"))
    .filter(Boolean)
    .join(" ");

const withoutNoise = (name: string) => shorten(wordsOf(name).replace(NOISE, " ").trim());

/** Words that name no place by themselves: "Zürich HB" must not become "HB". */
const GENERIC = new Set(
  `airport allee bahnhof bf bhf bridge business campus central centraal centrale centre centro center
  city common cross docks dorf east eastern est exhibition fields flughafen gare gate green grand hauptbahnhof
  hb hbf hill hoofdstation junction lane main messe mitte nord north northern oost ost ouest park place
  port post road rathaus sentrum sentral south southern square stadium stadion stadt station street sud
  sued süd sur terminal tor tower town university universität ville wall west western zentrum zoo zuid`
    .split(/\s+/)
    .map(normalizeMatchName),
);

const saysNothing = (name: string) =>
  name.replace(/[^\p{L}]/gu, "").length < 3 ||
  normalizeMatchName(name)
    .split(" ")
    .every((word) => GENERIC.has(word) || /^\d+$/.test(word));

/** "S Friedrichstraße" without the "S", but not "U Street". */
export function withoutLineType(name: string): string {
  const rest = name.replace(LINE_TYPE, "");
  return saysNothing(rest) ? name : rest;
}

/** A timetable's name for a station without what it adds to it. */
export const withoutDecoration = (name: string): string =>
  withoutLineType(name)
    .replace(/\s+(Underground|DLR|Tram|Rail|Railway|Metro) (Station|Stop)$/i, "")
    .replace(/\s+(Bhf|Station)\b\.?/, "")
    .replace(/\s*\((Berlin|[^)]* line|東京都)\)/g, "")
    .trim() || name;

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
