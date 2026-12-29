import type { FeatureEnabledFor } from "@searchlight/shared";

import { playedKinds } from "@/lib/creator/assemble";
import { areaKm2, radiusOf, zoneCount } from "@/lib/creator/derive";
import { showArea, showDistance } from "@/lib/creator/distance";
import { kindOf, kindTierOf, stationsByGroup, stopsOf } from "@/lib/creator/modes";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { kindOfTier } from "@/lib/creator/zoneSizes";

const line = (label: string, values: string[]) =>
  values.length ? `• ${label}: ${values.join(", ")}` : null;

type Stations = CreatorDoc["stations"];

/** The size most of the stations have, the map's usual one if as many have that. */
function mostCommon(sizes: readonly number[], usual: number): number {
  const counts = new Map<number, number>();
  for (const size of sizes) counts.set(size, (counts.get(size) ?? 0) + 1);
  let best = usual;
  for (const [size, n] of counts) if (n > (counts.get(best) ?? 0)) best = size;
  return best;
}

/** The size of every zone: the usual one, then where it is another. */
function zoneSizes(doc: CreatorDoc): string[] {
  const stations = doc.stations.filter((s) => s.enabled);
  if (stations.length === 0) return [];
  const sizesOf = (some: Stations) => some.map((s) => radiusOf(doc, s));
  const usual = mostCommon(sizesOf(stations), doc.radius);

  // Most have the size of their kind of transport; the rest is named.
  const kinds = Map.groupBy(
    stations,
    (s) => (s.tier && kindOfTier(doc, s.tier)) || kindOf(s, doc.stationRules.modes),
  );
  const byKind: [size: number, where: string][] = [];
  const exceptions: Stations = [];
  for (const [kind, own] of kinds) {
    const rule = kind && kindTierOf(doc.tiers, kind);
    const size = rule ? doc.tiers[rule] : kind ? mostCommon(sizesOf(own), usual) : usual;
    const others = own.filter((s) => radiusOf(doc, s) !== size);
    exceptions.push(...others);
    if (kind && size !== usual) {
      byKind.push([size, `at ${others.length ? "" : "all "}${stopsOf(kind)}`]);
    }
  }
  const named = Map.groupBy(exceptions, (s) => radiusOf(doc, s));
  const lines = [
    ...byKind,
    ...[...named].map(([size, own]) => [size, `at: ${own.map((s) => s.name).join(", ")}`] as const),
  ];
  return [
    `• Zone size: ${showDistance(usual, doc.unit)} around ${lines.length ? "each station, except" : "every station"}`,
    ...lines.map(([size, where]) => `  – ${showDistance(size, doc.unit)} ${where}`),
  ];
}

/** The map's rules as text to paste into a chat, for players. */
export function rulesText(doc: CreatorDoc): string {
  const subjects = (kind: FeatureEnabledFor, isRegion = false) =>
    doc.layers
      .filter((l) => playedKinds(l).includes(kind) && (l.family === "polygons") === isRegion)
      .map((l) => (isRegion && kind === "measuring" ? `${l.name} border` : l.name));
  const groups = stationsByGroup(doc);
  const radars =
    doc.radars === true ? ["any size"] : (doc.radars || []).map((r) => showDistance(r, doc.unit));

  return [
    doc.name,
    [
      `${SIZE_DEFAULTS[doc.size].label} game`,
      showArea(areaKm2(doc.playArea!), doc.unit),
      `${zoneCount(doc)} hiding zones`,
    ].join(" · "),
    "",
    "Hiding",
    ...zoneSizes(doc),
    line(
      "Stations",
      [...groups.keys()].map((g) => g.name.toLowerCase()),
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
