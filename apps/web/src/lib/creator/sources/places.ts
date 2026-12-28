import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { normalizeMatchName } from "@/lib/creator/names";
import { buildPlayAreaMask, pointInPlayAreaMask } from "@/lib/creator/osmGeometry";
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
import { Grid, metersBetween } from "@/lib/creator/sources/grid";
import { ask, firstAnswer } from "@/lib/creator/sources/net";
import type { Category, FetchContext, OsmPlace, PlaceRule } from "@/lib/creator/sources/types";
import type { Place } from "@/lib/creator/state/doc";

/** Before ranking: with both names, as which one is shown can change later. */
type FoundPlace = Omit<OsmPlace, "name" | "wikipedias"> & { name: string; nameEn?: string };

/** A category whose places are found by their tags. */
type PlaceCategory = Category & { source: PlaceRule };

export const isPlaceCategory = (category: Category): category is PlaceCategory =>
  "tags" in category.source;

// ── Asking ─────────────────────────────────────────────────────────────────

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

const WIKIDATA_URL = "https://www.wikidata.org/w/api.php";
const WIKIDATA_BATCH = 50;
const MOST_FROM_WIKIDATA = 500;

/** In how many languages Wikipedia has each Wikidata item. Only for ranking, so it may fail. */
async function askWikipedias(items: string[], signal: AbortSignal): Promise<Map<string, number>> {
  if (items.length === 0) return new Map();
  try {
    return await firstAnswer(
      (s) => wikipediasFromQlever(items, s),
      (s) => wikipediasFromWikidata(items.slice(0, MOST_FROM_WIKIDATA), s),
      signal,
    );
  } catch {
    signal.throwIfAborted();
    return new Map();
  }
}

async function wikipediasFromQlever(items: string[], signal: AbortSignal) {
  const rows = await askQlever(
    `SELECT ?item ?count WHERE { VALUES ?item { ${items.map((q) => `wd:${q}`).join(" ")} } ?item wikibase:sitelinks ?count }`,
    signal,
    { dataset: "wikidata", timeoutMs: 6000 },
  );
  return new Map(rows.map((r) => [r.item?.split("/").pop() ?? "", Number(r.count) || 0]));
}

interface WikidataPages {
  query: { pages: { title: string; pageprops?: { "wb-sitelinks"?: string } }[] };
}

/** Wikidata itself takes only 50 at a time. */
async function wikipediasFromWikidata(items: string[], signal: AbortSignal) {
  const batches: string[][] = [];
  for (let i = 0; i < items.length; i += WIKIDATA_BATCH) {
    batches.push(items.slice(i, i + WIKIDATA_BATCH));
  }
  const pages = await Promise.all(
    batches.map((batch) => {
      const params = new URLSearchParams({
        action: "query",
        prop: "pageprops",
        ppprop: "wb-sitelinks",
        titles: batch.join("|"),
        format: "json",
        formatversion: "2",
        origin: "*",
      });
      return ask(`${WIKIDATA_URL}?${params}`, {
        signal,
        timeoutMs: 6000,
        read: (text) => (JSON.parse(text) as WikidataPages).query.pages,
      });
    }),
  );
  return new Map(
    pages.flat().map((p) => [p.title, Number(p.pageprops?.["wb-sitelinks"]) || 0] as const),
  );
}

const wikidataOf = (place: { tags: Record<string, string> }) =>
  /Q\d+/.exec(place.tags.wikidata ?? "")?.[0];

// ── Judging ────────────────────────────────────────────────────────────────

const GONE =
  /\((historical|closed|demolished|defunct)\)|^(ehemalige[rs]?|former|voormalige?|ancien(ne)?) /i;

const isOpen = ({ name, tags }: OsmPlace) =>
  !/^(private|no)$/.test(tags.access ?? "") &&
  tags.disused !== "yes" &&
  tags.abandoned !== "yes" &&
  !GONE.test(name);

/** How well known a place is, then how large, then signs that it can be visited. */
const scoreOf = ({ wikipedias, tags, area }: OsmPlace): number =>
  10 * Math.log2(1 + wikipedias) +
  (tags.wikidata ? 4 : 0) +
  (tags.wikipedia ? 4 : 0) +
  Math.min(15, 5 * Math.log10(1 + area / 1000)) +
  (tags.website ? 2 : 0) +
  (tags.opening_hours ? 2 : 0);

interface Ranked extends OsmPlace {
  score: number;
  extra: boolean;
}

/** One entry per place, the best first: places are often mapped as several parts. */
function withoutTwins(places: Ranked[], sameWithinMeters: number): Ranked[] {
  const kept: Ranked[] = [];
  const known = new Map<string, Ranked[]>();
  const nearby = new Grid<Ranked>(1500);
  const isPartOf = (part: Ranked, whole: Ranked, meters: number) => {
    const reach = Math.sqrt(whole.area / Math.PI);
    return (
      meters <= 15 ||
      (!part.wikipedias && reach > 40 && meters <= 1.2 * reach && part.area < whole.area / 4)
    );
  };
  for (const p of places.toSorted((a, b) => b.score - a.score || b.area - a.area)) {
    const name = `name ${normalizeMatchName(p.name)}`;
    const item = wikidataOf(p);
    const sameName = known.get(name) ?? [];
    const sameItem = (item && known.get(item)) || [];
    const isTwin =
      sameName.some(
        (q) => metersBetween(p, q) <= Math.max(sameWithinMeters, Math.sqrt(q.area / Math.PI)),
      ) ||
      sameItem.some((q) => metersBetween(p, q) <= 2 * sameWithinMeters) ||
      nearby.near(p).some((q) => isPartOf(p, q, metersBetween(p, q)));
    if (isTwin) continue;
    kept.push(p);
    nearby.add(p, p);
    known.set(name, [...sameName, p]);
    if (item) known.set(item, [...sameItem, p]);
  }
  return kept;
}

const belongs = (place: OsmPlace, { tags, filter }: PlaceRule) =>
  filter !== undefined ||
  Object.entries(tags).some(([key, values]) => values.includes(place.tags[key]));

function placesOf({ id, source: rule }: PlaceCategory, found: readonly OsmPlace[]): Place[] {
  const ranked = found.flatMap((place): Ranked[] => {
    if (!belongs(place, rule) || !isOpen(place)) return [];
    const verdict = rule.judge?.(place) ?? "yes";
    if (verdict === "no") return [];
    const extra = verdict === "extra";
    const score = scoreOf(place) + (rule.bonus?.(place) ?? 0) - (extra ? 1000 : 0);
    return [{ ...place, score, extra }];
  });
  return withoutTwins(ranked, rule.sameWithinMeters).map((p) => ({
    uid: `${id}-${p.ref}`,
    ref: p.ref,
    name: p.name,
    geometry: { type: "Point", coordinates: [p.lng, p.lat] },
    enabled: true,
    ...(p.extra && { extra: true }),
  }));
}

// ── Together ───────────────────────────────────────────────────────────────

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function insideArea(
  found: FoundPlace[],
  area: PlayAreaFeatureCollection,
  marginKm: number,
): FoundPlace[] {
  const mask = buildPlayAreaMask(area, marginKm);
  return found.filter((p) => pointInPlayAreaMask(p.lng, p.lat, mask));
}

/** The places of all these categories with one download, by category id, the best first. */
export async function loadPlaces(
  categories: readonly PlaceCategory[],
  ctx: FetchContext,
  marginKm = 0,
): Promise<Map<string, Place[]>> {
  const rules = categories.map((c) => c.source);
  const area = buildPlayAreaMask(ctx.playArea, marginKm);
  const found = await firstAnswer(
    async (signal) =>
      fromOverpass(
        await askOverpass(overpassQuery(rules, areaBox(area)), signal, ctx.customEndpoint),
      ),
    async (signal) =>
      fromSparql(await askQlever(sparqlQuery(rules, areaWkt(area, FOR_PLACES)), signal)),
    ctx.signal,
  );
  const inside = insideArea(found, ctx.playArea, marginKm);
  // The likely known ones first, as not all may be looked up.
  const chance = (p: FoundPlace) =>
    scoreOf({ ...p, wikipedias: 0 }) + (parseFloat(p.tags.ele) || 0) / 400;
  const items = new Set(
    inside.toSorted((a, b) => chance(b) - chance(a)).flatMap((p) => wikidataOf(p) ?? []),
  );
  const wikipedias = await askWikipedias([...items], ctx.signal);
  const places = inside.map(
    ({ nameEn, ...p }): OsmPlace => ({
      ...p,
      name: ((ctx.englishNames && nameEn) || p.name).split(";")[0].trim(),
      lng: round6(p.lng),
      lat: round6(p.lat),
      wikipedias: wikipedias.get(wikidataOf(p) ?? "") ?? 0,
    }),
  );
  return new Map(categories.map((c) => [c.id, placesOf(c, places)]));
}
