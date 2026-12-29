import type { Bounds } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { normalizeMatchName } from "@/lib/creator/names";
import { metersBetween } from "@/lib/creator/sources/grid";
import { ask, sleep } from "@/lib/creator/sources/net";

/** A place chosen in the search. */
export interface PlaceSuggestion {
  id: string;
  name: string;
  /** Where it is, such as "Switzerland". */
  where: string;
  /** "City", "Region", "Country"… */
  kind: string;
  bounds?: Bounds;
  /** A city mapped as a point, without an outline. */
  at?: [lng: number, lat: number];
  /** Its two letters, such as "CH". */
  country?: string;
  /** On the first one: it is clearly the place meant, rather than one of several of that name. */
  isClear?: boolean;
}

export const PHOTON_URL = "https://photon.komoot.io";
export const NOMINATIM_URL = "https://nominatim.openstreetmap.org";
const MOST_SUGGESTIONS = 6;

// ── Photon, made for asking while typing ───────────────────────────────────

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

async function askPhoton(
  query: string,
  lang: "default" | "en",
  signal: AbortSignal,
): Promise<FoundPlace[]> {
  const params = new URLSearchParams({ q: query, limit: "20", lang });
  for (const layer of ["city", "district", "county", "state", "country"]) {
    params.append("layer", layer);
  }
  interface Answer {
    features: { properties: PhotonPlace; geometry: { coordinates: [number, number] } }[];
  }
  const places = await ask(`${PHOTON_URL}/api/?${params}`, {
    signal,
    timeoutMs: 5000,
    read: (text) =>
      (JSON.parse(text) as Answer).features.map((f) => ({
        ...f.properties,
        at: f.geometry.coordinates,
      })),
  });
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
  at: [lng: number, lat: number];
  /** Large enough on the map to be there as a point and as an area. */
  isMappedTwice: boolean;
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
          ...(bounds ? { bounds } : { at: place.at }),
        },
        score,
        match,
        at: place.at,
        isMappedTwice: Boolean(point),
        isDouble: !bounds && places.some((area) => isPointOf(place, area)),
      };
    })
    .filter((r) => !r.isDouble)
    .sort((a, b) => b.score - a.score)
    // It also finds similar names: those only count for an important place.
    .filter(({ score, match }, _, [best]) => match > 0 || score > best.score - 2);
  return ranked.filter(({ suggestion: { name, bounds } }, i) => {
    const isSame = (better: Ranked) =>
      better.suggestion.name === name && isSameBox(better.suggestion.bounds, bounds);
    return !ranked.slice(0, i).some(isSame);
  });
}

function isSameBox(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (!a || !b) return false;
  const width = Math.max(a[2] - a[0], a[3] - a[1]);
  return a.every((side, i) => Math.abs(side - b[i]) < width * 0.15);
}

/** Others that may as well be meant: also cities of this name, and not much smaller. */
const rivals = ([best, ...others]: readonly Ranked[]): Ranked[] =>
  others.filter(
    ({ suggestion: other, match, isMappedTwice }) =>
      match === best.match &&
      other.kind === best.suggestion.kind &&
      (isMappedTwice || boxKm2(other.bounds) > boxKm2(best.suggestion.bounds) / 3),
  );

// ── Nominatim, which may only be asked after a pause ───────────────────────

const PAUSE_MS = 500;

export interface NominatimPlace {
  osm_type: string;
  osm_id: number;
  lat: string;
  lon: string;
  name: string;
  display_name: string;
  addresstype?: string;
  /** From 0 to 1, by Wikipedia. */
  importance?: number;
  /** South, north, west, east. */
  boundingbox: [string, string, string, string];
  geojson?: { type: string };
  address?: { country_code?: string };
}

export const readNominatim = (text: string) => JSON.parse(text) as NominatimPlace[];

async function askNominatim(query: string, signal: AbortSignal): Promise<NominatimPlace[]> {
  await sleep(PAUSE_MS, signal);
  const params = new URLSearchParams({
    q: query,
    format: "jsonv2",
    limit: "10",
    "accept-language": "en",
  });
  return ask(`${NOMINATIM_URL}/search?${params}`, { signal, timeoutMs: 5000, read: readNominatim });
}

const toSuggestion = (p: NominatimPlace): PlaceSuggestion => {
  const [south, north, west, east] = p.boundingbox.map(Number);
  const kind = p.addresstype ?? "place";
  return {
    id: `R${p.osm_id}`,
    name: p.name,
    where: p.display_name.split(", ").slice(1).slice(-2).join(", "),
    kind: kind[0].toUpperCase() + kind.slice(1).replace(/_/g, " "),
    bounds: [west, south, east, north],
  };
};

const SAME_CITY_METERS = 30_000;
/** So much more important that hardly anybody means the other one. */
const CLEAR_LEAD = 0.08;

/** Puts the most important of several cities of one name first. */
async function decideRivals(
  query: string,
  ranked: Ranked[],
  signal: AbortSignal,
): Promise<PlaceSuggestion[]> {
  const [best] = ranked;
  const others = rivals(ranked);
  const inOrder = ranked.map((r) => r.suggestion);
  if (others.length === 0) return [{ ...best.suggestion, isClear: true }, ...inOrder.slice(1)];
  try {
    const known = await askNominatim(query, signal);
    const importanceOf = ({ at: [lng, lat] }: Ranked) =>
      Math.max(
        0,
        ...known
          .filter(
            (k) => metersBetween({ lng, lat }, { lng: +k.lon, lat: +k.lat }) < SAME_CITY_METERS,
          )
          .map((k) => k.importance ?? 0),
      );
    const [first, second] = [best, ...others]
      .map((r) => ({ suggestion: r.suggestion, importance: importanceOf(r) }))
      .sort((a, b) => b.importance - a.importance);
    return [
      { ...first.suggestion, isClear: first.importance > second.importance + CLEAR_LEAD },
      ...inOrder.filter((s) => s !== first.suggestion),
    ];
  } catch {
    signal.throwIfAborted();
    return inOrder;
  }
}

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
  const english = await askPhoton(query, "en", signal);
  const typed = normalizeMatchName(query.split(",")[0]);
  const isFound = english.some((p, i) => i < 3 && normalizeMatchName(p.name).startsWith(typed));
  if (isFound && /^[\x20-\x7e]*$/.test(query)) return english;
  const local = await askPhoton(query, "default", signal);
  const idOf = (p: PhotonPlace) => `${p.osm_type}${p.osm_id}`;
  const englishNames = new Map(english.map((p) => [idOf(p), p.name]));
  const known = new Set(local.map(idOf));
  return [
    ...local.map((p) => ({ ...p, name: englishNames.get(idOf(p)) ?? p.name, localName: p.name })),
    ...english.filter((p) => !known.has(idOf(p))),
  ];
}

/** Places matching what was typed so far. Rejects when the search is down. */
export async function suggestPlaces(
  query: string,
  { near, signal }: { near?: [number, number]; signal: AbortSignal },
): Promise<PlaceSuggestion[]> {
  if (normalizeMatchName(query).length < 2) return [];
  let found: PlaceSuggestion[] = [];
  let failure: unknown;
  try {
    const ranked = rankPlaces(query, await findByName(query, signal), near);
    if (ranked.length > 0) found = await decideRivals(query, ranked, signal);
  } catch (err) {
    signal.throwIfAborted();
    failure = err;
  }
  if (found.length === 0) {
    try {
      const places = await askNominatim(query, signal);
      found = places.filter((p) => p.osm_type === "relation").map(toSuggestion);
    } catch (err) {
      signal.throwIfAborted();
      throw failure ?? err;
    }
  }
  const [best, ...others] = found.slice(0, MOST_SUGGESTIONS);
  if (!best) return [];
  return /City|Town/.test(best.kind) ? [best, metroOf(best), ...others] : [best, ...others];
}
