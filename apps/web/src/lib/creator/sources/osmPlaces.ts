import type { Bounds } from "@searchlight/shared";

import { askOverpass, overpassBox, type OverpassElement } from "@/lib/creator/overpass";
import {
  askQlever,
  optionalTags,
  osmFilterToSparqlPatterns,
  osmKeyIri,
  osmRef,
  parseWktPoint,
  type SparqlRow,
  tagsOf,
  touching,
} from "@/lib/creator/qlever";
import { areaBox, areaWkt, FOR_PLACES } from "@/lib/creator/sources/areaShape";
import { type LngLat, metersBetween } from "@/lib/creator/sources/grid";
import { firstAnswer } from "@/lib/creator/sources/net";
import type { FoundPlace, PlaceRule, PlaceSource } from "@/lib/creator/sources/types";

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

type TaggedPlace = FoundPlace & { tags: Record<string, string> };

const toPlace = (
  ref: string,
  tags: Record<string, string>,
  at: LngLat,
  area: number,
): TaggedPlace => ({
  ref,
  name: tags.name,
  nameEn: tags["name:en"],
  ...at,
  area,
  wikidata: /Q\d+/.exec(tags.wikidata ?? "")?.[0],
  tags,
});

function fromOverpass(elements: OverpassElement[], rules: readonly PlaceRule[]): TaggedPlace[] {
  // It sends all tags, but the rules shouldn't see more than from QLever.
  const read = new Set([
    ...tagsRead(rules),
    ...Object.keys(mergedTags(rules)),
    "wikidata",
    "wikipedia",
  ]);
  return elements.flatMap(({ type, id, tags: all = {}, lat, lon, bounds: b }): TaggedPlace[] => {
    const tags = Object.fromEntries(Object.entries(all).filter(([key]) => read.has(key)));
    const lngLat = b
      ? { lng: (b.minlon + b.maxlon) / 2, lat: (b.minlat + b.maxlat) / 2 }
      : { lng: lon ?? NaN, lat: lat ?? NaN };
    if (!tags.name || !Number.isFinite(lngLat.lng)) return [];
    const area = b
      ? metersBetween({ ...lngLat, lng: b.minlon }, { ...lngLat, lng: b.maxlon }) *
        metersBetween({ ...lngLat, lat: b.minlat }, { ...lngLat, lat: b.maxlat }) *
        SHAPE_IN_BOX
      : 0;
    return [toPlace(`${type}/${id}`, tags, lngLat, area)];
  });
}

/** Tags of every place: its names, and whether it is open, well known and where. */
const COMMON_TAGS = [
  "name",
  "name:en",
  "access",
  "disused",
  "abandoned",
  "branch",
  "addr:street",
  "website",
  "opening_hours",
];
const tagsRead = (rules: readonly PlaceRule[]) => [
  ...new Set([...COMMON_TAGS, ...rules.flatMap((r) => r.reads ?? [])]),
];

function sparqlQuery(rules: readonly PlaceRule[], wkt: string): string {
  const kinds = [
    ...Object.entries(mergedTags(rules)).map(([key, values]) => {
      const list = values.map((v) => JSON.stringify(v)).join(" ");
      return `{ VALUES ?value { ${list} } ?s ${osmKeyIri(key)} ?value . BIND("${key}" AS ?key) }`;
    }),
    ...rules.flatMap((r) => (r.filter ? `{ ${osmFilterToSparqlPatterns(r.filter)} }` : [])),
  ];
  const { variables, patterns } = optionalTags(tagsRead(rules));
  return `SELECT DISTINCT ?s ?key ?value (geof:centroid(?wkt) AS ?at) ?area ?wikidata ?wikipedia ${variables} WHERE {
${kinds.join("\nUNION ")}
?s osmkey:name [] . ${touching(wkt)}
OPTIONAL { ?s rdf:area ?area }
OPTIONAL { ?s osmtag:wikidata ?wikidata } OPTIONAL { ?s osmtag:wikipedia ?wikipedia }
${patterns} }`;
}

function fromSparql(rows: SparqlRow[], rules: readonly PlaceRule[]): TaggedPlace[] {
  const read = tagsRead(rules);
  const found = new Map<string, TaggedPlace>();
  for (const row of rows) {
    const ref = osmRef(row.s);
    const at = parseWktPoint(row.at ?? "");
    if (!at) continue;
    let place = found.get(ref);
    if (!place) {
      const tags = tagsOf(row, read) as Record<string, string>;
      if (row.wikidata) tags.wikidata = row.wikidata;
      if (row.wikipedia) tags.wikipedia = row.wikipedia;
      place = toPlace(ref, tags, { lng: at[0], lat: at[1] }, Number(row.area) || 0);
      found.set(ref, place);
    }
    if (row.key && row.value) place.tags[row.key] = row.value;
  }
  return [...found.values()];
}

const belongs = (place: TaggedPlace, { tags, filter }: PlaceRule) =>
  // One with a filter is always asked for by itself.
  filter !== undefined ||
  Object.entries(tags).some(([key, values]) => values.includes(place.tags[key]));

export const openStreetMap: PlaceSource = {
  has: ({ source: { tags, filter } }) => filter !== undefined || Object.keys(tags).length > 0,
  find: async (categories, area, signal) => {
    const rules = categories.map((c) => c.source);
    const found = await firstAnswer(
      async (s) => fromOverpass(await askOverpass(overpassQuery(rules, areaBox(area)), s), rules),
      async (s) =>
        fromSparql(await askQlever(sparqlQuery(rules, areaWkt(area, FOR_PLACES)), s), rules),
      signal,
    );
    return new Map(categories.map((c) => [c.id, found.filter((p) => belongs(p, c.source))]));
  },
};
