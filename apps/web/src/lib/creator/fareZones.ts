import type { FareZone } from "@/lib/creator/sources/fareZones/service";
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

/** "London zones 1–2", "ZVV zones 110, 121 and Ostwind zone 210", "12 Libero zones" */
export function fareZonesText(zones: readonly FareZone[]): string {
  const texts = [...zonesByNetwork(zones).values()].map((own) => {
    const [{ network }] = own;
    const labels = labelsText(own.map(labelOf));
    return labels
      ? `${network} zone${own.length > 1 ? "s" : ""} ${labels}`
      : `${own.length} ${network} zones`;
  });
  return new Intl.ListFormat("en-GB").format(texts);
}

/** By the id of their network, as two could have the same name. */
export const zonesByNetwork = (zones: readonly FareZone[]): Map<string, FareZone[]> =>
  groupedBy(zones, (zone) => zone.id.split(":")[0]);

/** The fare zones stations are chosen from; none means all. */
export function fareZonesOf(
  doc: Pick<CreatorDoc, "stations" | "stationRules" | "fareZones">,
): FareZone[] {
  const chosen = new Set(chosenFareZones(doc));
  return doc.fareZones?.filter((zone) => chosen.has(zone.id)) ?? [];
}
