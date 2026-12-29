import type {
  GeoJsonGeometry,
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { shapeFromWays } from "@/lib/creator/geometry/rings";
import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import { askOverpass } from "@/lib/creator/overpass";
import { cleanPolygon, playAreaBounds } from "@/lib/creator/playArea";
import { askQlever, parseWktGeometry } from "@/lib/creator/qlever";
import { areaQuery, defaultTolerance } from "@/lib/creator/sources/areaShape";
import { withoutSea } from "@/lib/creator/sources/coast";
import { AROUND, type PhotonPlace, type PlaceSuggestion } from "@/lib/creator/sources/geocode";
import { askPhoton } from "@/lib/creator/sources/geocoders";
import { metersBetween } from "@/lib/creator/sources/grid";
import { firstAnswer, SourceError } from "@/lib/creator/sources/net";
import { askRegions, listRegions, townSet } from "@/lib/creator/sources/osmRegions";
import { townLevel } from "@/lib/creator/sources/regionNames";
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
    const [found] = await askPhoton<PhotonPlace>("reverse", params, signal);
    return found?.properties.countrycode;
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
  return fromPolygons(near.map((p) => p.rings));
}

const outlineOf = (name: string, shape: Shape): PlayAreaFeatureCollection => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", properties: { name }, geometry: shape }],
});

/** The id of the town around the point of a city that has no outline of its own, such as Perth. */
async function townAround(
  { name, at: [lng, lat], country }: PlaceSuggestion,
  signal: AbortSignal,
): Promise<string> {
  const spot = turf.bboxPolygon([lng - 1e-3, lat - 1e-3, lng + 1e-3, lat + 1e-3]);
  const around = await listRegions(outlineOf(name, spot.geometry as Shape), signal);
  const towns = around
    .filter(({ level }) => level >= 4 && level <= townLevel(country))
    .sort((a, b) => a.area - b.area);
  if (towns.length === 0) throw new SourceError(`No town around ${name}`);
  return towns[0].ref.replace("relation/", "R");
}

/** A place's border as mapped, with all its detail. */
const askBorder = (id: string, signal: AbortSignal): Promise<Shape> =>
  firstAnswer(
    async (s) => {
      const [row] = await askQlever(
        `SELECT ?wkt WHERE { osmrel:${id.slice(1)} geo:hasGeometry/geo:asWKT ?wkt }`,
        s,
      );
      return requireShape(parseWktGeometry(row?.wkt ?? ""), id);
    },
    async (s) => {
      const [relation] = await askOverpass(`rel(${id.slice(1)});out geom;`, s);
      return requireShape(shapeFromWays(relation?.members ?? []), id);
    },
    signal,
  );

function requireShape(shape: GeoJsonGeometry | null, id: string): Shape {
  if (shape?.type === "Polygon" || shape?.type === "MultiPolygon") return shape;
  throw new SourceError(`No outline for ${id}`);
}

async function lookUpOutline(
  place: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const id = place.id.startsWith("N") ? await townAround(place, signal) : place.id;
  const border = withoutFarParts(await askBorder(id, signal), place.at);
  const simpler = polygonUnion([withFewerPoints(border)]);
  const shape = simpler && cleanPolygon(simpler.geometry);
  if (!shape) throw new SourceError(`No outline for ${place.id}`);
  const outline = outlineOf(place.name, await withoutSea(shape, signal));
  if (place.country) countries.set(outline.features, place.country);
  return outline;
}

const polygonsOf = (shape: Shape) =>
  shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
const fromPolygons = (polygons: Position[][][]): Shape =>
  polygons.length === 1
    ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };

/** With only the detail its size needs. */
function withFewerPoints(shape: Shape): Shape {
  const tolerance = defaultTolerance(outlineOf("", shape));
  return fromPolygons(
    polygonsOf(shape).map((rings) => rings.map((r) => simplifyPathMeters(r, tolerance))),
  );
}

/** Holes smaller than this are where outlines don't quite meet, not enclaves. */
const SMALLEST_HOLE = 0.0002;

/** One outline around all shapes, with fewer points. */
export function joinShapes(shapes: readonly Shape[]): Shape {
  const joined = polygonUnion(shapes);
  if (!joined) throw new Error("Nothing to join");
  const smallest = turf.area(joined) * SMALLEST_HOLE;
  const isEnclave = (hole: Position[]) => turf.area(turf.polygon([hole])) > smallest;
  return withFewerPoints(
    fromPolygons(
      polygonsOf(joined.geometry as Shape).map(([shell, ...holes]) => [
        shell,
        ...holes.filter(isEnclave),
      ]),
    ),
  );
}

async function loadMetro(
  place: PlaceSuggestion,
  signal: AbortSignal,
): Promise<PlayAreaFeatureCollection> {
  const id = place.id.slice(0, -AROUND.length);
  const city = await lookUpOutline({ ...place, id }, signal);
  const country = await countryAt(city, signal);
  // The city's outline again with all its detail, so that its border meets that of the towns.
  const query = areaQuery(city, 0.002);
  const [own, towns] = await Promise.all([
    id.startsWith("R") ? askBorder(id, signal) : null,
    askRegions(townSet(country), query, signal),
  ]);
  const [{ geometry }] = city.features;
  const shapes = [own ?? geometry, ...towns.map((t) => t.shape)].map((shape) =>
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
