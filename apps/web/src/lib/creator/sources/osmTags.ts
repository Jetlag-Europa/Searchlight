import { osmKeyIri } from "@/lib/creator/qlever";

/** Values to look for, by key. One list for both services, so that they find the same. */
export type TagValues = Record<string, readonly string[]>;

const quoted = (text: string) => (/^\w+$/.test(text) ? text : JSON.stringify(text));
const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]]/g, "\\\\$&");

/** For Overpass: `[amenity=library]`, `[railway~"^(station|halt)$"]`. */
export const overpassFilters = (tags: TagValues): string[] =>
  Object.entries(tags).map(([key, values]) =>
    values.length === 1
      ? `[${quoted(key)}=${quoted(values[0])}]`
      : `[${quoted(key)}~"^(${values.map(escaped).join("|")})$"]`,
  );

/** For QLever: groups to join with UNION that say what `?s` is, in `?key` and `?value`. */
export const sparqlFilters = (tags: TagValues): string[] =>
  Object.entries(tags).map(([key, values]) => {
    const list = values.map((v) => JSON.stringify(v)).join(" ");
    return `{ VALUES ?value { ${list} } ?s ${osmKeyIri(key)} ?value . BIND("${key}" AS ?key) }`;
  });
