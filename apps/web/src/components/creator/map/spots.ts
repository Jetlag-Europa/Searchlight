import type { Bounds, PlayAreaFeatureCollection, Position } from "@searchlight/shared";

import type { Spot } from "@/components/creator/map/items";
import { expandBoundsKm, playAreaBounds } from "@/lib/creator/playArea";
import { askPhoton, searchNominatim } from "@/lib/creator/sources/geocoders";

type PhotonSpot = Partial<
  Record<"name" | "street" | "housenumber" | "district" | "city" | "county" | "country", string>
> & {
  /** West, north, east, south. */
  extent?: [number, number, number, number];
};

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
  const nearest = async (filters: [name: string, value: string][]) => {
    const query = new URLSearchParams([
      ["lat", String(lat)],
      ["lon", String(lng)],
      ["radius", String(RADIUS_KM[kind])],
      ["limit", "1"],
      ...filters,
    ]);
    const [found] = await askPhoton<PhotonSpot>("reverse", query, signal).catch(() => []);
    return found?.properties.name;
  };
  const known = await nearest(TAGS[kind].map((tag) => ["osm_tag", tag]));
  // Stops are often named after their street.
  return known ?? (kind === "station" ? await nearest([["layer", "street"]]) : undefined) ?? null;
}

/** An address or place found by name. */
export interface FoundSpot extends Spot {
  /** Tells it from others of its name: "Bahnhofstrasse 1, Zürich". */
  where: string;
  /** What a town or region covers. */
  bounds?: Bounds;
}

/** Only in and around an area, or in the whole world with what is near a place first. */
export type SearchIn = { area: PlayAreaFeatureCollection } | { near: Position };

const MOST_FOUND = 5;
/** A pin may be just outside the play area. */
const MARGIN_KM = 5;

function spotOf(
  [lng, lat]: Position,
  names: (string | undefined)[],
  address: string,
  bounds?: Bounds,
): FoundSpot[] {
  const [name, ...where] = [...new Set([names[0], address, ...names.slice(1)].filter(Boolean))];
  return name ? [{ name, where: where.join(", "), lng, lat, ...(bounds && { bounds }) }] : [];
}

const boxAround = (area: PlayAreaFeatureCollection) =>
  expandBoundsKm(playAreaBounds(area), MARGIN_KM);

async function findWhileTyping(text: string, within: SearchIn, signal: AbortSignal) {
  const query = new URLSearchParams({ q: text, limit: "10" });
  if ("area" in within) query.set("bbox", boxAround(within.area).join());
  else {
    // Rounded, so that a map moved a little doesn't ask anew.
    query.set("lon", within.near[0].toFixed(1));
    query.set("lat", within.near[1].toFixed(1));
    // Or half the world is named in letters the user can't read.
    query.set("lang", "en");
  }
  const found = await askPhoton<PhotonSpot>("api/", query, signal);
  return found.flatMap(({ geometry, properties }) => {
    const { name, street, housenumber, district, city, county, country, extent } = properties;
    const address = [street, housenumber].filter(Boolean).join(" ");
    const names = [name, district, city ?? county, "near" in within ? country : undefined];
    const [west, north, east, south] = extent ?? [];
    return spotOf(geometry.coordinates, names, address, extent && [west!, south!, east!, north!]);
  });
}

async function findThoroughly(text: string, within: SearchIn, signal: AbortSignal) {
  const options: Record<string, string> = {};
  if ("area" in within) {
    const [west, south, east, north] = boxAround(within.area);
    options.viewbox = [west, north, east, south].join();
    options.bounded = "1";
  }
  const found = await searchNominatim(text, options, signal);
  return found.flatMap(({ lon, lat, name, address: a = {}, boundingbox }) => {
    const [south, north, west, east] = boundingbox.map(Number);
    return spotOf(
      [Number(lon), Number(lat)],
      [name, a.suburb, a.city ?? a.town ?? a.village, "near" in within ? a.country : undefined],
      [a.road, a.house_number].filter(Boolean).join(" "),
      [west, south, east, north],
    );
  });
}

/**
 * Addresses and places by name. Rejects when the search is down. `thorough` only
 * when asked for by hand, with Enter: see `searchNominatim`.
 */
export async function findSpots(
  text: string,
  within: SearchIn,
  { signal, thorough }: { signal: AbortSignal; thorough?: boolean },
): Promise<FoundSpot[]> {
  const spots = await (thorough ? findThoroughly : findWhileTyping)(text, within, signal);
  // The parts of a street or station are listed one by one.
  const isFirst = (spot: FoundSpot, i: number) =>
    spots.findIndex((s) => s.name === spot.name && s.where === spot.where) === i;
  return spots.filter(isFirst).slice(0, MOST_FOUND);
}
