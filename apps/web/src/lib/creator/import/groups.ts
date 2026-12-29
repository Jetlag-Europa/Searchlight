import type { ImportedRawFeature } from "@/lib/creator/import/parsed";

/** What a file means is told by most of its rows: a single odd one never changes the others. */
export const isMost = <T>(all: readonly T[], test: (one: T) => boolean): boolean =>
  all.filter(test).length * 2 > all.length;

/** Splits pins by how they are drawn. */
export const BY_STYLE = "(style)";
/** Splits by the first tag that says what something is, as in files made from OpenStreetMap. */
const BY_TAG = "(tag)";

const KIND_FIELDS =
  /^(type|category|kind|layer|group|class|typ|art|kategorie|cat[eé]gorie|genre|soort|folder)$/i;
const KIND_TAGS = [
  "amenity",
  "tourism",
  "leisure",
  "natural",
  "historic",
  "aeroway",
  "railway",
  "shop",
];
const MOST_GROUPS = 12;

export interface FeatureGroup {
  /** The field's value they share; empty for those without one. */
  key: string;
  features: ImportedRawFeature[];
}

function valueOf({ attributes, styleUrl }: ImportedRawFeature, field: string): string {
  if (field === BY_STYLE) return styleUrl ?? "";
  if (field !== BY_TAG) return attributes?.[field]?.trim() ?? "";
  const tag = KIND_TAGS.find((key) => attributes?.[key]);
  return tag ? attributes![tag] : "";
}

export function groupBy(features: readonly ImportedRawFeature[], field: string): FeatureGroup[] {
  const groups = new Map<string, ImportedRawFeature[]>();
  for (const feature of features) {
    const key = valueOf(feature, field);
    const list = groups.get(key);
    if (list) list.push(feature);
    else groups.set(key, [feature]);
  }
  return [...groups].map(([key, list]) => ({ key, features: list }));
}

/** The style most of them have. */
export const usualStyle = (features: readonly ImportedRawFeature[]): string | undefined =>
  groupBy(features, BY_STYLE).reduce((a, b) => (b.features.length > a.features.length ? b : a))
    .key || undefined;

/** What all things in a folder are, when a field says the same of each. */
export function sharedKind(features: readonly ImportedRawFeature[]): string | undefined {
  const field = Object.keys(features[0].attributes ?? {}).find((key) => KIND_FIELDS.test(key));
  const kind = field && valueOf(features[0], field);
  return kind && features.every((f) => valueOf(f, field) === kind) ? kind : undefined;
}

/** What tells the kinds of thing in a folder apart, when it holds several; null otherwise. */
export function kindFieldOf(
  features: readonly ImportedRawFeature[],
  withStyle: boolean,
  isSubject: (key: string) => boolean = () => false,
): string | null {
  const fields = new Set(features.flatMap((f) => Object.keys(f.attributes ?? {})));
  const candidates = [...fields].filter((key) => KIND_FIELDS.test(key));
  candidates.push(BY_TAG, ...(withStyle ? [BY_STYLE] : []));
  const isUseful = (field: string) => {
    const groups = groupBy(features, field);
    const without = groups.find((g) => !g.key)?.features.length ?? 0;
    // However many there are when each is a question's name.
    const isFew = groups.length <= MOST_GROUPS || groups.every(({ key }) => !key || isSubject(key));
    return groups.length > 1 && isFew && without * 2 < features.length;
  };
  return candidates.find(isUseful) ?? null;
}
