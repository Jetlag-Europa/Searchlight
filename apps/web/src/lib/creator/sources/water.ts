import type {
  GeoJsonGeometry,
  LineStringGeometry,
  MultiLineStringGeometry,
  PlayAreaFeatureCollection,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { shapeFromWays } from "@/lib/creator/geometry/rings";
import { askOverpassShapes } from "@/lib/creator/overpass";
import { askQlever, osmRef, parseWktGeometry, touching } from "@/lib/creator/qlever";
import {
  areaBox,
  areaWkt,
  defaultTolerance,
  isWide,
  sideOf,
} from "@/lib/creator/sources/areaShape";
import { assembleLines } from "@/lib/creator/sources/lines";
import { firstAnswer } from "@/lib/creator/sources/net";
import { fromParts } from "@/lib/creator/sources/parts";
import { PLACE_NAMES } from "@/lib/creator/sources/placeNames";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Place } from "@/lib/creator/state/doc";

const FLOWING = /river|stream|canal|wastewater|ditch|drain|moat|lock|harbour/;
const SMALLEST_M2 = 20_000;
/** Of the play area: a pond in a city is nothing in a country. */
const SMALLEST_SHARE = 2e-5;

interface Water {
  ref: string;
  name: string;
  nameEn?: string;
  /** What kind of water: "lake", "river". */
  kind: string;
  shape: GeoJsonGeometry | null;
}

async function fromQlever(
  playArea: PlayAreaFeatureCollection,
  smallest: number,
  signal: AbortSignal,
): Promise<Water[]> {
  const rows = await askQlever(
    `SELECT DISTINCT ?s ?name ?name_en ?water ?wkt WHERE { ?s osmkey:natural "water" ; osmkey:name ?name ; rdf:area ?area . FILTER(?area >= ${smallest}) ${touching(areaWkt(playArea, 0))}
OPTIONAL { ?s osmkey:water ?water } OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:name:en> ?name_en } }`,
    signal,
  );
  return rows.map(({ s, name = "", name_en: nameEn, water = "", wkt = "" }) => ({
    ref: osmRef(s),
    name,
    nameEn,
    kind: water,
    shape: parseWktGeometry(wkt),
  }));
}

async function fromOverpass(
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<Water[]> {
  const elements = await askOverpassShapes(
    ["way[natural=water][name]", "rel[natural=water][name]"],
    areaBox(playArea),
    signal,
  );
  return elements
    .filter((el) => el.tags?.natural === "water" && el.tags.name)
    .map(({ type, id, tags = {}, geometry, members }) => ({
      ref: `${type}/${id}`,
      name: tags.name,
      nameEn: tags["name:en"],
      kind: tags.water ?? "",
      shape: shapeFromWays(members ?? [{ role: "outer", geometry }]),
    }));
}

/**
 * The shores of named lakes and ponds, as the distance to one is that to its shore.
 * Lines rather than shapes: nobody can be in one. Lakes of one name are one item.
 */
export async function loadWater(
  ctx: FetchContext,
  toleranceMeters = defaultTolerance(ctx.playArea),
): Promise<Place[]> {
  const { playArea, englishNames, signal } = ctx;
  const smallest = Math.max(SMALLEST_M2, sideOf(playArea) ** 2 * SMALLEST_SHARE);
  // Asked for in the same steps, so that a slightly larger area can use the answers.
  const asked = 2 ** Math.floor(Math.log2(smallest));
  const askPart = (part: PlayAreaFeatureCollection) => {
    const qlever = (s: AbortSignal) => fromQlever(part, asked, s);
    const overpass = (s: AbortSignal) => fromOverpass(part, s);
    return isWide(playArea)
      ? firstAnswer(qlever, overpass, signal)
      : firstAnswer(overpass, qlever, signal);
  };
  const waters = await fromParts(playArea, askPart, (water) => water.ref);
  const smallestIsland = (5 * toleranceMeters) ** 2;
  const shores = waters.flatMap(({ ref, name, nameEn, kind, shape }) => {
    if (
      FLOWING.test(kind) ||
      PLACE_NAMES.water.doubtful.test(name) ||
      (shape?.type !== "Polygon" && shape?.type !== "MultiPolygon")
    ) {
      return [];
    }
    if (turf.area(shape) < smallest) return [];
    const polygons: Position[][][] =
      shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;
    return polygons.flatMap(([shore, ...islands]) =>
      [
        shore,
        ...islands.filter((i) => turf.area({ type: "Polygon", coordinates: [i] }) > smallestIsland),
      ].map((path) => ({ ref, line: (englishNames && nameEn) || name, path })),
    );
  });
  return assembleLines(shores, ctx, toleranceMeters);
}

/** Shores this long compared to the area's side are part of the landscape, not a pond in a park. */
const LEAST_SHORE = 0.5;

/** Water worth a question nobody asked for. */
export const isLakeland = (shores: readonly Place[], side: number): boolean =>
  shores.reduce((sum, { geometry }) => {
    const shore = geometry as LineStringGeometry | MultiLineStringGeometry;
    return sum + turf.length(turf.feature(shore), { units: "meters" });
  }, 0) >=
  side * LEAST_SHORE;
