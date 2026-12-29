import { parseSimpleOsmFilter } from "@/lib/creator/overpass";
import type { PlaceRule } from "@/lib/creator/sources/types";

const SAME_WITHIN_METERS = 100;

/** Tags whose value says what a place is. */
const KIND_TAGS = [
  "amenity",
  "shop",
  "leisure",
  "tourism",
  "historic",
  "natural",
  "man_made",
  "sport",
  "craft",
  "office",
  "building",
  "railway",
  "aeroway",
  "club",
];

/** "swimming pool" as "Swimming Pool", but "IKEA" and "McDonald's" as typed. */
const capitalized = (text: string) =>
  /\p{Lu}/u.test(text) ? text : text.replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());

function singulars(word: string): string[] {
  const forms = [word];
  if (word.endsWith("ies")) forms.push(`${word.slice(0, -3)}y`);
  if (word.endsWith("es")) forms.push(word.slice(0, -2));
  if (word.endsWith("s")) forms.push(word.slice(0, -1));
  return forms;
}

/** How to find "bakery", "Swimming pools" or "IKEA", or what a tag filter says; null when it can't be read. */
export function customRule(text: string): { name: string; rule: PlaceRule } | null {
  const typed = text.trim();
  if (typed.startsWith("[")) {
    const last = parseSimpleOsmFilter(typed)?.findLast((p) => p.kind === "eq");
    if (!parseSimpleOsmFilter(typed)) return null;
    return {
      name: last?.kind === "eq" ? capitalized(last.value.replace(/_/g, " ")) : "Place",
      rule: { tags: {}, filter: typed, sameWithinMeters: SAME_WITHIN_METERS },
    };
  }
  // Letters and what names have between them: it becomes part of a query.
  if (!/^[\p{L}\p{N}][\p{L}\p{N} '&.-]*$/u.test(typed)) return null;
  const values = singulars(typed.toLowerCase().replace(/\s+/g, "_"));
  const brands = [typed, typed.toUpperCase(), capitalized(typed)];
  return {
    name: capitalized(typed),
    rule: {
      tags: {
        ...Object.fromEntries(KIND_TAGS.map((key) => [key, values])),
        brand: [...new Set(brands)],
      },
      sameWithinMeters: SAME_WITHIN_METERS,
    },
  };
}
