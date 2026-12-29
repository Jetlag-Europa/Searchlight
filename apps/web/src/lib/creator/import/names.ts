import type { ImportedRawFeature } from "@/lib/creator/import/parsed";
import { decodeImportedText } from "@/lib/creator/import/text";

/**
 * Attributes that could name the features, likeliest first: text that at least
 * half of them have and that tells them apart, name-like keys before others
 * (official files use e.g. `WD26NM`, `NAMEUNIT`) and more distinct values first.
 */
export function detectNameFields(features: readonly ImportedRawFeature[]): string[] {
  const values = new Map<string, string[]>();
  for (const f of features) {
    for (const [key, val] of Object.entries(f.attributes ?? {})) {
      if (val === f.name || !Number.isNaN(Number(val))) continue;
      const list = values.get(key) ?? [];
      list.push(val);
      values.set(key, list);
    }
  }
  const nameLike = (key: string) => Number(/name|naam|nom|nm$/i.test(key));
  return [...values]
    .map(([key, list]) => ({ key, count: list.length, distinct: new Set(list).size }))
    .filter((v) => v.count * 2 >= features.length && (v.distinct > 1 || features.length === 1))
    .sort((a, b) => nameLike(b.key) - nameLike(a.key) || b.distinct - a.distinct)
    .map((v) => v.key);
}

/** Names features by an attribute; those without it keep their name. */
export function nameFeaturesBy(
  features: readonly ImportedRawFeature[],
  field: string,
): ImportedRawFeature[] {
  return features.map((f) => ({ ...f, name: f.attributes?.[field] ?? f.name }));
}

/** Folder names that mean one of the usual subjects, but not by their singular. */
const SUBJECTS: Record<string, string> = {
  golf: "Golf Course",
  movie: "Cinema",
  movies: "Cinema",
  themepark: "Theme Park",
  themeparks: "Theme Park",
};

/** "Provinces" as "Province": questions name one of them ("Same province"). */
export function suggestSingularLayerName(raw: string): string {
  const name = decodeImportedText(raw).replace(/\s+/g, " ");
  const subject = SUBJECTS[name.toLowerCase()];
  if (subject) return subject;
  // As check-game.mjs tells plurals: a plain s at the end, but not ss, us or is.
  if (!/(^|\s)[a-z]+[^\W\d_isu]s$/i.test(name)) return name;
  if (/.{2}ies$/i.test(name)) return name.replace(/ies$/i, "y");
  return name.replace(/(?<=ch|sh|x|z)es$|s$/i, "");
}

/** A folder's or value's name as a question's: "golf_courses" as "Golf Course". */
export const asQuestionName = (raw: string): string =>
  suggestSingularLayerName(raw.replace(/[_-]+/g, " ")).replace(/(^|\s)\p{Ll}/gu, (start) =>
    start.toUpperCase(),
  );
