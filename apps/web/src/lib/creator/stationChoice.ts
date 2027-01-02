import { departuresText } from "@/lib/creator/departures";
import { showDistance } from "@/lib/creator/distance";
import { fareZonesOf, fareZonesText } from "@/lib/creator/fareZones";
import { MODE_GROUPS, type ModeGroup, stationsByGroup } from "@/lib/creator/modes";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { isTicketId } from "@/lib/creator/sources/fareZones/service";
import { HUB_SERVICE_KINDS, isSpacingActive, modeOrderOf, spacingFor } from "@/lib/creator/spacing";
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

/** Chosen kinds of transport with stations that are in the game or left out for the spacing. */
export function activeModeGroups(doc: Pick<CreatorDoc, "stations" | "stationRules">): ModeGroup[] {
  const { modes, modeOrder } = doc.stationRules;
  const chosen = new Set(modes);
  const near = doc.stations.filter((s) => s.enabled || s.off === "spacing");
  const order = modeOrderOf(modeOrder);
  const byId = new Map(MODE_GROUPS.map((g) => [g.id, g]));
  return order.flatMap((id) => {
    const group = byId.get(id);
    if (!group) return [];
    const selectedModes = group.modes.filter((m) => chosen.has(m));
    if (selectedModes.length === 0) return [];
    const hasAny = near.some((s) => s.modes?.some((m) => selectedModes.includes(m)));
    return hasAny ? [group] : [];
  });
}

/** Short positive-first summary for the Spacing chip in ZonesSection and StationsPanel. */
export function spacingSummary(doc: Pick<CreatorDoc, "stations" | "stationRules" | "unit">): {
  label: string;
  active: boolean;
} {
  const { stationRules: rules, unit } = doc;
  const fmt = (meters: number) => showDistance(convertDistanceUnit(meters, "meters", unit), unit);
  if (!isSpacingActive(rules)) return { label: "Off", active: false };
  const kinds = activeModeGroups(doc);
  if (kinds.length === 0) {
    return rules.spacing > 0
      ? { label: fmt(rules.spacing), active: true }
      : { label: "Off", active: false };
  }
  const spaced = kinds.filter((g) => spacingFor(rules, g.id) > 0);
  const kept = kinds.filter((g) => spacingFor(rules, g.id) === 0);
  if (spaced.length === 0) {
    return {
      label: rules.spacing > 0 ? `${fmt(rules.spacing)} · none` : "Off",
      active: false,
    };
  }
  const distances = spaced.map((g) => spacingFor(rules, g.id));
  // Two that differ by little can look the same.
  const range = new Set([fmt(Math.min(...distances)), fmt(Math.max(...distances))]);
  const distText = [...range].join("–");
  if (kept.length === 0) {
    return {
      label: kinds.length > 1 ? `${distText} · all` : distText,
      active: true,
    };
  }
  if (spaced.length <= 2) {
    return {
      label: `${distText} · ${spaced.map((g) => g.name).join(", ")}`,
      active: true,
    };
  }
  if (kept.length === 1) {
    return {
      label: `${distText} · except ${kept[0].name}`,
      active: true,
    };
  }
  return {
    label: `${distText} · ${spaced.length} types`,
    active: true,
  };
}

/** How the stations were chosen, and how many of those there are. */
export function stationChoice(
  doc: Pick<CreatorDoc, "stations" | "stationRules" | "fareZones" | "tickets" | "unit">,
): {
  how: string;
  used: number;
  found: number;
} {
  const rules = doc.stationRules;
  const kinds = [...stationsByGroup(doc).keys()];
  const kept = kinds.filter((g) => spacingFor(rules, g.id) === 0);
  const spaced = kinds.filter((g) => spacingFor(rules, g.id) > 0);
  const byDistance = new Map<number, ModeGroup[]>();
  for (const g of spaced) {
    const d = spacingFor(rules, g.id);
    const list = byDistance.get(d) ?? [];
    list.push(g);
    byDistance.set(d, list);
  }
  const spacedTexts = [...byDistance].map(([meters, groups]) => {
    const apart = showDistance(convertDistanceUnit(meters, "meters", doc.unit), doc.unit);
    return `${listStops(groups)} at least ${apart} apart`;
  });
  const zones = fareZonesOf(doc);
  const hasTicket = zones.some((zone) => isTicketId(zone.id));
  const keepsHubs = rules.keepHubs !== false;
  const how = [
    kept.length > 0 && `all ${listStops(kept)}`,
    ...spacedTexts,
    keepsHubs &&
      spaced.some((g) => HUB_SERVICE_KINDS.includes(g.id)) &&
      "the busiest can be closer",
    kinds.length > 0 &&
      zones.length > 0 &&
      `only ${hasTicket ? "those covered by" : "in"} ${fareZonesText(zones)}`,
    kinds.length > 0 && departuresText(rules.departures),
    doc.stations.some((s) => s.removed) && "less those left out by hand",
  ]
    .filter(Boolean)
    .join(", ");
  const near = doc.stations.filter((s) => s.off !== "area" && s.off !== "mode");
  return { how, used: near.filter((s) => s.enabled).length, found: near.length };
}
