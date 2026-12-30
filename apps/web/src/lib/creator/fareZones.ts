import type { FareZone } from "@/lib/creator/sources/fareZones/service";
import { chosenFareZones } from "@/lib/creator/state/curate";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { groupedBy } from "@/lib/newerBrowsers";

/** More are counted: nobody reads a longer row of numbers. */
const MOST_NAMED = 4;

/** "1–3" for zones in a row, "110, 121" for others, null when there are too many to list. */
function codesText(codes: readonly string[]): string | null {
  const isRow = codes.every((code, i) => i === 0 || Number(code) === Number(codes[i - 1]) + 1);
  if (isRow && codes.length > 1) return `${codes[0]}–${codes.at(-1)}`;
  return codes.length <= MOST_NAMED ? codes.join(", ") : null;
}

const byCode = new Intl.Collator("en", { numeric: true });
export const inOrder = (zones: readonly FareZone[]): FareZone[] =>
  zones.toSorted((a, b) => byCode.compare(a.code, b.code));

/** "London zones 1–2", "ZVV zones 110, 121 and Ostwind zone 210", "12 Libero zones" */
export function fareZonesText(zones: readonly FareZone[]): string {
  const byNetwork = groupedBy(inOrder(zones), (zone) => zone.network);
  const texts = [...byNetwork].map(([network, own]) => {
    const codes = codesText(own.map((zone) => zone.code));
    return codes
      ? `${network} zone${own.length > 1 ? "s" : ""} ${codes}`
      : `${own.length} ${network} zones`;
  });
  return new Intl.ListFormat("en-GB").format(texts);
}

/** The fare zones stations are chosen from; none means all. */
export function fareZonesOf(
  doc: Pick<CreatorDoc, "stations" | "stationRules" | "fareZones">,
): FareZone[] {
  const chosen = new Set(chosenFareZones(doc));
  return doc.fareZones?.filter((zone) => chosen.has(zone.id)) ?? [];
}
