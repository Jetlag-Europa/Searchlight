/**
 * What a country calls its regions, by OpenStreetMap's admin level or kind of place.
 * From the OpenStreetMap wiki. Other countries go by the tags of their regions.
 */
const LOCAL_WORDS: Record<string, Record<string, string>> = {
  AT: { 4: "State", 6: "Bezirk", 8: "Municipality", 9: "Bezirk", 10: "Cadastral Area" },
  AU: { 4: "State", 6: "Council", 9: "Suburb", 10: "Suburb" },
  BE: { 4: "Region", 6: "Province", 7: "Arrondissement", 8: "Municipality", 9: "Deelgemeente" },
  CA: { 4: "Province", 6: "Region", 8: "Municipality", 9: "Borough", 10: "Neighborhood" },
  CH: { 4: "Canton", 6: "Bezirk", 8: "Municipality", 9: "Kreis", 10: "Quartier" },
  CZ: {
    4: "Region",
    6: "Kraj",
    7: "Okres",
    8: "Municipality",
    9: "District",
    10: "Cadastral Area",
  },
  DE: {
    4: "State",
    5: "Region",
    6: "Landkreis",
    7: "Amt",
    8: "Municipality",
    9: "Bezirk",
    10: "Ortsteil",
  },
  DK: { 4: "Region", 7: "Municipality" },
  ES: { 4: "Region", 6: "Province", 7: "Comarca", 8: "Municipality", 9: "District", 10: "Barrio" },
  FR: {
    4: "Region",
    6: "Department",
    7: "Arrondissement",
    8: "Commune",
    9: "Arrondissement",
    10: "Quartier",
  },
  GB: { 4: "Nation", 5: "Region", 6: "County", 8: "Borough", 10: "Parish" },
  HU: {
    4: "Region",
    6: "County",
    7: "District",
    8: "Municipality",
    9: "Kerület",
    10: "Neighborhood",
  },
  IT: { 4: "Region", 6: "Province", 8: "Comune", 9: "Municipio", 10: "Municipio" },
  JP: { 4: "Prefecture", 7: "Ward", 8: "Ward", 9: "Neighborhood", 10: "Block" },
  LU: { 6: "Canton", 8: "Commune", 9: "Section", 10: "Quartier" },
  NL: {
    4: "Province",
    8: "Municipality",
    9: "Stadsdeel",
    10: "Town",
    suburb: "Stadsdeel",
    quarter: "Wijk",
  },
  NO: { 4: "County", 7: "Municipality", 9: "Bydel" },
  PL: {
    4: "Voivodeship",
    6: "Powiat",
    7: "Gmina",
    8: "Municipality",
    9: "Dzielnica",
    10: "Neighborhood",
  },
  PT: { 6: "District", 7: "Municipality", 8: "Parish" },
  SE: { 4: "County", 7: "Municipality", 9: "Stadsdel", 10: "Stadsdel" },
  TR: { 4: "Province", 6: "District", 8: "Neighborhood" },
  TW: { 4: "County", 7: "District", 8: "Township", 9: "Village" },
  US: { 4: "State", 6: "County", 7: "Borough", 8: "City", 9: "Ward", 10: "Neighborhood" },
};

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
  const local = country && LOCAL_WORDS[country]?.[id];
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

/** Towns are level 8 nearly everywhere. */
const TOWN_LEVELS: Record<string, number> = {
  AU: 6,
  DK: 7,
  JP: 7,
  MX: 6,
  NO: 7,
  NZ: 6,
  PL: 7,
  PT: 7,
  SE: 7,
};
export const townLevel = (country: string | undefined): number => TOWN_LEVELS[country ?? ""] ?? 8;

/** Countries whose next level above towns has no counties worth picking: their provinces are used. */
const PROVINCE_COUNTRIES = new Set(["AT", "AU", "CH", "DK", "JP", "NL", "NO", "SE"]);
export const countyLevel = (country: string | undefined): number =>
  PROVINCE_COUNTRIES.has(country ?? "") ? 4 : 6;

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
