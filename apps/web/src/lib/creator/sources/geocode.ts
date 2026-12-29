import type { Bounds } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { normalizeMatchName } from "@/lib/creator/names";
import { askQlever, osmRef } from "@/lib/creator/qlever";
import { askPhoton, type NominatimPlace, searchNominatim } from "@/lib/creator/sources/geocoders";
import { metersBetween } from "@/lib/creator/sources/grid";
import { askWikipedias } from "@/lib/creator/sources/wikipedias";
import { anySignal } from "@/lib/newerBrowsers";

/** A place chosen in the search. */
export interface PlaceSuggestion {
  id: string;
  name: string;
  /** Where it is, such as "Switzerland". */
  where: string;
  /** "City", "Region", "Country"… */
  kind: string;
  bounds?: Bounds;
  /** Its middle, as mapped. */
  at: [lng: number, lat: number];
  /** Its two letters, such as "CH". */
  country?: string;
  /** On the first one: it is clearly the place meant, rather than one of several of that name. */
  isClear?: boolean;
}

const MOST_SUGGESTIONS = 6;

// ── Asking while typing ────────────────────────────────────────────────────

export interface PhotonPlace {
  osm_type: string;
  osm_id: number;
  osm_key: string;
  osm_value: string;
  /** "city", "district", "county", "state", "country"… */
  type: string;
  name: string;
  state?: string;
  countrycode?: string;
  /** West, north, east, south. */
  extent?: [number, number, number, number];
}

/** Also with its name in the local language, and where it is. */
export interface FoundPlace extends PhotonPlace {
  localName?: string;
  at: [lng: number, lat: number];
}

async function findNamed(
  query: string,
  lang: "default" | "en",
  signal: AbortSignal,
): Promise<FoundPlace[]> {
  const params = new URLSearchParams({ q: query, limit: "20", lang });
  for (const layer of ["city", "district", "county", "state", "country"]) {
    params.append("layer", layer);
  }
  const found = await askPhoton<PhotonPlace>("api/", params, signal);
  const places = found.map((f) => ({ ...f.properties, at: f.geometry.coordinates }));
  // Relations have an outline; of points, only cities are worth looking for one.
  return places.filter(
    (p) =>
      p.name &&
      ((p.osm_type === "R" && p.extent) || (p.osm_type === "N" && p.osm_value === "city")),
  );
}

// ── Ranking ────────────────────────────────────────────────────────────────

const countryNames = new Intl.DisplayNames("en", { type: "region" });
const countryName = (code = "") => (/^[A-Z]{2}$/.test(code) && countryNames.of(code)) || "";

const boundsOf = ({ extent }: PhotonPlace): Bounds | undefined =>
  extent && [extent[0], extent[3], extent[2], extent[1]];

/** For a city without an outline. */
const USUAL_CITY_KM2 = 200;
const boxKm2 = (bounds: Bounds | undefined) =>
  bounds ? turf.area(turf.bboxPolygon(bounds)) / 1e6 : USUAL_CITY_KM2;

const contains = (bounds: Bounds | undefined, [lng, lat]: [number, number]) =>
  bounds !== undefined &&
  lng >= bounds[0] &&
  lat >= bounds[1] &&
  lng <= bounds[2] &&
  lat <= bounds[3];

/** How likely each is what someone means: a city rather than the canton or a village of that name. */
const KIND_SCORES: Record<string, number> = {
  country: 3,
  city: 2,
  town: 1,
  state: 0.5,
  village: -0.5,
  hamlet: -1,
};

const isCity = ({ type, osm_key: key, osm_value: value }: PhotonPlace) =>
  value === "city" || (type === "city" && key === "boundary");

function kindOf(place: PhotonPlace): string {
  const { type, osm_value: value } = place;
  if (type === "country") return "Country";
  if (isCity(place)) return "City";
  if (type === "state" || type === "county") return "Region";
  if (type === "district") return "District";
  return value === "town" ? "Town" : /village|hamlet/.test(value) ? "Village" : "City";
}

interface Ranked {
  suggestion: PlaceSuggestion;
  score: number;
  /** 2: called what was typed; 1: its name starts like that. */
  match: number;
  /** A large city's id as a point, when it is on the map as an area too. */
  pointId?: string;
}

/** Near enough to be the likelier of two otherwise equal ones. */
const NEAR_METERS = 500_000;

/**
 * The likeliest first. Photon's own order says how important each is; the kind of place and
 * the name correct it. A city that is there as a point and as an area is listed once.
 */
export function rankPlaces(
  query: string,
  places: readonly FoundPlace[],
  near?: [number, number],
): Ranked[] {
  const typed = normalizeMatchName(query.split(",")[0]);
  const startsAsTyped = (name: string) => name.toLowerCase().startsWith(query.trim().toLowerCase());
  const matchOf = (name = "") => {
    const found = normalizeMatchName(name);
    return found === typed ? 2 : found.startsWith(typed) ? 1 : 0;
  };
  /** Not a whole region, such as that of Wellington. */
  const isTown = (area: FoundPlace) => area.extent && boxKm2(boundsOf(area)) < 5000;
  const isPointOf = (point: FoundPlace, area: FoundPlace) =>
    isTown(area) && area.name === point.name && contains(boundsOf(area), point.at);
  const ranked = places
    .map((place, i): Ranked & { isDouble: boolean } => {
      const bounds = boundsOf(place);
      const country = countryName(place.countrycode);
      // A district with a city of the same name in it is that city.
      const point = places.find((p) => !p.extent && isPointOf(p, place));
      const city = point ? { ...place, osm_value: "city" } : place;
      const local = place.localName;
      const name =
        place.type === "country"
          ? country || place.name
          : local && (matchOf(local) > matchOf(place.name) || startsAsTyped(local))
            ? local
            : place.name;
      const match = matchOf(name);
      const distance =
        near &&
        metersBetween({ lng: near[0], lat: near[1] }, { lng: place.at[0], lat: place.at[1] });
      const score =
        match +
        (KIND_SCORES[city.osm_value] ?? (isCity(city) ? 2 : 0)) +
        0.2 * Math.log10(1 + boxKm2(bounds)) +
        (distance !== undefined && distance < NEAR_METERS ? 0.2 : 0) -
        0.3 * Math.min(i, point ? places.indexOf(point) : i);
      return {
        suggestion: {
          id: `${place.osm_type}${place.osm_id}`,
          name,
          where: [place.state, country].filter((w) => w && w !== name).join(", "),
          kind: kindOf(city),
          country: place.countrycode,
          at: place.at,
          ...(bounds && { bounds }),
        },
        score,
        match,
        ...(point && { pointId: `N${point.osm_id}` }),
        isDouble: !bounds && places.some((area) => isPointOf(place, area)),
      };
    })
    .filter((r) => !r.isDouble)
    .sort((a, b) => b.score - a.score)
    // It also finds similar names: those only count for an important place.
    .filter(({ score, match }, _, [best]) => match > 0 || score > best.score - 2);
  return ranked.filter(({ suggestion: { name, bounds, where, kind, at } }, i) => {
    const isSame = ({ suggestion: better }: Ranked) =>
      better.name === name &&
      (isSameBox(better.bounds, bounds) ||
        // A city and its municipality: nobody could tell them apart in the list.
        (better.where === where &&
          better.kind === kind &&
          better.bounds !== undefined &&
          contains(better.bounds, at)));
    return !ranked.slice(0, i).some(isSame);
  });
}

function isSameBox(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (!a || !b) return false;
  const width = Math.max(a[2] - a[0], a[3] - a[1]);
  return a.every((side, i) => Math.abs(side - b[i]) < width * 0.15);
}

/** Others that may as well be meant: also cities of this name, and not much smaller. */
const rivalsOf = ([best, ...others]: readonly Ranked[]): Ranked[] =>
  others.filter(
    ({ suggestion: other, match, pointId }) =>
      match === 2 &&
      match === best.match &&
      other.kind === best.suggestion.kind &&
      (pointId || boxKm2(other.bounds) > boxKm2(best.suggestion.bounds) / 3),
  );

const REF_TYPES: Record<string, string> = { N: "node", R: "relation" };
const refOf = (id: string) => `${REF_TYPES[id[0]]}/${id.slice(1)}`;

/** What tells how well known a city is. */
export interface Fame {
  country?: string;
  /** In how many languages Wikipedia has it. */
  languages?: number;
  people?: number;
}

/** The fame of each of these cities, as far as it is known. */
async function fameOf(cities: readonly Ranked[], signal: AbortSignal): Promise<Fame[]> {
  const idsOf = ({ suggestion, pointId }: Ranked) => [suggestion.id, ...(pointId ? [pointId] : [])];
  const refs = cities.flatMap(idsOf).map((id) => `<https://www.openstreetmap.org/${refOf(id)}>`);
  const rows = await askQlever(
    `SELECT ?s ?item ?people WHERE { VALUES ?s { ${refs.join(" ")} } ?s osmtag:wikidata ?item OPTIONAL { ?s osmkey:population ?people } }`,
    signal,
    { timeoutMs: DECIDE_MS },
  );
  const items = new Map(rows.map((r) => [osmRef(r.s), r.item?.split("/").pop() ?? ""]));
  const people = new Map(rows.map((r) => [osmRef(r.s), Number(r.people?.replace(/\D/g, ""))]));
  const counts = await askWikipedias([...new Set(items.values())], signal);
  const most = (known: number[]) => (known.length > 0 ? Math.max(...known) : undefined);
  return cities.map((city) => {
    const own = idsOf(city).map(refOf);
    return {
      country: city.suggestion.country,
      languages: most(own.flatMap((ref) => counts.get(items.get(ref) ?? "") || [])),
      people: most(own.flatMap((ref) => people.get(ref) || [])),
    };
  });
}

const DECIDE_MS = 2000;
/** So much better known that hardly anybody means the one in another country: Birmingham. */
const LEAD_ABROAD = 1.3;
/** In one country people add the state unless there is one that everybody means: Springfield. */
const LEAD_AT_HOME = 3;
/** One with that many more people may be meant, however few articles there are: Guadalajara. */
const MUCH_LARGER = 2;

/** Whether the first of several cities with one name is clearly the one people mean. */
export const isClearlyMeant = (first: Fame, others: readonly Fame[]): boolean =>
  others.every(
    ({ country, languages, people }) =>
      first.languages !== undefined &&
      languages !== undefined &&
      first.languages > languages * (country === first.country ? LEAD_AT_HOME : LEAD_ABROAD) &&
      (people ?? 0) < (first.people ?? Infinity) * MUCH_LARGER,
  );

/** Puts the best known of several cities of one name first. */
async function decideRivals(
  ranked: readonly Ranked[],
  signal: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const inOrder = ranked.map((r) => r.suggestion);
  const cities = [ranked[0], ...rivalsOf(ranked)];
  if (cities.length === 1) return [{ ...inOrder[0], isClear: true }, ...inOrder.slice(1)];
  let fame: Fame[] = [];
  try {
    fame = await fameOf(cities, anySignal([signal, AbortSignal.timeout(DECIDE_MS)]));
  } catch {
    signal.throwIfAborted();
  }
  // Without knowing about the first, the others can't be said to be better known.
  if (fame[0]?.languages === undefined) return inOrder;
  const [first, ...others] = cities
    .map(({ suggestion }, i) => ({ suggestion, ...fame[i] }))
    .sort((a, b) => (b.languages ?? 0) - (a.languages ?? 0));
  return [
    { ...first.suggestion, isClear: isClearlyMeant(first, others) },
    ...inOrder.filter((s) => s !== first.suggestion),
  ];
}

const toSuggestion = (p: NominatimPlace): PlaceSuggestion => {
  const [south, north, west, east] = p.boundingbox.map(Number);
  const kind = p.addresstype ?? "place";
  return {
    id: `R${p.osm_id}`,
    name: p.name,
    where: p.display_name.split(", ").slice(1).slice(-2).join(", "),
    kind: kind[0].toUpperCase() + kind.slice(1).replace(/_/g, " "),
    at: [Number(p.lon), Number(p.lat)],
    bounds: [west, south, east, north],
    country: p.address?.country_code?.toUpperCase(),
  };
};

// ── Together ───────────────────────────────────────────────────────────────

/** Behind the id of a city: with the towns around it. */
export const AROUND = "+";

const metroOf = (city: PlaceSuggestion): PlaceSuggestion => ({
  ...city,
  id: city.id + AROUND,
  name: `${city.name} and around`,
  kind: "Metro area",
  isClear: undefined,
});

/** Photon with English names, and also with local ones when that is how it was typed. */
async function findByName(query: string, signal: AbortSignal): Promise<FoundPlace[]> {
  const english = await findNamed(query, "en", signal);
  const typed = normalizeMatchName(query.split(",")[0]);
  const isFound = english.some((p, i) => i < 3 && normalizeMatchName(p.name).startsWith(typed));
  if (isFound && /^[\x20-\x7e]*$/.test(query)) return english;
  const local = await findNamed(query, "default", signal);
  const idOf = (p: PhotonPlace) => `${p.osm_type}${p.osm_id}`;
  const englishNames = new Map(english.map((p) => [idOf(p), p.name]));
  const known = new Set(local.map(idOf));
  return [
    ...local.map((p) => ({ ...p, name: englishNames.get(idOf(p)) ?? p.name, localName: p.name })),
    ...english.filter((p) => !known.has(idOf(p))),
  ];
}

interface SuggestOptions {
  /** Prefers places near here among otherwise equal ones. */
  near?: [number, number];
  /** Asked for by hand, with Enter or a button: may ask a service that allows nothing else. */
  thorough?: boolean;
  signal: AbortSignal;
}

/** Places matching what was typed so far. Rejects when the search is down. */
export async function suggestPlaces(
  query: string,
  { near, thorough, signal }: SuggestOptions,
): Promise<PlaceSuggestion[]> {
  if (normalizeMatchName(query).length < 2) return [];
  let found: PlaceSuggestion[] = [];
  try {
    const ranked = rankPlaces(query, await findByName(query, signal), near);
    if (ranked.length > 0) found = await decideRivals(ranked, signal);
  } catch (err) {
    signal.throwIfAborted();
    if (!thorough) throw err;
  }
  if (found.length === 0 && thorough) {
    const places = await searchNominatim(query, { "accept-language": "en" }, signal);
    found = places.filter((p) => p.osm_type === "relation").map(toSuggestion);
  }
  const [best, ...others] = found.slice(0, MOST_SUGGESTIONS);
  if (!best) return [];
  return /City|Town/.test(best.kind) ? [best, metroOf(best), ...others] : [best, ...others];
}
