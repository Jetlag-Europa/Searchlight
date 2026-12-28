import type {
  GeoJsonGeometry,
  LineStringGeometry,
  MultiLineStringGeometry,
  MultiPolygonGeometry,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import {
  buildPlayAreaMask,
  cropLineToPlayAreaMask,
  cropRegionToPlayAreaMask,
  shapeFromWays,
  simplifyLineLayerTopology,
  simplifyPathMeters,
} from "@/lib/creator/osmGeometry";
import {
  askOverpass,
  askOverpassShapes,
  matchesFilter,
  overpassBox,
  parseSimpleOsmFilter,
} from "@/lib/creator/overpass";
import { cleanPolygon } from "@/lib/creator/playArea";
import {
  askQlever,
  osmFilterToSparqlPatterns,
  osmRef,
  parseWktGeometry,
  touching,
} from "@/lib/creator/qlever";
import {
  areaBox,
  areaWkt,
  defaultTolerance,
  FOR_PLACES,
  isWide,
  sideOf,
} from "@/lib/creator/sources/areaShape";
import { firstAnswer } from "@/lib/creator/sources/net";
import type { FetchContext, ShapeSource } from "@/lib/creator/sources/types";
import type { Place } from "@/lib/creator/state/doc";
import { polygonUnion } from "@/maps/geo-utils/polygonOps";

/** A piece of a line, as mapped. */
interface Piece {
  ref: string;
  /** The line it belongs to, such as "Limmat" or "U6". */
  line: string;
  path: Position[];
}

const KEY_NAME = "https://www.openstreetmap.org/wiki/Key:name";

/** All ways with these tags, named after themselves. */
function askWays(filter: string, ctx: FetchContext): Promise<Piece[]> {
  return firstAnswer(
    async (signal) => {
      const elements = await askOverpassShapes(
        [`way${filter}`],
        areaBox(ctx.playArea),
        signal,
        ctx.customEndpoint,
      );
      const predicates = parseSimpleOsmFilter(filter) ?? [];
      return elements
        .filter((el) => el.type === "way" && matchesFilter(predicates, el.tags))
        .map(({ id, tags = {}, geometry = [] }) => ({
          ref: `way/${id}`,
          line: (ctx.englishNames && tags["name:en"]) || tags.name || "",
          path: geometry.map(({ lat, lon }): Position => [lon, lat]),
        }));
    },
    async (signal) => {
      const rows = await askQlever(
        `SELECT DISTINCT ?s ?name ?name_en ?wkt WHERE { ${osmFilterToSparqlPatterns(filter)} ?s a osm:way . ${touching(areaWkt(ctx.playArea, FOR_PLACES))}
OPTIONAL { ?s osmkey:name ?name } OPTIONAL { ?s <${KEY_NAME}:en> ?name_en } }`,
        signal,
      );
      return rows.flatMap(({ s, name, name_en: nameEn, wkt = "" }): Piece[] => {
        const shape = parseWktGeometry(wkt);
        if (shape?.type !== "LineString") return [];
        const line = (ctx.englishNames && nameEn) || name || "";
        return [{ ref: osmRef(s), line, path: shape.coordinates }];
      });
    },
    ctx.signal,
  );
}

const ROUTE_WORDS: Record<string, string> = { tram: "Tram", subway: "Metro", light_rail: "Line" };

/** "U6", "Central" or "Tram 4" */
function routeName({ ref, name, route }: Record<string, string>): string {
  const line = ref?.split(";")[0].trim() || name?.replace(/\s*[:(].*$/, "") || "";
  return /^\d+[a-z]?$/i.test(line) ? `${ROUTE_WORDS[route]} ${line}` : line;
}

/** The tracks of each transit line. Its directions and branches share tracks, which count once. */
async function askRoutes(routes: readonly string[], ctx: FetchContext): Promise<Piece[]> {
  const pieces = await firstAnswer(
    (signal) => routesFromOverpass(routes, ctx, signal),
    (signal) => routesFromQlever(routes, ctx, signal),
    ctx.signal,
  );
  return [...new Map(pieces.map((p) => [`${p.line} ${p.ref}`, p])).values()];
}

async function routesFromOverpass(
  routes: readonly string[],
  ctx: FetchContext,
  signal: AbortSignal,
): Promise<Piece[]> {
  const within = `(${overpassBox(areaBox(ctx.playArea))})`;
  const elements = await askOverpass(
    `rel[type=route][route~"^(${routes.join("|")})$"]${within}->.r;.r out body;way(r.r)${within};out geom;`,
    signal,
    ctx.customEndpoint,
  );
  const paths = new Map(
    elements.flatMap(({ type, id, geometry }) =>
      type === "way" && geometry
        ? [[id, geometry.map(({ lat, lon }): Position => [lon, lat])] as const]
        : [],
    ),
  );
  return elements.flatMap(({ tags, members = [] }) => {
    const line = tags && routeName(tags);
    if (!line) return [];
    return members.flatMap(({ type, ref, role }) => {
      const path = type === "way" && !/platform|stop/.test(role) && paths.get(ref);
      return path ? [{ ref: `way/${ref}`, line, path }] : [];
    });
  });
}

async function routesFromQlever(
  routes: readonly string[],
  ctx: FetchContext,
  signal: AbortSignal,
): Promise<Piece[]> {
  const rows = await askQlever(
    `SELECT DISTINCT ?s ?route ?ref ?name ?wkt WHERE { VALUES ?route { ${routes.map((r) => `"${r}"`).join(" ")} } ?s osmkey:type "route" ; osmkey:route ?route . ${touching(areaWkt(ctx.playArea, FOR_PLACES))}
OPTIONAL { ?s osmkey:ref ?ref } OPTIONAL { ?s osmkey:name ?name } }`,
    signal,
  );
  return rows.flatMap(({ route = "", ref = "", name = "", wkt = "" }) => {
    const line = routeName({ route, ref, name });
    // Stops and tracks in one collection, each track as it is mapped.
    return (line ? (wkt.match(/LINESTRING\([^()]*\)/g) ?? []) : []).flatMap((track): Piece[] => {
      const shape = parseWktGeometry(track);
      return shape?.type === "LineString" ? [{ ref: track, line, path: shape.coordinates }] : [];
    });
  });
}

const pathsOf = (geometry: LineStringGeometry | MultiLineStringGeometry) =>
  geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;

/** One item per line, cut to the play area and simplified. */
export function assembleLines(
  pieces: readonly Piece[],
  { playArea }: Pick<FetchContext, "playArea">,
  toleranceMeters: number,
): Place[] {
  // The play area's outline is simplified, so a border running along it strays a little outside.
  const mask = buildPlayAreaMask(playArea, Math.max(100, sideOf(playArea) / 700) / 1000);
  const lines = new Map<string, Position[][]>();
  for (const { line, path } of pieces) {
    const inside =
      path.length > 1 && cropLineToPlayAreaMask({ type: "LineString", coordinates: path }, mask);
    if (inside) lines.set(line, [...(lines.get(line) ?? []), ...pathsOf(inside)]);
  }
  const items = [...lines].map(
    ([name, paths]): Place => ({
      uid: `line-${name}`,
      ref: `line/${name}`,
      name,
      geometry:
        paths.length === 1
          ? { type: "LineString", coordinates: paths[0] }
          : { type: "MultiLineString", coordinates: paths },
      enabled: true,
    }),
  );
  return simplifyLineLayerTopology(items, toleranceMeters).items.sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true }),
  );
}

/** Lines found by a tag filter, all as one called `as` or by their own names; or transit lines. */
export const loadLines = (
  which: { filter: string; as?: string } | { routes: readonly string[] },
): ShapeSource => ({
  load: async (ctx, toleranceMeters = defaultTolerance(ctx.playArea)) => {
    if ("routes" in which) {
      return assembleLines(await askRoutes(which.routes, ctx), ctx, toleranceMeters);
    }
    const { filter, as } = which;
    const pieces = await askWays(filter, ctx);
    return assembleLines(
      as ? pieces.map((p) => ({ ...p, line: as })) : pieces.filter((p) => p.line),
      ctx,
      toleranceMeters,
    );
  },
});

const FLOWING = /river|stream|canal|wastewater|ditch|drain/;
const SMALLEST_WATER_M2 = 20_000;
/** Of the play area: a pond in a city is nothing in a country. */
const SMALLEST_WATER_SHARE = 2e-5;

interface Water {
  ref: string;
  name: string;
  /** What kind of water: "lake", "river". */
  water: string;
  shape: GeoJsonGeometry | null;
}

/** Named lakes and ponds as shapes, as the distance to one is that to its shore. */
export async function loadWater(
  ctx: FetchContext,
  toleranceMeters = defaultTolerance(ctx.playArea),
): Promise<Place[]> {
  const { playArea, englishNames, signal } = ctx;
  const mask = buildPlayAreaMask(playArea);
  const smallest = Math.max(SMALLEST_WATER_M2, sideOf(playArea) ** 2 * SMALLEST_WATER_SHARE);
  const fromQlever = async (s: AbortSignal): Promise<Water[]> => {
    const rows = await askQlever(
      `SELECT DISTINCT ?s ?name ?name_en ?water ?wkt WHERE { ?s osmkey:natural "water" ; osmkey:name ?name ; rdf:area ?area . FILTER(?area >= ${Math.round(smallest)}) ${touching(areaWkt(playArea, 0))}
OPTIONAL { ?s osmkey:water ?water } OPTIONAL { ?s <${KEY_NAME}:en> ?name_en } }`,
      s,
    );
    return rows.map(({ s: uri, name = "", name_en: nameEn, water = "", wkt = "" }) => ({
      ref: osmRef(uri),
      name: (englishNames && nameEn) || name,
      water,
      shape: parseWktGeometry(wkt),
    }));
  };
  const fromOverpass = async (s: AbortSignal): Promise<Water[]> => {
    const elements = await askOverpassShapes(
      ["way[natural=water][name]", "rel[natural=water][name]"],
      areaBox(playArea),
      s,
      ctx.customEndpoint,
    );
    return elements
      .filter((el) => el.tags?.natural === "water" && el.tags.name)
      .map(({ type, id, tags = {}, geometry, members }) => ({
        ref: `${type}/${id}`,
        name: (englishNames && tags["name:en"]) || tags.name || "",
        water: tags.water ?? "",
        shape: shapeFromWays(members ?? [{ role: "outer", geometry }]),
      }));
  };
  const waters = isWide(playArea)
    ? await firstAnswer(fromQlever, fromOverpass, signal)
    : await firstAnswer(fromOverpass, fromQlever, signal);
  const items = new Map<string, Place>();
  for (const { ref, name, water, shape } of waters) {
    if (FLOWING.test(water) || (shape?.type !== "Polygon" && shape?.type !== "MultiPolygon")) {
      continue;
    }
    if (turf.area(shape) < smallest) continue;
    const inside = cropRegionToPlayAreaMask(shape, mask);
    const geometry = inside && simplerShore(inside, toleranceMeters);
    if (geometry) items.set(ref, { uid: `water-${ref}`, ref, name, geometry, enabled: true });
  }
  return [...items.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Lakes share no borders, so each is simplified by itself, without its small islands. */
function simplerShore(shape: Shape, toleranceMeters: number): Shape | null {
  const smallestIsland = (5 * toleranceMeters) ** 2;
  const polygons = shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
  const simpler = polygons.map((rings) =>
    rings
      .filter((r, i) => i === 0 || turf.area(turf.polygon([r])) > smallestIsland)
      .map((r) => simplifyPathMeters(r, toleranceMeters)),
  );
  // Joining them mends a shore that crosses itself now.
  const mended = polygonUnion([{ type: "MultiPolygon", coordinates: simpler }]);
  return mended && cleanPolygon(mended.geometry);
}

type Shape = PolygonGeometry | MultiPolygonGeometry;

/** The train stations among the map's stations, also those that aren't hiding zones. */
export async function loadRailStations({ stations }: FetchContext): Promise<Place[]> {
  return (await stations())
    .filter((s) => !s.unserved && s.off !== "area" && s.off !== "user" && s.modes?.some(isTrain))
    .map((s) => ({
      uid: `rail_station-${s.uid}`,
      ref: s.osmId,
      name: s.name,
      geometry: { type: "Point", coordinates: [s.lng, s.lat] },
      enabled: true,
    }));
}

const isTrain = (mode: string) => mode === "rail" || mode === "suburban";
