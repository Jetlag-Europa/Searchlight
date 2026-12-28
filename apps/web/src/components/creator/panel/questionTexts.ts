import type { FeatureEnabledFor } from "@searchlight/shared";

import { categoryOf } from "@/lib/creator/catalogue";
import type { Layer } from "@/lib/creator/state/doc";

type Subject = Pick<Layer, "family" | "source">;

/** Areas next to each other, such as districts, rather than single shapes, such as lakes. */
const isRegions = ({ family, source }: Subject) =>
  family === "polygons" && (categoryOf(source?.key)?.kinds.includes("matching") ?? true);

/** Whether every hiding zone has one of its places or regions as an answer. */
export const splitsZones = (layer: Subject) => layer.family === "points" || isRegions(layer);

/** The question kinds to offer. With a single place only its distance tells players anything. */
export function kindsFor(
  layer: Subject & Pick<Layer, "enabledFor">,
  count: number,
): FeatureEnabledFor[] {
  const canSplit = splitsZones(layer) && count > 1;
  const kinds: FeatureEnabledFor[] =
    layer.family === "points" ? ["matching", "measuring", "tentacle"] : ["matching", "measuring"];
  return kinds.filter(
    (kind) => kind === "measuring" || canSplit || layer.enabledFor.includes(kind),
  );
}

/** Region names stay as they are ("Kreis"), and so do names like "IKEA". */
const inSentence = (layer: Subject & Pick<Layer, "name">) =>
  isRegions(layer) || layer.name === layer.name.toUpperCase()
    ? layer.name
    : layer.name.replace(/\p{Lu}(?=\p{Ll})/gu, (letter) => letter.toLowerCase());

const withArticle = (noun: string) => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

/** The question as players would ask it: "Closer to a museum?" */
export function questionText(
  kind: FeatureEnabledFor,
  layer: Subject & Pick<Layer, "name">,
): string {
  const noun = inSentence(layer);
  if (isRegions(layer)) {
    return kind === "matching" ? `Same ${noun}?` : `Closer to ${withArticle(noun)} border?`;
  }
  if (kind === "matching") return `Same nearest ${noun}?`;
  return kind === "measuring" ? `Closer to ${withArticle(noun)}?` : `Which ${noun} is closest?`;
}
