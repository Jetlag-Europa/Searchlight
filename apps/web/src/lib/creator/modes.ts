import type { StationTypeId } from "@/lib/creator/presets";
import type { ServiceKind } from "@/lib/creator/sources/departures/service";
import { curateStations } from "@/lib/creator/state/curate";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";
import { groupedBy } from "@/lib/newerBrowsers";

export interface ModeGroup {
  id: ServiceKind;
  name: string;
  modes: readonly StationTypeId[];
}

/** Kinds of transport as players tell them apart. */
export const MODE_GROUPS: readonly ModeGroup[] = [
  { id: "rail", name: "Train", modes: ["rail", "suburban"] },
  { id: "metro", name: "Metro", modes: ["metro"] },
  { id: "tram", name: "Tram", modes: ["tram"] },
  { id: "bus", name: "Bus", modes: ["bus"] },
  { id: "ferry", name: "Boat", modes: ["ferry"] },
  { id: "cable", name: "Cable car", modes: ["cable"] },
];

export const modeGroupById = (id: ServiceKind): ModeGroup => MODE_GROUPS.find((g) => g.id === id)!;

/** "train stations", "tram stops" */
export const stopsOf = ({ name }: ModeGroup) =>
  `${name.toLowerCase()} ${name === "Train" ? "stations" : "stops"}`;

const groupOf = (mode: StationTypeId) => MODE_GROUPS.find((g) => g.modes.includes(mode))!;

/** What a station counts as: the most important chosen kind of transport that stops there. */
export function kindOf(
  { modes }: Station,
  chosen: readonly StationTypeId[],
): ModeGroup | undefined {
  const main = modes?.find((m) => chosen.includes(m)) ?? modes?.[0];
  return main && groupOf(main);
}

/**
 * The zone size with the name of a kind of transport ("Tram") is the size of all
 * its stations that have none of their own, also of those that come later.
 */
export const kindTierOf = (tiers: CreatorDoc["tiers"], { name }: ModeGroup): string | undefined =>
  [name, name.toLowerCase()].find((tier) => tier in tiers);

/** Stations in the game by kind of transport, in the order of `MODE_GROUPS`. */
export function stationsByGroup({
  stations,
  stationRules,
}: Pick<CreatorDoc, "stations" | "stationRules">): Map<ModeGroup, Station[]> {
  const byGroup = groupedBy(
    stations.filter((s) => s.enabled),
    (s) => kindOf(s, stationRules.modes),
  );
  return new Map(
    MODE_GROUPS.flatMap((group) => {
      const own = byGroup.get(group);
      return own ? [[group, own] as const] : [];
    }),
  );
}

/** The stations another kind of transport would add; null when they aren't downloaded. */
function wouldAdd(
  { stations, stationRules }: Pick<CreatorDoc, "stations" | "stationRules">,
  { modes }: ModeGroup,
): string[] | null {
  const inArea = stations.filter((s) => s.off !== "area");
  if (!inArea.some((s) => s.modes?.some((m) => modes.includes(m)))) return null;
  const rules = { ...stationRules, modes: [...stationRules.modes, ...modes] };
  const after = curateStations(inArea, rules, null);
  return after.filter((s, i) => s.enabled && !inArea[i].enabled).map((s) => s.uid);
}

/** Kinds of transport the game lacks and the area has, with the stations they would add. */
export function addableModes(
  doc: Pick<CreatorDoc, "stations" | "stationRules">,
): { group: ModeGroup; adds: string[] | null }[] {
  const used = stationsByGroup(doc);
  return (
    MODE_GROUPS.filter((group) => !used.has(group))
      .map((group) => ({ group, adds: wouldAdd(doc, group) }))
      // Buses are the only ones that don't come with the first download.
      .filter(({ group, adds }) => (adds ? adds.length > 0 : group.name === "Bus"))
  );
}

/** A loaded game or file knows no kinds of transport: which ones there are takes a download. */
export const knowsModes = ({ stations }: Pick<CreatorDoc, "stations">): boolean =>
  stations.some((s) => s.modes);
