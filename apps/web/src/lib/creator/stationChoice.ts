import { accessibilityText } from "@/lib/creator/accessibility";
import { departuresText } from "@/lib/creator/departures";
import { showDistance } from "@/lib/creator/distance";
import { fareZonesOf, fareZonesText } from "@/lib/creator/fareZones";
import { type ModeGroup, stationsByGroup } from "@/lib/creator/modes";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { isTicketId } from "@/lib/creator/sources/fareZones/service";
import type { CreatorDoc } from "@/lib/creator/state/doc";

const RAIL = ["Train", "Metro"];

/** "train stations", "tram and bus stops" */
function listStops(kinds: readonly ModeGroup[]): string {
  const names = new Intl.ListFormat("en-GB").format(kinds.map((g) => g.name.toLowerCase()));
  return `${names} ${kinds.some((g) => RAIL.includes(g.name)) ? "stations" : "stops"}`;
}

/** Whether rules chose the stations, rather than whoever made the game or file they are from. */
export const isRuled = ({ stations }: Pick<CreatorDoc, "stations">): boolean =>
  stations.some((s) => !s.custom);

/** How the stations were chosen, and how many of those there are. */
export function stationChoice(
  doc: Pick<CreatorDoc, "stations" | "stationRules" | "fareZones" | "tickets" | "unit">,
): {
  how: string;
  /** Whether the spacing can leave any out. */
  hasSpacing: boolean;
  used: number;
  found: number;
} {
  const { spacing, keepRail } = doc.stationRules;
  const kinds = [...stationsByGroup(doc).keys()];
  const isRail = (g: ModeGroup) => RAIL.includes(g.name);
  const isAlwaysKept = (g: ModeGroup) => keepRail && isRail(g);
  const isKept = (g: ModeGroup) => spacing === 0 || isAlwaysKept(g);
  const kept = kinds.filter(isKept);
  const spaced = kinds.filter((g) => !isKept(g));
  const apart = showDistance(convertDistanceUnit(spacing, "meters", doc.unit), doc.unit);
  const zones = fareZonesOf(doc);
  const hasTicket = zones.some((zone) => isTicketId(zone.id));
  const how = [
    kept.length > 0 && `all ${listStops(kept)}`,
    spaced.length > 0 && `${listStops(spaced)} at least ${apart} apart`,
    spaced.some((g) => g.name !== "Bus") && "the busiest can be closer",
    kinds.length > 0 &&
      zones.length > 0 &&
      `only ${hasTicket ? "those covered by" : "in"} ${fareZonesText(zones)}`,
    kinds.length > 0 && departuresText(doc.stationRules.departures),
    kinds.length > 0 && accessibilityText(doc.stationRules.accessibility),
    doc.stations.some((s) => s.removed) && "less those left out by hand",
  ]
    .filter(Boolean)
    .join(", ");
  const near = doc.stations.filter((s) => s.off !== "area" && s.off !== "mode");
  const hasSpacing = !kinds.every(isAlwaysKept);
  return { how, hasSpacing, used: near.filter((s) => s.enabled).length, found: near.length };
}
