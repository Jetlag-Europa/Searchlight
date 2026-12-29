import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { askOverpass, overpassBox, type OverpassElement } from "@/lib/creator/overpass";
import {
  askQlever,
  osmFilterToSparqlPatterns,
  osmRef,
  parseWktPoint,
  type SparqlRow,
  touching,
} from "@/lib/creator/qlever";
import { areaBox, areaWkt, FOR_PLACES } from "@/lib/creator/sources/areaShape";
import { metersBetween } from "@/lib/creator/sources/grid";
import { firstAnswer } from "@/lib/creator/sources/net";
import type { FetchContext, OsmPlace, PlaceRule } from "@/lib/creator/sources/types";

/** Before ranking: with both names, as which one is shown can change later. */
export type FoundPlace = Omit<OsmPlace, "name" | "wikipedias"> & { name: string; nameEn?: string };

type TagValues = Record<string, readonly string[]>;

function mergedTags(rules: readonly PlaceRule[]): TagValues {
  const merged: Record<string, string[]> = {};
  for (const { tags } of rules) {
    for (const [key, values] of Object.entries(tags)) {
      merged[key] = [...new Set([...(merged[key] ?? []), ...values])];
    }
  }
  return merged;
}

const literal = (value: string) => value.replace(/[.*+?^${}()|[\]]/g, "\\\\$&");

function overpassQuery(rules: readonly PlaceRule[], box: Bounds): string {
  const filters = [
    ...Object.entries(mergedTags(rules)).map(
      ([key, values]) => `["${key}"~"^(${values.map(literal).join("|")})$"]`,
    ),
    ...rules.flatMap((r) => r.filter ?? []),
  ];
  const within = overpassBox(box);
  return `(${filters.map((f) => `nwr${f}["name"](${within});`).join("")});out tags bb;`;
}

/** The box around a shape is larger than the shape, usually by about this much. */
const SHAPE_IN_BOX = 0.6;

function fromOverpass(elements: OverpassElement[]): FoundPlace[] {
  return elements.flatMap(({ type, id, tags = {}, lat, lon, bounds: b }): FoundPlace[] => {
    const lngLat = b
      ? { lng: (b.minlon + b.maxlon) / 2, lat: (b.minlat + b.maxlat) / 2 }
      : { lng: lon ?? NaN, lat: lat ?? NaN };
    if (!tags.name || !Number.isFinite(lngLat.lng)) return [];
    const area = b
      ? metersBetween({ ...lngLat, lng: b.minlon }, { ...lngLat, lng: b.maxlon }) *
        metersBetween({ ...lngLat, lat: b.minlat }, { ...lngLat, lat: b.maxlat }) *
        SHAPE_IN_BOX
      : 0;
    return [
      { ref: `${type}/${id}`, name: tags.name, nameEn: tags["name:en"], ...lngLat, tags, area },
    ];
  });
}

/** The tags rules look at besides the ones that say what a place is. */
const DETAIL_TAGS = [
  "access",
  "iata",
  "ele",
  "golf",
  "museum",
  "garden:type",
  "aerodrome:type",
  "consulate",
  "embassy",
  "healthcare",
  "emergency",
  "disused",
  "abandoned",
  "brand",
  "branch",
  "country",
  "addr:street",
  "website",
  "opening_hours",
  "zoo",
  "tourism",
];
const variable = (key: string) => `tag_${key.replace(/[^a-z]/g, "_")}`;
const keyIri = (key: string) => `<https://www.openstreetmap.org/wiki/Key:${key}>`;

function sparqlQuery(rules: readonly PlaceRule[], wkt: string): string {
  const kinds = [
    ...Object.entries(mergedTags(rules)).map(([key, values]) => {
      const list = values.map((v) => JSON.stringify(v)).join(" ");
      return `{ VALUES ?value { ${list} } ?s ${keyIri(key)} ?value . BIND("${key}" AS ?key) }`;
    }),
    ...rules.flatMap((r) => (r.filter ? `{ ${osmFilterToSparqlPatterns(r.filter)} }` : [])),
  ];
  const details = DETAIL_TAGS.map((key) => `OPTIONAL { ?s ${keyIri(key)} ?${variable(key)} }`);
  return `SELECT DISTINCT ?s ?key ?value ?name ?name_en (geof:centroid(?wkt) AS ?at) ?area ?wikidata ?wikipedia ${DETAIL_TAGS.map((k) => `?${variable(k)}`).join(" ")} WHERE {
${kinds.join("\nUNION ")}
?s osmkey:name ?name . ${touching(wkt)}
OPTIONAL { ?s ${keyIri("name:en")} ?name_en } OPTIONAL { ?s rdf:area ?area }
OPTIONAL { ?s osmtag:wikidata ?wikidata } OPTIONAL { ?s osmtag:wikipedia ?wikipedia }
${details.join("\n")} }`;
}

function fromSparql(rows: SparqlRow[]): FoundPlace[] {
  const found = new Map<string, FoundPlace>();
  for (const row of rows) {
    const ref = osmRef(row.s);
    const at = parseWktPoint(row.at ?? "");
    if (!at || !row.name) continue;
    let place = found.get(ref);
    if (!place) {
      const tags: Record<string, string> = {};
      for (const key of DETAIL_TAGS) {
        const value = row[variable(key)];
        if (value) tags[key] = value;
      }
      if (row.wikidata) tags.wikidata = row.wikidata;
      if (row.wikipedia) tags.wikipedia = row.wikipedia;
      const { name, name_en: nameEn } = row;
      place = { ref, name, nameEn, lng: at[0], lat: at[1], tags, area: Number(row.area) || 0 };
      found.set(ref, place);
    }
    if (row.key && row.value) place.tags[row.key] = row.value;
  }
  return [...found.values()];
}

/** Everything any of the rules asks for, with one download. */
export const findPlaces = (
  rules: readonly PlaceRule[],
  area: PlayAreaFeatureCollection,
  ctx: FetchContext,
): Promise<FoundPlace[]> =>
  firstAnswer(
    async (signal) =>
      fromOverpass(
        await askOverpass(overpassQuery(rules, areaBox(area)), signal, ctx.customEndpoint),
      ),
    async (signal) =>
      fromSparql(await askQlever(sparqlQuery(rules, areaWkt(area, FOR_PLACES)), signal)),
    ctx.signal,
  );
