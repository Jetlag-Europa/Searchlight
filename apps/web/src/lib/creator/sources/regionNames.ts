import { COUNTRIES } from "@/lib/creator/sources/countries";
import { groupedBy } from "@/lib/newerBrowsers";

const COMMON_WORDS: Record<string, string> = {
  3: "Region",
  4: "Province",
  5: "Region",
  6: "District",
  7: "Subdistrict",
  8: "Municipality",
  9: "Borough",
  10: "Neighborhood",
  11: "Quarter",
  ward: "Ward",
  suburb: "District",
  quarter: "Quarter",
  neighbourhood: "Neighborhood",
};

/** Words regions have in their names: "Fushimi Ward", "Comuna 3", "Bezirk Aarau". */
const IN_NAMES = new Set(
  [
    ...Object.values(COMMON_WORDS),
    ...Object.values(COUNTRIES).flatMap((rules) => Object.values(rules?.words ?? {})),
    ...["Constituency", "Prefecture", "Oblast", "Raion", "Stadtteil", "Freguesia", "Subcounty"],
  ].filter((word) => word !== "City"),
);

/** The most common one, if this share of all has it. */
function mostCommon(all: readonly string[], share: number): string | undefined {
  const [[value, same] = ["", []]] = [...groupedBy(all, (v) => v)].sort(
    (a, b) => b[1].length - a[1].length,
  );
  return same.length > all.length * share ? value : undefined;
}

const capitalized = (text: string) =>
  text.replace(/_/g, " ").replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());

interface Named {
  names?: readonly string[];
  /** What each calls itself in its tags: "metropolitan_district". */
  types?: readonly string[];
}

/**
 * The word for one region of a set, such as "Kreis": the one in their own names, else what
 * the country calls them, else what their tags say. `places` are its codes: "CA-QC", "CA".
 */
export function regionWord(
  id: string,
  places: readonly string[],
  { names = [], types = [] }: Named = {},
): string {
  const own = names.map((name) => {
    const words = name.split(" ").map(capitalized);
    return [words[0], words.at(-1)!].find((word) => IN_NAMES.has(word)) ?? "";
  });
  const local = places.flatMap((place) => COUNTRIES[place]?.words?.[id] ?? []);
  const tagged = mostCommon(types, 0.5);
  return (
    mostCommon(own, 0.6) ||
    local[0] ||
    (tagged && /^[a-z_ ]+$/i.test(tagged) && capitalized(tagged)) ||
    COMMON_WORDS[id] ||
    "Region"
  );
}

export const townLevel = (country = ""): number => COUNTRIES[country]?.towns ?? 8;
export const countyLevel = (country = ""): number => COUNTRIES[country]?.counties ?? 6;

/** "London Borough of Camden" becomes "Camden" when most of the others start the same. */
export function withoutSharedStart(names: readonly string[]): string[] {
  const starts = new Map<string, number>();
  for (const name of names) {
    const words = name.split(" ");
    for (let n = 1; n < words.length; n++) {
      const start = `${words.slice(0, n).join(" ")} `;
      starts.set(start, (starts.get(start) ?? 0) + 1);
    }
  }
  const most = names.length / 2;
  const [shared] = [...starts]
    .filter(([, count]) => names.length > 2 && count > most)
    .sort(([a], [b]) => b.length - a.length)[0] ?? [""];
  const shorter = names.map((name) =>
    shared && name.startsWith(shared) ? name.slice(shared.length) : name,
  );
  // "Kreis 2" says more than "2".
  const areNames = shorter.every((name) => /^(?=[\p{Lu}\p{N}]).*\p{L}{3}/u.test(name));
  return areNames && new Set(shorter).size === new Set(names).size ? shorter : [...names];
}
