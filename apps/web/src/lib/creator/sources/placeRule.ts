import type { OsmPlace, PlaceRule } from "@/lib/creator/sources/types";

/** Tags of every place: its names, and whether it is open, well known and where. */
export const COMMON_TAGS = [
  "name",
  "name:en",
  "access",
  "disused",
  "abandoned",
  "branch",
  "addr:street",
  "website",
  "opening_hours",
] as const;

type CommonTag = (typeof COMMON_TAGS)[number] | "wikidata" | "wikipedia";
/** A place with the tags that were asked for. */
type Seen<Tag extends string> = Omit<OsmPlace, "tags"> & { tags: Partial<Record<Tag, string>> };
/** What every rule can look at. */
export type CommonPlace = Seen<CommonTag>;

type Asked<Key, Read extends string> = Seen<CommonTag | Read | Extract<Key, string>>;

/**
 * How to find a kind of place. Its functions can only read tags that are asked for, as
 * reading another one would find nothing: those in `tags`, in `reads` and the common ones.
 */
export const placeRule = <
  const Tags extends Record<string, readonly string[]>,
  const Read extends string = never,
>(
  rule: Omit<PlaceRule, "tags" | "reads" | "judge" | "bonus" | "twinOf" | "draftWhen"> & {
    tags: Tags;
    reads?: readonly Read[];
    judge?: (place: Asked<keyof Tags, Read>) => "yes" | "extra" | "no";
    bonus?: (place: Asked<keyof Tags, Read>) => number;
    twinOf?: (place: Asked<keyof Tags, Read>) => string | undefined;
    draftWhen?: (places: readonly Asked<keyof Tags, Read>[]) => boolean;
  },
): PlaceRule => rule;
