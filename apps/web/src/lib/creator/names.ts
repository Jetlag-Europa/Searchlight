/**
 * Normalizes a place name for deduplication ("Gare du Nord" ≈ "gare du nord",
 * strips punctuation/accents/whitespace runs).
 */
export function normalizeMatchName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Whether a name starts in another script than English: "京都駅", also with "(Shimogyō)" behind it. */
export const isInOtherScript = (name: string): boolean =>
  /^\P{L}*(?!\p{Script=Latin})\p{L}/u.test(name);

/** Words for a station that some sources add to a name and others don't. */
const NOISE =
  /\b((underground|tube|dlr|mrt|lrt|subway|metro|railway|rail|train|tram)? ?(station|stop)|bahnhof|bhf|ferry terminal|pier|metroasema|rautatieasema|asema|stasjon|tunnelbanestation|istasyonu|stacja|dworzec|nadrazi|palyaudvar|vasutallomas|estacion|estacao|stazione)\b|\bgare( de| du| des| d)?( la| l)?\b/g;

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

/** "Stop 14: Burnley Station", as in Melbourne. */
export const STOP_NUMBER = /^Stop [A-Z]?\d+[A-Z]?: /;
const GENERIC = new Set(Object.values(SHORT_FORMS).filter(Boolean));

/** "porter sq" → "porter": some say more than the name they mean; null when there is nothing to drop. */
export function withoutGeneric(core: string): string | null {
  const words = core.split(" ");
  while (words.length > 1 && GENERIC.has(words.at(-1)!)) words.pop();
  const rest = words.join(" ");
  return rest === core ? null : rest;
}

/** "Duomo M1 M3", as in Milan. */
export const METRO_LINES = /(?<=.)( M\d+)+$/;
/** "S Ostkreuz", "U Alexanderplatz" */
export const LINE_TYPE = /^(S\+U|S|U)\s+(?=\p{Lu})/u;

/**
 * What a station's name comes down to, whoever wrote it: "S+U Zoologischer Garten Bhf (Berlin)"
 * and "Zoologischer Garten" are the same, and so are "23 St" and "23rd Street".
 */
export function coreName(name: string): string {
  const plain = name
    .normalize("NFKC")
    .replace(/\([^)]*\)/g, " ")
    .replace(STOP_NUMBER, "")
    .replace(LINE_TYPE, "")
    .replace(METRO_LINES, "")
    .trim();
  // "西11丁目" and "米歇尔-昂热-欧特伊站" go on behind the digits and hyphens.
  const japanese =
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々ヶケ・][\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー々ヶケ・·\p{Nd}\p{Pd}]*/u.exec(
      plain,
    );
  if (japanese) {
    return japanese[0]
      .replace(/[・·\p{Pd}]+$/u, "")
      .replace(/(?<=.)(駅|火?[車车]站|站)$/, "")
      .replace(/臺/g, "台")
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

export interface Named {
  name: string;
  /** What else it is called: by other sources, in other languages, with its town. */
  altNames?: readonly string[];
  /** The name before it was changed by hand. */
  originalName?: string;
}

/** The name a station goes by, then all others. */
export const allNamesOf = ({ name, originalName, altNames = [] }: Named): string[] => [
  name,
  ...(originalName ? [originalName] : []),
  ...altNames,
];

/** Everything a station's names come down to. */
export const coreNamesOf = (station: Named): Set<string> =>
  new Set(allNamesOf(station).map(coreName).filter(Boolean));

/** Whether two stations go by the same name, for finding out if they are the same one. */
export function shareName(a: Named, b: Named): boolean {
  const names = coreNamesOf(a);
  return [...coreNamesOf(b)].some((name) => names.has(name));
}

/** All names, for finding the same place written the same way. */
export const plainNamesOf = (place: Named): string[] => [
  ...new Set(allNamesOf(place).map(normalizeMatchName).filter(Boolean)),
];

/** Shorter names are in many others by chance. */
const SHORTEST_CONTAINED = 3;

/** Whether one has a name of the other with more around it: "総合病院京都南病院" and "京都南病院". */
export function containsName(a: readonly string[], b: readonly string[]): boolean {
  const isIn = (short: string, long: string) =>
    short.length >= SHORTEST_CONTAINED &&
    // Without spaces between words, any place in it will do.
    (isInOtherScript(short) ? long.includes(short) : ` ${long} `.includes(` ${short} `));
  return a.some((x) => b.some((y) => isIn(x, y) || isIn(y, x)));
}
