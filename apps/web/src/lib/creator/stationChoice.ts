import { showDistance } from "@/lib/creator/distance";
import { type ModeGroup, stationsByGroup } from "@/lib/creator/modes";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { CreatorDoc } from "@/lib/creator/state/doc";

const RAIL = ["Train", "Metro"];

/** "train stations", "tram and bus stops" */
function listStops(kinds: readonly ModeGroup[]): string {
  const names = new Intl.ListFormat("en-GB").format(kinds.map((g) => g.name.toLowerCase()));
  return `${names} ${kinds.some((g) => RAIL.includes(g.name)) ? "stations" : "stops"}`;
}

/** How the stations were chosen, and how many of those there are. */
export function stationChoice(doc: Pick<CreatorDoc, "stations" | "stationRules" | "unit">): {
  how: string;
  used: number;
  found: number;
} {
  const { spacing, keepRail } = doc.stationRules;
  const kinds = [...stationsByGroup(doc).keys()];
  const isRail = (g: ModeGroup) => RAIL.includes(g.name);
  const isKept = (g: ModeGroup) => spacing === 0 || (keepRail && isRail(g));
  const kept = kinds.filter(isKept);
  const spaced = kinds.filter((g) => !isKept(g));
  const apart = showDistance(convertDistanceUnit(spacing, "meters", doc.unit), doc.unit);
  const how = [
    kept.length > 0 && `all ${listStops(kept)}`,
    spaced.length > 0 && `${listStops(spaced)} at least ${apart} apart`,
    spaced.some((g) => g.name !== "Bus") && "but always the busiest",
  ]
    .filter(Boolean)
    .join(", ");
  const near = doc.stations.filter((s) => s.off !== "area" && s.off !== "mode");
  return { how, used: near.filter((s) => s.enabled).length, found: near.length };
}
