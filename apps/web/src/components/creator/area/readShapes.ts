import { type Area, areaOf } from "@/lib/creator/areaOps";
import { importedFeaturesToPlayArea, parseImportedFile } from "@/lib/creator/importFile";

/** The areas in a file, by folder; none when it can't be read. */
export async function readShapes(file: File): Promise<{ name: string; area: Area }[]> {
  const parsed = await parseImportedFile(file).catch(() => null);
  if (!parsed?.ok) return [];
  if (parsed.kind === "game-definition") {
    const { name, map } = parsed.definition;
    return map.playArea.features.length ? [{ name, area: areaOf(map.playArea) }] : [];
  }
  return parsed.folders.flatMap(({ name, features }) => {
    const playArea = importedFeaturesToPlayArea(features, { union: true });
    return playArea ? [{ name, area: areaOf(playArea) }] : [];
  });
}
