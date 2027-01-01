import { type FareZone, isTicketId } from "@/lib/creator/sources/fareZones/service";
import { chosenFareZones } from "@/lib/creator/state/curate";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { groupedBy } from "@/lib/newerBrowsers";

/** More are counted: nobody reads a longer row of numbers. */
const MOST_NAMED = 4;

/** What people call a zone: its code, or its name where it has none. */
const labelOf = ({ code, name = "" }: FareZone): string => code ?? name;

/** "1–3" for zones in a row, "110, 121" for others, null when there are too many to list. */
function labelsText(labels: readonly string[]): string | null {
  const isRow = labels.every((label, i) => i === 0 || Number(label) === Number(labels[i - 1]) + 1);
  if (isRow && labels.length > 1) return `${labels[0]}–${labels.at(-1)}`;
  return labels.length <= MOST_NAMED ? labels.join(", ") : null;
}

const LISTS = {
  and: new Intl.ListFormat("en-GB"),
  or: new Intl.ListFormat("en-GB", { type: "disjunction" }),
};

/**
 * "Kent Rover or London zones 1–2", "ZVV zones 110, 121 or Ostwind zone 210", "12 Libero zones".
 * With "and" for those a station is in.
 */
export function fareZonesText(zones: readonly FareZone[], list: keyof typeof LISTS = "or"): string {
  const tickets = zones.filter((zone) => isTicketId(zone.id)).map(labelOf);
  const texts = [...zonesByNetwork(zones).values()].map((own) => {
    const [{ network }] = own;
    const labels = labelsText(own.map(labelOf));
    return labels
      ? `${network} zone${own.length > 1 ? "s" : ""} ${labels}`
      : `${own.length} ${network} zones`;
  });
  return LISTS[list].format([...tickets, ...texts]);
}

/** By the id of their network, as two could have the same name. Without whole tickets. */
export const zonesByNetwork = (zones: readonly FareZone[]): Map<string, FareZone[]> =>
  groupedBy(
    zones.filter((zone) => !isTicketId(zone.id)),
    (zone) => zone.id.split(":")[0],
  );

/** The fare zones and tickets stations are chosen from; none means all. */
export function fareZonesOf(
  doc: Pick<CreatorDoc, "stations" | "stationRules" | "fareZones" | "tickets">,
): FareZone[] {
  const chosen = new Set(chosenFareZones(doc));
  return [...(doc.tickets ?? []), ...(doc.fareZones ?? [])].filter((zone) => chosen.has(zone.id));
}
