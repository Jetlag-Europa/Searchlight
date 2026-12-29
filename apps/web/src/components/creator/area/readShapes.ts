import { type Area, areaOf } from "@/lib/creator/areaOps";
import { playAreaFrom } from "@/lib/creator/import/area";
import { readFile } from "@/lib/creator/import/file";
import { enclosedArea } from "@/lib/creator/import/outlines";

/** The areas in a file, by folder; none when it can't be read. */
export async function readShapes(file: File): Promise<{ name: string; area: Area }[]> {
  const parsed = await readFile(file).catch(() => null);
  if (!parsed?.ok) return [];
  if (parsed.kind === "game-definition") {
    const { name, map } = parsed.definition;
    return map.playArea.features.length ? [{ name, area: areaOf(map.playArea) }] : [];
  }
  if (parsed.kind === "names") return [];
  return parsed.folders.flatMap(({ name, features }) => {
    const playArea = playAreaFrom(features.flatMap((f) => enclosedArea(f) ?? []));
    return playArea ? [{ name, area: areaOf(playArea) }] : [];
  });
}
