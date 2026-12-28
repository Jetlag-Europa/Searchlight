import type { FeatureEnabledFor } from "@searchlight/shared";

import { MODE_GROUPS } from "@/components/creator/panel/modes";
import { areaKm2, enabledStations } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorDoc } from "@/lib/creator/state/doc";

/** The map's rules as text to paste into a chat, for players. */
export function rulesText(doc: CreatorDoc): string {
  const size = (value: number) => showDistance(value, doc.unit);
  const stations = enabledStations(doc);
  const usedTiers = Object.entries(doc.tiers).filter(([name]) =>
    stations.some((s) => s.tier === name),
  );
  const modes = MODE_GROUPS.filter((g) =>
    stations.some((s) =>
      s.modes?.some((m) => g.modes.includes(m) && doc.stationRules.modes.includes(m)),
    ),
  ).map((g) => g.name.toLowerCase());
  const subjects = (kind: FeatureEnabledFor, isRegion = false) =>
    doc.layers
      .filter((l) => l.enabledFor.includes(kind) && (l.family === "polygons") === isRegion)
      // A lake or river has a shore, not a border between two of its kind.
      .map((l) =>
        isRegion && kind === "measuring" && l.enabledFor.includes("matching")
          ? `${l.name} border`
          : l.name,
      );
  const line = (label: string, values: string[]) =>
    values.length ? `• ${label}: ${values.join(", ")}` : null;

  return [
    doc.name,
    [
      `${SIZE_DEFAULTS[doc.size].label} game`,
      `${Math.round(areaKm2(doc.playArea!)).toLocaleString("en")} km²`,
      `${stations.length + doc.extraZones.length} hiding zones`,
    ].join(" · "),
    "",
    "Hiding",
    line("Zone size", [
      `${size(doc.radius)} around each station`,
      ...usedTiers.map(([name, r]) =>
        name === size(r) ? `${name} at some` : `${name} ${size(r)}`,
      ),
    ]),
    line("Stations", modes),
    "",
    "Questions",
    line("Radar", doc.radars === true ? ["any size"] : (doc.radars || []).map(size)),
    doc.thermometer ? "• Thermometer" : null,
    line("Same region", subjects("matching", true)),
    line("Same nearest", [
      ...subjects("matching"),
      ...(doc.stationNameLength ? ["Station name length"] : []),
    ]),
    line("Closer to", [...subjects("measuring"), ...subjects("measuring", true)]),
    line("Which is closest", subjects("tentacle")),
  ]
    .filter((l) => l !== null)
    .join("\n");
}
