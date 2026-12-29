import { areaChange } from "@/lib/creator/build/build";
import { count, type Tip } from "@/lib/creator/checks/tip";
import { withoutFarIslands } from "@/lib/creator/playArea";
import type { CreatorDoc } from "@/lib/creator/state/doc";

const partsOf = (area: NonNullable<CreatorDoc["playArea"]>) =>
  area.features.reduce(
    (sum, { geometry: g }) => sum + (g.type === "Polygon" ? 1 : g.coordinates.length),
    0,
  );

/** Islands far away that nobody can hide on, such as Kinmen on a map of Taiwan. */
export function islandsTip({ playArea, stations }: CreatorDoc): Tip | null {
  const without = playArea && withoutFarIslands(playArea, stations);
  if (!without) return null;
  const islands = count(partsOf(playArea) - partsOf(without), "island", "islands");
  return {
    id: "islands",
    level: "tip",
    text: `${islands} far away without a station`,
    fix: { label: "Leave out", action: () => areaChange(without), done: `${islands} left out` },
  };
}
