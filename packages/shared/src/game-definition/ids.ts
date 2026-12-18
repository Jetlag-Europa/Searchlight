// Kept apart from schema.ts: the web app's pages use these on their own, and
// importing them from there would bring the TypeBox schema along.

/**
 * Resolves the canonical game definition ID from `id` or derives it from `name`.
 */
export function resolveGameDefinitionId(def: { id?: string; name: string }): string {
  if (def.id) return def.id;
  return def.name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Derives a question ID for a feature by prefixing kind and slugifying the feature name.
 */
export function deriveFeatureQuestionId(kind: string, name: string): string {
  const slug = name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${kind}-${slug}`;
}
