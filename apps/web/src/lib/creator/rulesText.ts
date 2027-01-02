import type { FeatureEnabledFor } from "@searchlight/shared";

import {
  classifyStationAccessibility,
  decisionApplies,
  lackOfAccessibility,
} from "@/lib/creator/accessibility";
import { playedKinds } from "@/lib/creator/assemble";
import { areaKm2, radiusOf, zoneCount } from "@/lib/creator/derive";
import { showArea, showDistance } from "@/lib/creator/distance";
import { kindOf, kindTierOf, stopsOf } from "@/lib/creator/modes";
import { SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { isRuled, stationChoice } from "@/lib/creator/stationChoice";
import { kindOfTier } from "@/lib/creator/zoneSizes";
import { groupedBy } from "@/lib/newerBrowsers";

/** What fits into one message on Discord. */
const MOST_CHARACTERS = 2000;
/** More stations of a size than this are counted: the map shows which ones they are. */
const MOST_STATIONS_NAMED = 12;

/** "Museum, Zoo and 7 more" */
function listed(values: readonly string[], most: number): string {
  const more = values.length - most;
  // "and 1 more" is no shorter than its name.
  return more > 1 ? `${values.slice(0, most).join(", ")} and ${more} more` : values.join(", ");
}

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
function zoneSizes(doc: CreatorDoc, most: number): string[] {
  const stations = doc.stations.filter((s) => s.enabled);
  if (stations.length === 0) return [];
  const sizesOf = (some: Stations) => some.map((s) => radiusOf(doc, s));
  const usual = mostCommon(sizesOf(stations), doc.radius);

  // Most have the size of their kind of transport; the rest is named.
  const kinds = groupedBy(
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
  const others = groupedBy(exceptions, (s) => radiusOf(doc, s));
  const lines = [
    ...byKind,
    ...[...others].map(([size, own]): [number, string] => [
      size,
      own.length > Math.min(most, MOST_STATIONS_NAMED)
        ? `at ${own.length} stations, see the map`
        : `at: ${own.map((s) => s.name).join(", ")}`,
    ]),
  ];
  const more = lines.splice(most);
  return [
    `• Hiding radius: ${showDistance(usual, doc.unit)} around ${lines.length ? "each station, except" : "every station"}`,
    ...lines.map(([size, where]) => `  – ${showDistance(size, doc.unit)} ${where}`),
    ...(more.length ? [`  – ${more.length} other radii, see the map`] : []),
  ];
}

/** Which stations count, with the reason where the map has rules for that. */
function stationsThatCount(doc: CreatorDoc): string | null {
  const count = doc.stations.filter((s) => s.enabled).length;
  if (!count) return null;
  const { how } = stationChoice(doc);
  const byHand = doc.stations.some((s) => s.custom || s.pinned || s.removed);
  // With changes by hand, "all train stations" may no longer be true.
  const why = isRuled(doc) && how && !byHand ? `: ${how}` : "";
  const only = count === 1 ? "station" : `${count.toLocaleString("en")} stations`;
  return `• Only the ${only} on the map ${count === 1 ? "counts" : "count"}${why}`;
}

/** Step-free summary built strictly from the stations actually enabled on the map. */
function accessibilityLines(doc: CreatorDoc, most: number): string[] {
  const rule = doc.stationRules.accessibility;
  if (!rule) return [];
  const enabled = doc.stations.filter((s) => s.enabled);
  const chosen = new Set(doc.stationRules.modes);
  const covered = doc.accessibilityInfo?.coveredModes;
  let hasFailing = false;
  let hasUnknown = false;
  const partialOrNoted: string[] = [];
  let hasLifts = false;
  for (const s of enabled) {
    if (s.accessibility?.lifts) hasLifts = true;
    const decision = decisionApplies(s.accessDecision, rule.requirement)
      ? s.accessDecision
      : undefined;
    const status = classifyStationAccessibility(s, rule.requirement, chosen, covered);
    if (lackOfAccessibility(s, rule, chosen, covered) !== undefined) hasFailing = true;
    if (status === "unknown" && decision?.verdict !== "ok") hasUnknown = true;
    if (decision?.note) {
      partialOrNoted.push(`${s.name} (${decision.note})`);
    } else if (status === "partial" && decision?.verdict !== "ok") {
      partialOrNoted.push(s.name);
    }
  }
  const reqText =
    rule.requirement === "to_train"
      ? "Step-free to train (level boarding)"
      : "Step-free to platform (ramps may be needed to board)";
  const caveat = hasFailing
    ? " (some enabled stations don't meet this)"
    : hasUnknown
      ? " (some stations have no step-free data)"
      : "";
  const lines: string[] = [
    "",
    "Step-free",
    `• ${hasFailing ? `Target: ${reqText}${caveat}` : `${reqText}${caveat}`}`,
  ];
  if (partialOrNoted.length > 0) {
    lines.push(`• Partial or noted stations: ${listed(partialOrNoted, Math.min(most, 8))}`);
  }
  if (hasLifts) {
    lines.push("• Check live lift status on the day of the game");
  }
  return lines;
}

/** With at most so many names in each list. */
function textWith(doc: CreatorDoc, most: number): string {
  const line = (label: string, values: readonly string[]) =>
    values.length ? `• ${label}: ${listed(values, most)}` : null;
  const subjects = (kind: FeatureEnabledFor, isRegion = false) =>
    doc.layers
      .filter((l) => playedKinds(l).includes(kind) && (l.family === "polygons") === isRegion)
      .map((l) => (isRegion && kind === "measuring" ? `${l.name} border` : l.name));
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
    stationsThatCount(doc),
    ...zoneSizes(doc, most),
    line(
      "Zones with a shape of their own",
      doc.extraZones.map((z, i) => String(z.properties?.name ?? `Zone ${i + 1}`)),
    ),
    ...accessibilityLines(doc, most),
    "",
    "Questions",
    doc.layers.some((l) => l.family === "points" && playedKinds(l).length > 0)
      ? "• Only the places on the map count"
      : null,
    line("Radar", radars),
    doc.thermometer ? "• Thermometer" : null,
    line("Matching (same region)", subjects("matching", true)),
    line("Matching (nearest)", subjects("matching")),
    doc.stationNameLength ? "• Matching: station name length" : null,
    line("Measuring", [...subjects("measuring"), ...subjects("measuring", true)]),
    line("Tentacles", subjects("tentacle")),
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** The map's rules as text to paste into a chat, for players. */
export function rulesText(doc: CreatorDoc): string {
  let text = "";
  for (const most of [Infinity, 20, 10, 5, 2]) {
    text = textWith(doc, most);
    if (text.length <= MOST_CHARACTERS) break;
  }
  return text;
}
