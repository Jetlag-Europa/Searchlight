import type {
  LineStringGeometry,
  MultiLineStringGeometry,
  PlayAreaFeatureCollection,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { cropLineToPlayAreaMask } from "@/lib/creator/geometry/crop";
import { buildPlayAreaMask } from "@/lib/creator/geometry/mask";
import { simplifyLineLayerTopology } from "@/lib/creator/geometry/simplifyLines";
import {
  askOverpass,
  askOverpassShapes,
  matchesFilter,
  overpassBox,
  parseSimpleOsmFilter,
} from "@/lib/creator/overpass";
import {
  askQlever,
  osmFilterToSparqlPatterns,
  osmRef,
  parseWktGeometry,
  touching,
} from "@/lib/creator/qlever";
import {
  areaBox,
  type AreaQuery,
  areaQuery,
  areaWkt,
  defaultTolerance,
  FOR_PLACES,
  sideOf,
} from "@/lib/creator/sources/areaShape";
import { distinctNames } from "@/lib/creator/sources/distinctNames";
import { firstAnswer } from "@/lib/creator/sources/net";
import { fromParts } from "@/lib/creator/sources/parts";
import { mapInSlices } from "@/lib/creator/sources/slices";
import { loadStations } from "@/lib/creator/sources/stations";
import type { FetchContext, LineRule, RouteRule } from "@/lib/creator/sources/types";
import { type Place, railPlaceOf } from "@/lib/creator/state/doc";

/** A piece of a line, as mapped. */
interface Piece {
  ref: string;
  /** The line it belongs to, such as "Limmat" or "U6". */
  line: string;
  path: Position[];
}

const KEY_NAME = "https://www.openstreetmap.org/wiki/Key:name";

type AskContext = Pick<FetchContext, "englishNames" | "signal">;

/** All ways with these tags that touch an area, named after themselves. */
export function askWays(
  filter: string,
  { box, wkt }: AreaQuery,
  ctx: AskContext,
): Promise<Piece[]> {
  return firstAnswer(
    async (signal) => {
      const elements = await askOverpassShapes([`way${filter}`], box, signal);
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
        `SELECT DISTINCT ?s ?name ?name_en ?wkt WHERE { ${osmFilterToSparqlPatterns(filter)} ?s a osm:way . ${touching(wkt)}
OPTIONAL { ?s osmkey:name ?name } OPTIONAL { ?s <${KEY_NAME}:en> ?name_en } }`,
        signal,
      );
      return rows.flatMap(({ s, name, name_en: nameEn, wkt = "" }): Piece[] => {
        const shape = parseWktGeometry(wkt);
        // Closed ways come as polygons.
        const path = shape?.type === "Polygon" ? shape.coordinates[0] : shape?.coordinates;
        if (shape?.type !== "Polygon" && shape?.type !== "LineString") return [];
        const line = (ctx.englishNames && nameEn) || name || "";
        return [{ ref: osmRef(s), line, path: path as Position[] }];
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
const askRoutes = (routes: readonly string[], { playArea, signal }: FetchContext) =>
  fromParts(
    playArea,
    (part) =>
      firstAnswer(
        (s) => routesFromOverpass(routes, part, s),
        (s) => routesFromQlever(routes, part, s),
        signal,
      ),
    (piece) => `${piece.line} ${piece.ref}`,
  );

async function routesFromOverpass(
  routes: readonly string[],
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<Piece[]> {
  const within = `(${overpassBox(areaBox(area))})`;
  const elements = await askOverpass(
    `rel[type=route][route~"^(${routes.join("|")})$"]${within}->.r;.r out body;way(r.r)${within};out geom;`,
    signal,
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
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<Piece[]> {
  const rows = await askQlever(
    `SELECT DISTINCT ?s ?route ?ref ?name ?wkt WHERE { VALUES ?route { ${routes.map((r) => `"${r}"`).join(" ")} } ?s osmkey:type "route" ; osmkey:route ?route . ${touching(areaWkt(area, FOR_PLACES))}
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

/** A border, coast or railway has to reach across at least a tenth of the area. */
const LEAST_OF_SIDE = 10;

type Line = LineStringGeometry | MultiLineStringGeometry;

const pathsOf = (geometry: Line) =>
  geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;

/** One item per line, cut to the play area and simplified. */
export async function assembleLines(
  pieces: readonly Piece[],
  { playArea, signal }: Pick<FetchContext, "playArea" | "signal">,
  toleranceMeters: number,
): Promise<Place[]> {
  // The play area's outline is simplified, so a border running along it strays a little outside.
  const mask = buildPlayAreaMask(playArea, Math.max(100, sideOf(playArea) / 700) / 1000);
  const lines = new Map<string, Position[][]>();
  await mapInSlices(pieces, signal, ({ line, path }) => {
    const inside =
      path.length > 1 && cropLineToPlayAreaMask({ type: "LineString", coordinates: path }, mask);
    if (inside) lines.set(line, [...(lines.get(line) ?? []), ...pathsOf(inside)]);
  });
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

/** The lines in the play area, cut to it. */
export async function loadLines(
  rule: LineRule | RouteRule,
  ctx: FetchContext,
  toleranceMeters = defaultTolerance(ctx.playArea),
): Promise<Place[]> {
  if ("routes" in rule) {
    return assembleLines(await askRoutes(rule.routes, ctx), ctx, toleranceMeters);
  }
  const { ways, as } = rule;
  const pieces = await fromParts(
    ctx.playArea,
    (part) => askWays(ways, areaQuery(part, FOR_PLACES), ctx),
    (piece) => piece.ref,
  );
  if (!as)
    return assembleLines(
      pieces.filter((p) => p.line),
      ctx,
      toleranceMeters,
    );
  const lines = await assembleLines(
    pieces.map((p) => ({ ...p, line: as })),
    ctx,
    toleranceMeters,
  );
  // Nobody finds the 2 km of a railway that end up in a corner of the map.
  const least = sideOf(ctx.playArea) / LEAST_OF_SIDE;
  return lines.filter(({ geometry }) => {
    // Not its length, as a railway has several tracks.
    const [west, south, east, north] = turf.bbox(geometry as Line);
    return turf.distance([west, south], [east, north], { units: "meters" }) >= least;
  });
}

/** The train stations among the map's stations, also those that aren't hiding zones. */
export async function loadRailStations(ctx: FetchContext): Promise<Place[]> {
  const onMap = await ctx.stations();
  // Those of a game or a list were chosen as zones; the nearest train station may be another one.
  const isChosen = onMap.length > 0 && onMap.every((s) => s.custom);
  const all = isChosen ? await loadStations(ctx, false) : onMap;
  const stations = all.filter((s) => !s.unserved && s.off !== "area");
  const trains = stations.filter((s) => !s.removed && s.modes?.some(isTrain));
  const names = distinctNames(
    trains.map((s) => ({ ...s, tags: {} })),
    stations,
  );
  return trains.map((s, i) => ({
    uid: railPlaceOf(s.uid),
    ref: s.osmId,
    name: names[i],
    geometry: { type: "Point", coordinates: [s.lng, s.lat] },
    enabled: true,
  }));
}

const isTrain = (mode: string) => mode === "rail" || mode === "suburban";
