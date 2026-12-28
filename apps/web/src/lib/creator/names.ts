/**
 * Normalizes a place name for deduplication ("Gare du Nord" ≈ "gare du nord",
 * strips punctuation/accents/whitespace runs).
 */
export function normalizeMatchName(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
