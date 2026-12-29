import type { FeatureEnabledFor } from "@searchlight/shared";

import type { Layer } from "@/lib/creator/state/doc";

export const KINDS: readonly FeatureEnabledFor[] = ["matching", "measuring", "tentacle"];

type Subject = Pick<Layer, "family">;

/** Whether every hiding zone has one of its places or regions as an answer. */
export const splitsZones = ({ family }: Subject) => family !== "lines";

/** The question kinds to offer. With a single place only its distance tells players anything. */
export function kindsFor(
  layer: Subject & Pick<Layer, "enabledFor">,
  count: number,
): FeatureEnabledFor[] {
  const canSplit = splitsZones(layer) && count > 1;
  return KINDS.filter(
    (kind) =>
      kind === "measuring" ||
      layer.enabledFor.includes(kind) ||
      (canSplit && (kind === "matching" || layer.family === "points")),
  );
}

/** Region names stay as they are ("Kreis"), and so do names like "IKEA". */
const inSentence = ({ family, name }: Subject & Pick<Layer, "name">) =>
  family === "polygons" || name === name.toUpperCase()
    ? name
    : name.replace(/\p{Lu}(?=\p{Ll})/gu, (letter) => letter.toLowerCase());

const withArticle = (noun: string) => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

/** The question as players would ask it: "Closer to a museum?" */
export function questionText(
  kind: FeatureEnabledFor,
  layer: Subject & Pick<Layer, "name">,
): string {
  const noun = inSentence(layer);
  if (layer.family === "polygons") {
    return kind === "matching" ? `Same ${noun}?` : `Closer to ${withArticle(noun)} border?`;
  }
  if (kind === "matching") return `Same nearest ${noun}?`;
  return kind === "measuring" ? `Closer to ${withArticle(noun)}?` : `Which ${noun} is closest?`;
}
