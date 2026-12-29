import type {
  MultiPolygonGeometry,
  PlayAreaFeatureCollection,
  PolygonGeometry,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { shapeFromWays } from "@/lib/creator/geometry/rings";
import { askOverpass, overpassBox } from "@/lib/creator/overpass";
import { askQlever, osmRef, parseWktGeometry, touching } from "@/lib/creator/qlever";
import {
  areaBox,
  type AreaQuery,
  areaWkt,
  FOR_REGIONS,
  isWide,
} from "@/lib/creator/sources/areaShape";
import { firstAnswer } from "@/lib/creator/sources/net";
import { fromParts } from "@/lib/creator/sources/parts";
import { townLevel } from "@/lib/creator/sources/regionNames";
import { mapInSlices } from "@/lib/creator/sources/slices";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

export type Shape = PolygonGeometry | MultiPolygonGeometry;

/** A region with its whole outline, also where it leaves the play area. */
export interface Region {
  ref: string;
  name: string;
  nameEn?: string;
  /** Used instead when another one on the map has the same name. */
  longName?: string;
  /** Its admin level. */
  level?: number;
  shape: Shape;
}

/** What is known about a region without downloading its outline. */
export interface ListedRegion {
  ref: string;
  level: number;
  /** Square meters. */
  area: number;
  /** "CH-ZH" */
  iso?: string;
  /** What it calls itself: "Kreis", "metropolitan_district". */
  type?: string;
}

/**
 * Which regions: an admin level ("9"), a kind of place ("suburb"), UK wards ("ward") or
 * towns also where a large one is more than a municipality ("towns:8", with their usual
 * level). It follows "regions:" in a source key.
 */
export type RegionSetId = string;

/** The admin regions of all levels in an area. */
export const listRegions = (
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<ListedRegion[]> =>
  fromParts(
    playArea,
    (part) => listPart(part, signal),
    (region) => region.ref,
  );

async function listPart(
  playArea: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<ListedRegion[]> {
  const fromQlever = async (s: AbortSignal): Promise<ListedRegion[]> => {
    const rows = await askQlever(
      `SELECT DISTINCT ?s ?level ?area ?iso ?border_type ?designation ?prefix WHERE {
?s a osm:relation ; osmkey:boundary "administrative" ; osmkey:admin_level ?level ; osmkey:name ?name ; rdf:area ?area . ${touching(areaWkt(playArea, FOR_REGIONS))}
OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:ISO3166-2> ?iso } OPTIONAL { ?s osmkey:border_type ?border_type }
OPTIONAL { ?s osmkey:designation ?designation } OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:name:prefix> ?prefix } }`,
      s,
    );
    return rows.map((r) => ({
      ref: osmRef(r.s),
      level: Number(r.level),
      area: Number(r.area),
      iso: r.iso,
      type: r.prefix ?? r.border_type ?? r.designation,
    }));
  };
  const fromOverpass = async (s: AbortSignal): Promise<ListedRegion[]> => {
    const [west, south, east, north] = areaBox(playArea);
    const box = overpassBox([west, south, east, north]);
    const admin = "[boundary=administrative][admin_level][name]";
    const elements = await askOverpass(
      `is_in(${(south + north) / 2},${(west + east) / 2})->.around;(rel${admin}(${box});rel(pivot.around)${admin};);out tags bb;`,
      s,
    );
    return elements.map(({ id, tags = {}, bounds: b }) => ({
      ref: `relation/${id}`,
      level: Number(tags.admin_level),
      area: b ? turf.area(turf.bboxPolygon([b.minlon, b.minlat, b.maxlon, b.maxlat])) * 0.6 : 0,
      iso: tags["ISO3166-2"],
      type: tags["name:prefix"] ?? tags.border_type ?? tags.designation,
    }));
  };
  return isWide(playArea)
    ? firstAnswer(fromQlever, fromOverpass, signal)
    : firstAnswer(fromOverpass, fromQlever, signal);
}

export const TOWNS = "towns:";
/** All towns in a country with towns at this admin level. */
export const townSet = (country: string | undefined): RegionSetId => TOWNS + townLevel(country);

/** A set, or some regions by themselves. */
type Which = RegionSetId | { refs: string[] };

/** How to select regions with each service. */
function selectorsOf(which: Which): { sparql: string; ql: string[] } {
  if (typeof which !== "string") {
    const ids = which.refs.map((ref) => ref.split("/")[1]);
    return {
      sparql: `VALUES ?s { ${ids.map((id) => `osmrel:${id}`).join(" ")} }`,
      ql: [`(id:${ids.join()})`],
    };
  }
  if (!which.startsWith(TOWNS)) {
    return /^\d+$/.test(which)
      ? {
          sparql: `?s osmkey:boundary "administrative" ; osmkey:admin_level ${which} .`,
          ql: [`[boundary=administrative][admin_level=${which}]`],
        }
      : { sparql: `?s osmkey:place "${which}" .`, ql: [`[place=${which}]`] };
  }
  const level = Number(which.slice(TOWNS.length));
  return {
    sparql: `?s osmkey:boundary "administrative" ; osmkey:admin_level ?level ; rdf:area ?area . FILTER(?level >= 4 && ?level <= ${level} && ?area < ${LARGEST_TOWN_M2})`,
    ql: [`[boundary=administrative][admin_level~"^[5-${level}]$"]`],
  };
}

/** Cape Town has 2,461 km². */
const LARGEST_TOWN_M2 = 3e9;

/**
 * Towns among regions of their level and above: a county made of towns is none, but Munich
 * is a district and Berlin a state of its own.
 */
async function onlyTowns(regions: Region[], signal: AbortSignal): Promise<Region[]> {
  const towns: { region: Region; inside: Position }[] = [];
  const finestFirst = regions.toSorted((a, b) => (b.level ?? 0) - (a.level ?? 0));
  await mapInSlices(finestFirst, signal, (region) => {
    if (towns.some((town) => pointInArea(town.inside, region.shape))) return;
    const inside = turf.pointOnFeature(region.shape).geometry.coordinates as Position;
    towns.push({ region, inside });
  });
  return towns.map((town) => town.region);
}

/** The regions touching an area, with their outlines. */
export async function askRegions(
  which: Which,
  query: AreaQuery,
  signal: AbortSignal,
): Promise<Region[]> {
  const regions = await askWhich(which, query, signal);
  return typeof which === "string" && which.startsWith(TOWNS)
    ? onlyTowns(regions, signal)
    : regions;
}

function askWhich(which: Which, { wkt, box }: AreaQuery, signal: AbortSignal): Promise<Region[]> {
  const { sparql, ql } = selectorsOf(which);
  return firstAnswer(
    async (s) => {
      const rows = await askQlever(
        `SELECT DISTINCT ?s ?name ?name_en ?level ?wkt WHERE { ${sparql} ?s a osm:relation ; osmkey:name ?name . ${touching(wkt)}
OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:name:en> ?name_en } }`,
        s,
      );
      const regions = new Map<string, Region>();
      await mapInSlices(rows, s, ({ s: uri, name, name_en: nameEn, level, wkt: text }) => {
        const shape = parseWktGeometry(text ?? "");
        if (!name || (shape?.type !== "Polygon" && shape?.type !== "MultiPolygon")) return;
        const ref = osmRef(uri);
        regions.set(ref, { ref, name, nameEn, level: Number(level), shape });
      });
      return [...regions.values()];
    },
    async (s) => {
      const [west, south, east, north] = box;
      const within = overpassBox(box);
      // Those with a border in the box, and those the box lies entirely within.
      const elements = await askOverpass(
        `is_in(${(south + north) / 2},${(west + east) / 2})->.around;(${ql.map((q) => `rel${q}[name](${within});rel(pivot.around)${q}[name];`).join("")});out geom;`,
        s,
      );
      return elements.flatMap((el): Region[] => {
        const shape = shapeFromWays(el.members ?? []);
        const name = el.tags?.name;
        if (!shape || !name) return [];
        return [
          {
            ref: `relation/${el.id}`,
            name,
            nameEn: el.tags?.["name:en"],
            level: Number(el.tags?.admin_level),
            shape,
          },
        ];
      });
    },
    signal,
  );
}
