import type {
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import { cleanPolygon, playAreaBounds } from "@/lib/creator/playArea";
import { areaQuery, boxQuery, defaultTolerance } from "@/lib/creator/sources/areaShape";
import { withoutSea } from "@/lib/creator/sources/coast";
import {
  AROUND,
  NOMINATIM_URL,
  PHOTON_URL,
  type PhotonPlace,
  type PlaceSuggestion,
  readNominatim,
} from "@/lib/creator/sources/geocode";
import { metersBetween } from "@/lib/creator/sources/grid";
import { ask, SourceError } from "@/lib/creator/sources/net";
import { askRegions, townSet } from "@/lib/creator/sources/osmRegions";
import { polygonUnion } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

type Shape = PolygonGeometry | MultiPolygonGeometry;

/** By the outline's features, which copies of it share. */
const countries = new WeakMap<PlayAreaFeatureCollection["features"], string>();

/** The two letters of the country an area is in, such as "CH". */
export async function countryAt(
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<string | undefined> {
  const known = countries.get(area.features);
  if (known) return known;
  const [west, south, east, north] = playAreaBounds(area);
  const params = new URLSearchParams({
    lon: String((west + east) / 2),
    lat: String((south + north) / 2),
    radius: "20",
    limit: "1",
  });
  try {
    return await ask(`${PHOTON_URL}/reverse?${params}`, {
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

/** The town around the point of a city that has no outline of its own, such as Perth. */
async function outlineAround(
  { name, at, country }: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const [lng, lat] = at!;
  const around = boxQuery([lng, lat, lng, lat]);
  const towns = (await askRegions(townSet(country), around, signal))
    .filter((t) => pointInArea([lng, lat], t.shape))
    .sort((a, b) => turf.area(a.shape) - turf.area(b.shape));
  if (towns.length === 0) throw new SourceError(`No town around ${name}`);
  const outline = outlineOf(name, await withoutSea(towns[0].shape, signal));
  if (country) countries.set(outline.features, country);
  return outline;
}

async function lookUpOutline(
  place: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const { id, name, bounds } = place;
  if (id.startsWith("N")) return outlineAround(place, signal);
  const width = bounds ? Math.max(bounds[2] - bounds[0], bounds[3] - bounds[1]) : 0.2;
  const params = new URLSearchParams({
    osm_ids: id,
    format: "jsonv2",
    polygon_geojson: "1",
    polygon_threshold: Math.min(0.001, Math.max(0.00005, width / 2000)).toFixed(5),
    addressdetails: "1",
  });
  const [found] = await ask(`${NOMINATIM_URL}/lookup?${params}`, { signal, read: readNominatim });
  const shape =
    found?.geojson && /Polygon$/.test(found.geojson.type) && cleanPolygon(found.geojson as Shape);
  if (!shape) throw new SourceError(`No outline for ${id}`);
  const center: Position = [Number(found.lon), Number(found.lat)];
  const outline = outlineOf(name, await withoutSea(withoutFarParts(shape, center), signal));
  const country = found.address?.country_code;
  if (country) countries.set(outline.features, country.toUpperCase());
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
  const query = areaQuery(city, 0.002);
  const [own, towns] = await Promise.all([
    id.startsWith("R") ? askRegions({ refs: [`relation/${id.slice(1)}`] }, query, signal) : [],
    askRegions(townSet(country), query, signal),
  ]);
  const [{ geometry }] = city.features;
  const shapes = [own[0]?.shape ?? geometry, ...towns.map((t) => t.shape)].map((shape) =>
    withoutFarParts(shape as Shape),
  );
  const outline = outlineOf(place.name, await withoutSea(joinShapes(shapes), signal));
  if (country) countries.set(outline.features, country);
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
