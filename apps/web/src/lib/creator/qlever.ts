import type { GeoJsonGeometry, Position } from "@searchlight/shared";

import { round6 } from "@/lib/creator/geometry/positions";
import { parseSimpleOsmFilter } from "@/lib/creator/overpass";
import { ask, SourceError } from "@/lib/creator/sources/net";

const QLEVER_URL = "https://qlever.dev/api";
const OSM_KEY_PREFIX = "https://www.openstreetmap.org/wiki/Key:";

const PREFIXES = `PREFIX osmkey: <${OSM_KEY_PREFIX}>
PREFIX osm: <https://www.openstreetmap.org/>
PREFIX osmrel: <https://www.openstreetmap.org/relation/>
PREFIX osmtag: <https://osm2rdf.cs.uni-freiburg.de/rdf/key#>
PREFIX rdf: <https://osm2rdf.cs.uni-freiburg.de/rdf#>
PREFIX geo: <http://www.opengis.net/ont/geosparql#>
PREFIX geof: <http://www.opengis.net/def/function/geosparql/>
PREFIX wd: <http://www.wikidata.org/entity/>
PREFIX wikibase: <http://wikiba.se/ontology#>
`;

/** One row of an answer: the values by variable name, without quotes and types. */
export type SparqlRow = Record<string, string | undefined>;

const UNESCAPED: Record<string, string> = { n: "\n", r: "\r", t: "\t" };

function parseTsv(text: string): SparqlRow[] {
  const [head, ...lines] = text.split("\n");
  if (!head.startsWith("?")) throw new SourceError(`QLever: ${text.slice(0, 200)}`);
  const columns = head.split("\t").map((c) => c.slice(1));
  return lines.filter(Boolean).map((line) => {
    const row: SparqlRow = {};
    line.split("\t").forEach((raw, i) => {
      const literal = /^"(.*)"(?:\^\^\S+|@[\w-]+)?$/.exec(raw);
      if (literal) row[columns[i]] = literal[1].replace(/\\(.)/g, (_, c) => UNESCAPED[c] ?? c);
      else if (raw) row[columns[i]] = raw.replace(/^<|>$/g, "");
    });
    return row;
  });
}

/** Asks QLever, which answers from a copy of the whole of OpenStreetMap (or Wikidata). */
export const askQlever = (
  query: string,
  signal: AbortSignal,
  { dataset = "osm-planet", timeoutMs }: { dataset?: string; timeoutMs?: number } = {},
): Promise<SparqlRow[]> =>
  ask(`${QLEVER_URL}/${dataset}`, {
    form: { query: PREFIXES + query },
    accept: "text/tab-separated-values",
    signal,
    timeoutMs,
    read: parseTsv,
  });

/** "relation/123" from an item's address. */
export const osmRef = (uri = "") => /(?:node|way|relation)\/\d+$/.exec(uri)?.[0] ?? uri;

/** Keeps `?s` whose shape, bound to `?wkt`, touches the area. */
export const touching = (areaWkt: string) =>
  `?s geo:hasGeometry/geo:asWKT ?wkt . FILTER(geof:sfIntersects(?wkt, "${areaWkt}"^^geo:wktLiteral))`;

const tagVariable = (key: string) => `tag_${key.replace(/\W/g, "_")}`;

/** Asks for these tags of `subject`, whichever it has. `tagsOf` reads them from a row. */
export const optionalTags = (keys: readonly string[], subject = "?s") => ({
  variables: keys.map((key) => `?${tagVariable(key)}`).join(" "),
  patterns: keys
    .map((key) => `OPTIONAL { ${subject} ${osmKeyIri(key)} ?${tagVariable(key)} }`)
    .join("\n"),
});

export const tagsOf = <Key extends string>(
  row: SparqlRow,
  keys: readonly Key[],
): Partial<Record<Key, string>> =>
  Object.fromEntries(
    keys.flatMap((key) => {
      const value = row[tagVariable(key)];
      return value ? [[key, value]] : [];
    }),
  ) as Partial<Record<Key, string>>;

function escapeSparqlString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r");
}

function isSafeOsmKey(key: string): boolean {
  return key.length > 0 && !/[\s<>"{}|^`\\]/.test(key);
}

export function osmKeyIri(key: string): string {
  return `<${OSM_KEY_PREFIX}${key}>`;
}

function sparqlTagLiteral(key: string, value: string): string {
  // osm2rdf stores integer-typed tags like `admin_level` as numeric literals.
  if (key === "admin_level" && /^\d+$/.test(value)) {
    return String(Number(value));
  }
  return `"${escapeSparqlString(value)}"`;
}

/**
 * Converts a simple Overpass bracket filter chain such as
 * `["aeroway"="aerodrome"]["iata"]` into QLever `osm2rdf` SPARQL triple
 * patterns on `?s`. Returns `null` if any clause cannot be represented safely.
 */
export function osmFilterToSparqlPatterns(osmFilter: string): string | null {
  const predicates = parseSimpleOsmFilter(osmFilter);
  if (!predicates || predicates.length === 0) return null;

  const lines: string[] = [];
  for (let i = 0; i < predicates.length; i++) {
    const p = predicates[i];
    if (!isSafeOsmKey(p.key)) return null;
    const pred = osmKeyIri(p.key);
    switch (p.kind) {
      case "exists":
        lines.push(`  ?s ${pred} ?_ex${i} .`);
        break;
      case "not-exists":
        lines.push(`  FILTER NOT EXISTS { ?s ${pred} ?_nex${i} . }`);
        break;
      case "eq": {
        lines.push(`  ?s ${pred} ${sparqlTagLiteral(p.key, p.value)} .`);
        break;
      }
      case "neq": {
        lines.push(`  FILTER NOT EXISTS { ?s ${pred} ${sparqlTagLiteral(p.key, p.value)} . }`);
        break;
      }
      case "regex": {
        const escaped = escapeSparqlString(p.pattern);
        if (p.negate) {
          lines.push(
            `  FILTER NOT EXISTS { ?s ${pred} ?_rx${i} . FILTER(REGEX(STR(?_rx${i}), "${escaped}")) }`,
          );
        } else {
          lines.push(`  ?s ${pred} ?_rx${i} . FILTER(REGEX(STR(?_rx${i}), "${escaped}"))`);
        }
        break;
      }
    }
  }
  return lines.join("\n");
}

// ── WKT ─────────────────────────────────────────────────────────────────────

function parseCoordinateSequence(text: string): Position[] {
  const out: Position[] = [];
  const parts = text.split(",");
  for (const part of parts) {
    const tokens = part.trim().split(/\s+/);
    if (tokens.length < 2) continue;
    const lng = Number(tokens[0]);
    const lat = Number(tokens[1]);
    if (!Number.isFinite(lng) || !Number.isFinite(lat)) continue;
    if (Math.abs(lng) > 180 || Math.abs(lat) > 90) continue;
    const pos: Position = [round6(lng), round6(lat)];
    const last = out[out.length - 1];
    if (!last || last[0] !== pos[0] || last[1] !== pos[1]) {
      out.push(pos);
    }
  }
  return out;
}

function closeRing(coords: Position[]): Position[] | null {
  if (coords.length < 3) return null;
  const first = coords[0];
  const last = coords[coords.length - 1];
  const ring =
    first[0] === last[0] && first[1] === last[1]
      ? coords
      : [...coords, [first[0], first[1]] as Position];
  return ring.length >= 4 ? ring : null;
}

function splitTopLevelGroups(content: string): string[] {
  const groups: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (ch === "(") {
      if (depth === 0) start = i + 1;
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0 && start >= 0) {
        groups.push(content.slice(start, i));
        start = -1;
      }
    }
  }
  return groups;
}

function extractOuterParens(wkt: string): string | null {
  const open = wkt.indexOf("(");
  const close = wkt.lastIndexOf(")");
  if (open < 0 || close <= open) return null;
  return wkt.slice(open + 1, close).trim();
}

export function parseWktPoint(wkt: string): [number, number] | null {
  const match =
    /^\s*POINT\s*\(\s*([-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)\s+([-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/i.exec(
      wkt,
    );
  if (!match) return null;
  const lng = Number(match[1]);
  const lat = Number(match[2]);
  if (!Number.isFinite(lng) || !Number.isFinite(lat)) return null;
  if (Math.abs(lng) > 180 || Math.abs(lat) > 90) return null;
  return [round6(lng), round6(lat)];
}

export function parseWktGeometry(wkt: string): GeoJsonGeometry | null {
  const trimmed = wkt.trim();
  const typeMatch = /^([A-Z]+)\b/i.exec(trimmed);
  if (!typeMatch) return null;
  const type = typeMatch[1].toUpperCase();

  if (type === "POINT") {
    const pt = parseWktPoint(trimmed);
    return pt ? { type: "Point", coordinates: pt } : null;
  }

  const body = extractOuterParens(trimmed);
  if (!body) return null;

  if (type === "LINESTRING") {
    const coords = parseCoordinateSequence(body);
    return coords.length >= 2 ? { type: "LineString", coordinates: coords } : null;
  }

  if (type === "MULTILINESTRING") {
    const lines = splitTopLevelGroups(body)
      .map(parseCoordinateSequence)
      .filter((l) => l.length >= 2);
    if (lines.length === 0) return null;
    return lines.length === 1
      ? { type: "LineString", coordinates: lines[0] }
      : { type: "MultiLineString", coordinates: lines };
  }

  if (type === "POLYGON") {
    const rings = splitTopLevelGroups(body)
      .map((g) => closeRing(parseCoordinateSequence(g)))
      .filter((r): r is Position[] => r !== null);
    return rings.length > 0 ? { type: "Polygon", coordinates: rings } : null;
  }

  if (type === "MULTIPOLYGON") {
    const polys = splitTopLevelGroups(body)
      .map((polyStr) =>
        splitTopLevelGroups(polyStr)
          .map((g) => closeRing(parseCoordinateSequence(g)))
          .filter((r): r is Position[] => r !== null),
      )
      .filter((rings) => rings.length > 0);
    if (polys.length === 0) return null;
    return polys.length === 1
      ? { type: "Polygon", coordinates: polys[0] }
      : { type: "MultiPolygon", coordinates: polys };
  }

  return null;
}
