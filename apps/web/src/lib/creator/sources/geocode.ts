import type {
  Bounds,
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { normalizeMatchName } from "@/lib/creator/names";
import { simplifyPathMeters } from "@/lib/creator/osmGeometry";
import { cleanPolygon, playAreaBounds } from "@/lib/creator/playArea";
import { areaBox, areaWkt, defaultTolerance } from "@/lib/creator/sources/areaShape";
import { metersBetween } from "@/lib/creator/sources/grid";
import { ask, sleep, SourceError } from "@/lib/creator/sources/net";
import { askRegions, townSet } from "@/lib/creator/sources/regions";
import { polygonUnion } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

type Shape = PolygonGeometry | MultiPolygonGeometry;

/** A place chosen in the search. */
export interface PlaceSuggestion {
  id: string;
  name: string;
  /** Where it is, such as "Switzerland". */
  where: string;
  /** "City", "Region", "Country"… */
  kind: string;
  bounds?: Bounds;
}

// ── Suggestions ────────────────────────────────────────────────────────────

const PHOTON_URL = "https://photon.komoot.io/api/";
const NOMINATIM_URL = "https://nominatim.openstreetmap.org";
const MOST_SUGGESTIONS = 6;

interface PhotonPlace {
  osm_type: string;
  osm_id: number;
  osm_key: string;
  osm_value: string;
  /** "city", "district", "county", "state", "country" or "locality" */
  type: string;
  name: string;
  state?: string;
  countrycode?: string;
  /** West, north, east, south. */
  extent?: [number, number, number, number];
}

const countryNames = new Intl.DisplayNames("en", { type: "region" });
const countryName = (code = "") => (/^[A-Z]{2}$/.test(code) && countryNames.of(code)) || "";

async function askPhoton(
  query: string,
  lang: "default" | "en",
  near: [number, number] | undefined,
  signal: AbortSignal,
): Promise<PhotonPlace[]> {
  const params = new URLSearchParams({ q: query, limit: "20", lang });
  for (const layer of ["city", "district", "county", "state", "country"]) {
    params.append("layer", layer);
  }
  if (near) {
    params.set("lon", near[0].toFixed(1));
    params.set("lat", near[1].toFixed(1));
  }
  const places = await ask(`${PHOTON_URL}?${params}`, {
    signal,
    timeoutMs: 5000,
    read: (text) =>
      (JSON.parse(text) as { features: { properties: PhotonPlace }[] }).features.map(
        (f) => f.properties,
      ),
  });
  // Only relations have an outline.
  return places.filter((p) => p.osm_type === "R" && p.extent && p.name);
}

const boundsOf = ([west, north, east, south]: NonNullable<PhotonPlace["extent"]>): Bounds => [
  west,
  south,
  east,
  north,
];

const boxKm2 = ([w, s, e, n]: Bounds) => turf.area(turf.bboxPolygon([w, s, e, n])) / 1e6;

/** How likely each is what someone means: a city rather than the canton or a village of that name. */
const KIND_SCORES: Record<string, number> = {
  country: 3,
  city: 2,
  town: 1,
  state: -0.5,
  hamlet: -1,
};

function kindOf({ type, osm_value: value }: PhotonPlace): string {
  if (type === "country") return "Country";
  if (type === "state" || type === "county") return "Region";
  if (type === "district") return "District";
  return value === "town" ? "Town" : /village|hamlet/.test(value) ? "Village" : "City";
}

/** The likeliest first, without places listed twice (as a city and as a municipality). */
export function rankPlaces(query: string, places: readonly PhotonPlace[]): PlaceSuggestion[] {
  const typed = normalizeMatchName(query.split(",")[0]);
  const ranked = places
    .map((place, i) => {
      const country = countryName(place.countrycode);
      const name = place.type === "country" ? country || place.name : place.name;
      const bounds = boundsOf(place.extent!);
      const found = normalizeMatchName(name);
      const match = found === typed ? 2 : found.startsWith(typed) ? 1 : 0;
      const score =
        match +
        (KIND_SCORES[place.osm_value] ??
          (place.type === "city" && place.osm_key === "boundary" ? 2 : 0)) +
        Math.log10(1 + boxKm2(bounds)) -
        i * 0.3;
      const where = [place.state, country].filter((w) => w && w !== name).join(", ");
      const id = `R${place.osm_id}`;
      return { suggestion: { id, name, where, kind: kindOf(place), bounds }, score, match };
    })
    .sort((a, b) => b.score - a.score)
    // It also finds similar names: those only count for a large place, as "Munich" for "München".
    .filter(({ score, match }, _, [best]) => match > 0 || score > best.score - 3)
    .map(({ suggestion }) => suggestion);
  return ranked.filter(
    (place, i) =>
      !ranked
        .slice(0, i)
        .some((better) => better.name === place.name && isSameBox(better.bounds, place.bounds)),
  );
}

function isSameBox(a: Bounds, b: Bounds): boolean {
  const width = Math.max(a[2] - a[0], a[3] - a[1]);
  return a.every((side, i) => Math.abs(side - b[i]) < width * 0.15);
}

const AROUND = "+";

const metroOf = ({ id, name, where, bounds }: PlaceSuggestion): PlaceSuggestion => ({
  id: id + AROUND,
  name: `${name} and around`,
  where,
  kind: "Metro area",
  bounds,
});

const PAUSE_MS = 1000;

/** Places matching what was typed so far. Rejects when the search is down. */
export async function suggestPlaces(
  query: string,
  { near, signal }: { near?: [number, number]; signal: AbortSignal },
): Promise<PlaceSuggestion[]> {
  if (normalizeMatchName(query).length < 2) return [];
  let found: PlaceSuggestion[] = [];
  let failure: unknown;
  try {
    const places = await askPhoton(query, "default", near, signal);
    found = rankPlaces(query, places);
    if (found.some((p) => !isLatin(p.name))) {
      const english = await askPhoton(query, "en", near, signal);
      const names = new Map(english.map((p) => [`R${p.osm_id}`, p.name]));
      found = rankPlaces(
        query,
        places.map((p) =>
          isLatin(p.name) ? p : { ...p, name: names.get(`R${p.osm_id}`) ?? p.name },
        ),
      );
    }
  } catch (err) {
    signal.throwIfAborted();
    failure = err;
  }
  if (found.length === 0) {
    // Nominatim knows more, but may not be asked at every key: only after a pause.
    await sleep(PAUSE_MS, signal);
    try {
      found = await searchNominatim(query, signal);
    } catch (err) {
      signal.throwIfAborted();
      throw failure ?? err;
    }
  }
  const [best, ...others] = found.slice(0, MOST_SUGGESTIONS);
  if (!best) return [];
  return /City|Town/.test(best.kind) ? [best, metroOf(best), ...others] : [best, ...others];
}

const isLatin = (name: string) => /\p{Script=Latin}/u.test(name);

interface NominatimPlace {
  osm_type: string;
  osm_id: number;
  lat: string;
  lon: string;
  name: string;
  display_name: string;
  addresstype?: string;
  /** South, north, west, east. */
  boundingbox: [string, string, string, string];
  geojson?: { type: string };
  address?: { country_code?: string };
}

const readNominatim = (text: string) => JSON.parse(text) as NominatimPlace[];

async function searchNominatim(query: string, signal: AbortSignal): Promise<PlaceSuggestion[]> {
  const params = new URLSearchParams({ q: query, format: "jsonv2", limit: "10" });
  const places = await ask(`${NOMINATIM_URL}/search?${params}`, { signal, read: readNominatim });
  return places
    .filter((p) => p.osm_type === "relation")
    .map((p) => {
      const [south, north, west, east] = p.boundingbox.map(Number);
      const kind = p.addresstype ?? "place";
      return {
        id: `R${p.osm_id}`,
        name: p.name,
        where: p.display_name.split(", ").slice(1).slice(-2).join(", "),
        kind: kind[0].toUpperCase() + kind.slice(1).replace(/_/g, " "),
        bounds: [west, south, east, north],
      };
    });
}

// ── Outlines ───────────────────────────────────────────────────────────────

const countries = new WeakMap<PlayAreaFeatureCollection, string>();

/** The two letters of the country an area is in, such as "CH". */
export async function countryAt(
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<string | undefined> {
  const known = countries.get(area);
  if (known) return known;
  const [west, south, east, north] = playAreaBounds(area);
  const params = new URLSearchParams({
    lon: String((west + east) / 2),
    lat: String((south + north) / 2),
    radius: "20",
    limit: "1",
  });
  try {
    return await ask(`${PHOTON_URL.replace("/api/", "/reverse")}?${params}`, {
      signal,
      timeoutMs: 2000,
      read: (text) =>
        (JSON.parse(text) as { features: { properties: PhotonPlace }[] }).features[0]?.properties
          .countrycode,
    });
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}

/** A country's large parts belong to it however far they are, like Alaska. */
const COUNTRY_M2 = 5e10;

/**
 * Leaves out parts far from the main one, which is the one with the place's own
 * point: the Caribbean Netherlands would stretch the map across the Atlantic.
 */
export function withoutFarParts(shape: Shape, center?: Position): Shape {
  if (shape.type === "Polygon") return shape;
  const parts = shape.coordinates.map((rings) => {
    const polygon = turf.polygon(rings);
    const [lng, lat] = turf.centroid(polygon).geometry.coordinates;
    return { rings, area: turf.area(polygon), at: { lng, lat } };
  });
  const largest = parts.reduce((a, b) => (b.area > a.area ? b : a));
  const main =
    parts.find(
      ({ rings }) => center && pointInArea(center, { type: "Polygon", coordinates: rings }),
    ) ?? largest;
  const side = Math.sqrt(main.area);
  const near = parts.filter((p) => {
    const meters = metersBetween(p.at, main.at);
    const isLargePart = main.area > COUNTRY_M2 && p.area > main.area / 10;
    return meters < Math.max(50_000, 2 * side) || (isLargePart && meters < 8 * side);
  });
  return near.length === 1
    ? { type: "Polygon", coordinates: near[0].rings }
    : { type: "MultiPolygon", coordinates: near.map((p) => p.rings) };
}

const outlineOf = (name: string, shape: Shape): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", properties: { name }, geometry: shape }],
});

async function lookUpOutline(
  { id, name, bounds }: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const width = bounds ? Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) : 0.2;
  const params = new URLSearchParams({
    osm_ids: id,
    format: "jsonv2",
    polygon_geojson: "1",
    polygon_threshold: Math.min(0.001, Math.max(0.00005, width / 2000)).toFixed(5),
    addressdetails: "1",
  });
  const [place] = await ask(`${NOMINATIM_URL}/lookup?${params}`, { signal, read: readNominatim });
  const shape =
    place?.geojson && /Polygon$/.test(place.geojson.type) && cleanPolygon(place.geojson as Shape);
  if (!shape) throw new SourceError(`No outline for ${id}`);
  const outline = outlineOf(name, withoutFarParts(shape, [Number(place.lon), Number(place.lat)]));
  const country = place.address?.country_code;
  if (country) countries.set(outline, country.toUpperCase());
  return outline;
}

/** Holes smaller than this are where outlines don't quite meet, not enclaves. */
const SMALLEST_HOLE = 0.0002;

/** One outline around all shapes, with fewer points. */
export function joinShapes(shapes: readonly Shape[]): Shape {
  const joined = polygonUnion(shapes);
  if (!joined) throw new Error("Nothing to join");
  const total = turf.area(joined);
  const tolerance = defaultTolerance(outlineOf("", joined.geometry as Shape));
  const polygons = (
    joined.geometry.type === "Polygon" ? [joined.geometry.coordinates] : joined.geometry.coordinates
  ).map((rings) =>
    rings
      .filter((ring, i) => i === 0 || turf.area(turf.polygon([ring])) > total * SMALLEST_HOLE)
      .map((ring) => simplifyPathMeters(ring as [number, number][], tolerance)),
  );
  return polygons.length === 1
    ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };
}

async function loadMetro(
  place: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const id = place.id.slice(0, -AROUND.length);
  const city = await lookUpOutline({ ...place, id }, signal);
  const country = await countryAt(city, signal);
  // The city's outline again from where the towns come from, so that their borders meet exactly.
  const query = { wkt: areaWkt(city, 0.002), box: areaBox(city) };
  const [own, towns] = await Promise.all([
    askRegions({ refs: [`relation/${id.slice(1)}`] }, query, signal),
    askRegions(townSet(country), query, signal),
  ]);
  const [{ geometry }] = city.features;
  const shapes = [own[0]?.shape ?? geometry, ...towns.map((t) => t.shape)].map((shape) =>
    withoutFarParts(shape as Shape),
  );
  const outline = outlineOf(place.name, joinShapes(shapes));
  if (country) countries.set(outline, country);
  return outline;
}

const outlines = new Map<string, Promise<PlayAreaFeatureCollection>>();

/** The outline of a place. Remembered, also so that the same place is the same map. */
export function loadOutline(
  place: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const known = outlines.get(place.id);
  if (known) return known;
  const outline = place.id.endsWith(AROUND)
    ? loadMetro(place, signal)
    : lookUpOutline(place, signal);
  outlines.set(place.id, outline);
  outline.catch(() => outlines.delete(place.id));
  return outline;
}
