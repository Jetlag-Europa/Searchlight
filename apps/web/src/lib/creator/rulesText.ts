import type { FeatureEnabledFor } from "@searchlight/shared";

import { playedKinds } from "@/lib/creator/assemble";
import { areaKm2, radiusOf } from "@/lib/creator/derive";
import { showArea, showDistance } from "@/lib/creator/distance";
import { MODE_GROUPS, stationsByGroup, stopsOf } from "@/lib/creator/modes";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorDoc } from "@/lib/creator/state/doc";

const line = (label: string, values: string[]) =>
  values.length ? `• ${label}: ${values.join(", ")}` : null;

/** The size of every zone: the usual one, then where it is another. */
function zoneSizes(doc: CreatorDoc): string[] {
  const bySize = Map.groupBy(
    doc.stations.filter((s) => s.enabled),
    (s) => radiusOf(doc, s),
  );
  const [usual, ...others] = [...bySize].sort((a, b) => b[1].length - a[1].length);
  if (!usual) return [];
  const byGroup = [...stationsByGroup(doc)];
  const where = (at: number, stations: CreatorDoc["stations"]) => {
    const groups = byGroup.filter(([, all]) => all.every((s) => radiusOf(doc, s) === at));
    const isWhole = groups.reduce((n, [, all]) => n + all.length, 0) === stations.length;
    return isWhole
      ? `at all ${groups.map(([g]) => stopsOf(g)).join(" and ")}`
      : `at: ${stations.map((s) => s.name).join(", ")}`;
  };
  return [
    `• Zone size: ${showDistance(usual[0], doc.unit)} around ${others.length ? "each station, except" : "every station"}`,
    ...others.map(
      ([size, stations]) => `  – ${showDistance(size, doc.unit)} ${where(size, stations)}`,
    ),
  ];
}

/** The map's rules as text to paste into a chat, for players. */
export function rulesText(doc: CreatorDoc): string {
  const subjects = (kind: FeatureEnabledFor, isRegion = false) =>
    doc.layers
      .filter((l) => playedKinds(l).includes(kind) && (l.family === "polygons") === isRegion)
      .map((l) => (isRegion && kind === "measuring" ? `${l.name} border` : l.name));
  const groups = stationsByGroup(doc);
  const zones = doc.stations.filter((s) => s.enabled).length + doc.extraZones.length;
  const radars =
    doc.radars === true ? ["any size"] : (doc.radars || []).map((r) => showDistance(r, doc.unit));

  return [
    doc.name,
    [
      `${SIZE_DEFAULTS[doc.size].label} game`,
      showArea(areaKm2(doc.playArea!), doc.unit),
      `${zones} hiding zones`,
    ].join(" · "),
    "",
    "Hiding",
    ...zoneSizes(doc),
    line(
      "Stations",
      MODE_GROUPS.filter((g) => groups.has(g)).map((g) => g.name.toLowerCase()),
    ),
    line(
      "Zones with a shape of their own",
      doc.extraZones.map((z, i) => String(z.properties?.name ?? `Zone ${i + 1}`)),
    ),
    "",
    "Questions",
    line("Radar", radars),
    doc.thermometer ? "• Thermometer" : null,
    line("Same region", subjects("matching", true)),
    line("Same nearest", subjects("matching")),
    doc.stationNameLength ? "• Same length of station name" : null,
    line("Closer to", [...subjects("measuring"), ...subjects("measuring", true)]),
    line("Which is closest", subjects("tentacle")),
  ]
    .filter((l) => l !== null)
    .join("\n");
}
