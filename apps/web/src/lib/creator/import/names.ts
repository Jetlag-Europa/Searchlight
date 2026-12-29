import { isMost } from "@/lib/creator/import/groups";
import { type ImportedRawFeature, SUBFOLDER } from "@/lib/creator/import/parsed";
import { decodeImportedText } from "@/lib/creator/import/text";

/**
 * Attributes that could name the features, likeliest first: text that at least
 * half of them have and that tells them apart, name-like keys before others
 * (official files use e.g. `WD26NM`, `NAMEUNIT`) and more distinct values first.
 */
function detectNameFields(features: readonly ImportedRawFeature[]): string[] {
  const values = new Map<string, string[]>();
  for (const f of features) {
    for (const [key, val] of Object.entries(f.attributes ?? {})) {
      if (key === SUBFOLDER || val === f.name || !Number.isNaN(Number(val))) continue;
      const list = values.get(key) ?? [];
      list.push(val);
      values.set(key, list);
    }
  }
  const nameLike = (key: string) => Number(/name|naam|nom|nm$|title|station|stop|label/i.test(key));
  return [...values]
    .map(([key, list]) => ({ key, count: list.length, distinct: new Set(list).size }))
    .filter((v) => v.count * 2 >= features.length && (v.distinct > 1 || features.length === 1))
    .sort((a, b) => nameLike(b.key) - nameLike(a.key) || b.distinct - a.distinct)
    .map((v) => v.key);
}

/** "Placemark 3" and the like, which tools put where nobody gave a name. */
const PLACEHOLDER =
  /^(unnamed|untitled|(new |unnamed |untitled )?(placemark|point|pin|marker|waypoint|feature|path|line|polygon|shape|ortsmarkierung|repère))?[ _-]*\d*$/i;

export const isPlaceholder = (name = "") => PLACEHOLDER.test(name.trim());

/**
 * Takes names from another field for features without one. `areSeparate`: most
 * names are such, and then equal ones don't mean parts of one thing.
 */
export function withFoundNames(features: ImportedRawFeature[]): {
  features: ImportedRawFeature[];
  areSeparate: boolean;
} {
  const unnamed = features.filter((f) => f.unnamed);
  const [field] = detectNameFields(unnamed);
  if (!field) return { features, areSeparate: false };
  return {
    features: features.map((f) => {
      const name = f.unnamed && f.attributes?.[field];
      return name ? { ...f, name, unnamed: undefined } : f;
    }),
    areSeparate: isMost(features, (f) => f.unnamed === true),
  };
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
