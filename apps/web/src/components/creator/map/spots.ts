import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import type { Spot } from "@/components/creator/map/items";
import { expandBoundsKm, playAreaBounds } from "@/lib/creator/playArea";
import { ask, sleep } from "@/lib/creator/sources/net";

const PHOTON_URL = "https://photon.komoot.io";

interface PhotonSpot {
  geometry: { coordinates: [lng: number, lat: number] };
  properties: Partial<
    Record<"name" | "street" | "housenumber" | "district" | "city" | "county", string>
  >;
}

const askPhoton = (path: string, query: URLSearchParams, signal: AbortSignal) =>
  ask(`${PHOTON_URL}/${path}?${query}`, {
    signal,
    timeoutMs: 5000,
    read: (text) => (JSON.parse(text) as { features: PhotonSpot[] }).features,
  });

/** What a new pin may be named after, as `osm_tag` filters. */
const TAGS = {
  station: ["railway", "public_transport", "highway:bus_stop", "amenity:ferry_terminal"],
  place: ["tourism", "amenity", "leisure", "historic", "natural", "aeroway", "man_made"],
};
const RADIUS_KM = { station: 0.12, place: 0.05 };

/** The name of what is mapped here, if anything; null as well when it can't be asked. */
export async function nameNearby(
  [lng, lat]: [number, number],
  kind: "station" | "place",
  signal: AbortSignal,
): Promise<string | null> {
  const query = new URLSearchParams({
    lat: String(lat),
    lon: String(lng),
    radius: String(RADIUS_KM[kind]),
    limit: "1",
  });
  for (const tag of TAGS[kind]) query.append("osm_tag", tag);
  const [found] = await askPhoton("reverse", query, signal).catch(() => []);
  return found?.properties.name ?? null;
}

/** An address or place found by name. */
export interface FoundSpot extends Spot {
  /** Tells it from others of its name: "Bahnhofstrasse 1, Zürich". */
  where: string;
}

const MOST_FOUND = 5;
/** A pin may be just outside the play area. */
const MARGIN_KM = 5;

const spotOf = (
  [lng, lat]: [number, number],
  names: (string | undefined)[],
  address: string,
): FoundSpot[] => {
  const [name, ...where] = [...new Set([names[0], address, ...names.slice(1)].filter(Boolean))];
  return name ? [{ name, where: where.join(", "), lng, lat }] : [];
};

async function searchPhoton(text: string, box: Bounds, signal: AbortSignal) {
  const query = new URLSearchParams({ q: text, limit: "10", bbox: box.join() });
  return (await askPhoton("api/", query, signal)).flatMap(({ geometry, properties }) => {
    const { name, street, housenumber, district, city, county } = properties;
    const address = [street, housenumber].filter(Boolean).join(" ");
    return spotOf(geometry.coordinates, [name, district, city ?? county], address);
  });
}

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

interface NominatimSpot {
  lon: string;
  lat: string;
  name: string;
  address: Partial<
    Record<"road" | "house_number" | "suburb" | "city" | "town" | "village", string>
  >;
}

async function searchNominatim(text: string, box: Bounds, signal: AbortSignal) {
  const [west, south, east, north] = box;
  const query = new URLSearchParams({
    q: text,
    format: "jsonv2",
    addressdetails: "1",
    bounded: "1",
    viewbox: [west, north, east, south].join(),
  });
  const found = await ask(`${NOMINATIM_URL}?${query}`, {
    signal,
    read: (answer) => JSON.parse(answer) as NominatimSpot[],
  });
  return found.flatMap(({ lon, lat, name, address: a }) =>
    spotOf(
      [Number(lon), Number(lat)],
      [name, a.suburb, a.city ?? a.town ?? a.village],
      [a.road, a.house_number].filter(Boolean).join(" "),
    ),
  );
}

const PAUSE_MS = 1000;

/** Addresses and places in and around the play area. Rejects when the search is down. */
export async function findSpots(
  text: string,
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<FoundSpot[]> {
  const box = expandBoundsKm(playAreaBounds(playArea), MARGIN_KM);
  let spots = await searchPhoton(text, box, signal).catch((): FoundSpot[] => []);
  if (!spots.length) {
    // It may not be asked at every key: only after a pause.
    await sleep(PAUSE_MS, signal);
    spots = await searchNominatim(text, box, signal);
  }
  // The parts of a street or station are listed one by one.
  const isFirst = (spot: FoundSpot, i: number) =>
    spots.findIndex((s) => s.name === spot.name && s.where === spot.where) === i;
  return spots.filter(isFirst).slice(0, MOST_FOUND);
}
