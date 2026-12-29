import { COUNTRIES } from "@/lib/creator/sources/countries";

const COMMON_WORDS: Record<string, string> = {
  3: "Region",
  4: "Province",
  5: "Region",
  6: "County",
  7: "District",
  8: "Municipality",
  9: "Borough",
  10: "Neighborhood",
  11: "Quarter",
  ward: "Ward",
  suburb: "District",
  quarter: "Quarter",
  neighbourhood: "Neighborhood",
};

/** The word for one region of a set, such as "Kreis". */
export function regionWord(id: string, country: string | undefined, types: string[]): string {
  const local = country && COUNTRIES[country]?.words?.[id];
  if (local) return local;
  // "metropolitan_district", when most regions say so themselves.
  const counts = new Map<string, number>();
  for (const type of types) counts.set(type, (counts.get(type) ?? 0) + 1);
  const [type, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ["", 0];
  if (count * 2 > types.length && /^[a-z_ ]+$/i.test(type)) {
    return type.replace(/_/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  }
  return COMMON_WORDS[id] ?? "Region";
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
