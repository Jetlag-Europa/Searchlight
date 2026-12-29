import type { FeatureEnabledFor } from "@searchlight/shared";

import { CUSTOM_PREFIX } from "@/lib/creator/catalogue";
import type { Layer } from "@/lib/creator/state/doc";

export const KINDS: readonly FeatureEnabledFor[] = ["matching", "measuring", "tentacle"];

export const KIND_NAMES: Record<FeatureEnabledFor, string> = {
  matching: "Matching",
  measuring: "Measuring",
  tentacle: "Tentacles",
};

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

/** Whether it reads like a name rather than a word: "IKEA", "McDonald's", or one typed with capitals. */
const isName = ({ name, source }: Pick<Layer, "name" | "source">) =>
  /^\P{Ll}+$/u.test(name) ||
  /\p{Ll}\p{Lu}/u.test(name) ||
  (source?.key.startsWith(CUSTOM_PREFIX) === true && source.key.endsWith(name));

/** Names stay as they are, and so do those of regions ("Kreis"). */
const inSentence = (layer: Subject & Pick<Layer, "name" | "source">) =>
  layer.family === "polygons" || isName(layer)
    ? layer.name
    : layer.name.replace(/\p{Lu}(?=\p{Ll})/gu, (letter) => letter.toLowerCase());

const withArticle = (noun: string) => `${/^[aeiou]/i.test(noun) ? "an" : "a"} ${noun}`;

/** The question as players would ask it: "Closer to a museum?" */
export function questionText(
  kind: FeatureEnabledFor,
  layer: Subject & Pick<Layer, "name" | "source">,
): string {
  const noun = inSentence(layer);
  if (layer.family === "polygons") {
    return kind === "matching" ? `Same ${noun}?` : `Closer to ${withArticle(noun)} border?`;
  }
  if (kind === "matching") return `Same nearest ${noun}?`;
  return kind === "measuring"
    ? `Closer to ${withArticle(noun)}?`
    : `Which ${noun} near me is closest?`;
}

/** Official question type plus the plain question: "Matching: Same nearest museum?" */
export function kindLabel(
  kind: FeatureEnabledFor,
  layer: Subject & Pick<Layer, "name" | "source">,
): string {
  return `${KIND_NAMES[kind]}: ${questionText(kind, layer)}`;
}
