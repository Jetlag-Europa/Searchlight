import { formatGameDefinitionJson, resolveGameDefinitionId } from "@searchlight/shared";

import { classifyStationAccessibility, savedAccessibilityRule } from "@/lib/creator/accessibility";
import { type AssembledGame, enabledStations, radiusOf } from "@/lib/creator/derive";
import { buildGameKml } from "@/lib/creator/kml";
import type { KmlExportOptions } from "@/lib/creator/kmlPlan";
import { buildKmzFromKml } from "@/lib/creator/kmz";
import { copyName } from "@/lib/creator/state/defaults";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import {
  createLocalSession,
  isLocalStoragePersistent,
  saveLocalGame,
  writeLastLocalSessionId,
} from "@/lib/localStore";
import { countUsage } from "@/lib/usage";

export type ReadyGame = Extract<AssembledGame, { ok: true }>;

function download(fileName: string, content: BlobPart, type: string): void {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([content], { type }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

export const gameFileName = ({ definition }: ReadyGame) =>
  `${resolveGameDefinitionId(definition)}.game.json`;

export function saveGameFile(game: ReadyGame): void {
  download(gameFileName(game), formatGameDefinitionJson(game.definition), "application/json");
  countUsage("creator:export-json");
}

export function kmlOptions({
  kml,
  layers,
  stations,
  stationRules,
  accessibilityInfo,
}: CreatorDoc): KmlExportOptions {
  const groups = layers.flatMap((l) => (l.kmlGroup ? [[l.name.trim(), l.kmlGroup]] : []));
  const rule = stationRules.accessibility;
  const chosen = new Set(stationRules.modes);
  const inaccessibleStations = rule
    ? stations
        .filter((s) => !s.enabled && s.off === "accessibility")
        .map((s) => {
          const status = classifyStationAccessibility(
            s,
            rule.requirement,
            chosen,
            accessibilityInfo?.coveredModes,
          );
          const toPlatform = classifyStationAccessibility(
            s,
            "to_platform",
            chosen,
            accessibilityInfo?.coveredModes,
          );
          const reason =
            s.accessDecision?.verdict === "no"
              ? "Excluded by host"
              : rule.requirement === "to_train" && toPlatform !== "none"
                ? "Not step-free to train"
                : status === "partial"
                  ? "Partial step-free (left out)"
                  : "Not step-free";
          const detail = s.accessDecision?.note || s.accessibility?.note;
          return {
            name: s.name,
            lng: s.lng,
            lat: s.lat,
            note: detail ? `${reason}. ${detail}` : reason,
          };
        })
    : undefined;
  return {
    maxLayers: kml.maxLayers,
    includePlayArea: kml.playArea,
    includeHidingZoneCircles: kml.circles,
    layerGroups: Object.fromEntries(groups),
    ...(inaccessibleStations?.length ? { inaccessibleStations } : {}),
  };
}

export async function saveMyMapsFile(
  game: ReadyGame,
  options: KmlExportOptions,
  type: "kml" | "kmz",
): Promise<{ bytes: number }> {
  const { kml } = buildGameKml(game.definition, options);
  const parts = [resolveGameDefinitionId(game.definition), options.onlyFolder].filter(Boolean);
  const fileName = `${parts.join(" ")}.${type}`;
  const content = type === "kmz" ? await buildKmzFromKml(kml) : new TextEncoder().encode(kml);
  download(
    fileName,
    content as BlobPart,
    type === "kmz" ? "application/vnd.google-earth.kmz" : "application/vnd.google-earth.kml+xml",
  );
  countUsage("creator:export-kml");
  return { bytes: content.byteLength };
}

/** Starts a test game on this device, in a new tab so the map stays open beside it. */
export async function tryOnDevice({ definition }: ReadyGame): Promise<void> {
  // Opened before anything is awaited, or the browser blocks it.
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    if (!(await isLocalStoragePersistent())) {
      throw new Error("This browser window can't store a test game. Save the game file instead.");
    }
    const saved = await saveLocalGame(definition, { kind: "file", label: "Map Creator" });
    const session = await createLocalSession(saved, `${definition.name} (Test)`);
    countUsage("creator:test-locally");
    const url = `/local?session=${encodeURIComponent(session.id)}`;
    if (tab && !tab.closed) {
      tab.location.href = url;
    } else {
      writeLastLocalSessionId(session.id);
      window.location.href = url;
    }
  } catch (error) {
    tab?.close();
    throw error;
  }
}

/** The map as a game of its own, no longer tied to the one it was opened from. */
export const asNewGame = (doc: CreatorDoc) => ({
  replaces: null,
  customId: "",
  preserved: doc.preserved && { bounds: doc.preserved.bounds, center: doc.preserved.center },
  name: copyName(doc.name),
});

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** By content where needed: `before` can be a copy, when the upload ended after the map was closed. */
const isSame = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** What updating the game would change for players: "3 stations removed", "Zoo added". */
export function changesOf(doc: CreatorDoc): string[] {
  const before = doc.replaces?.before;
  if (!before) return [];
  const changes = doc.name === before.name ? [] : [`Renamed to ${doc.name}`];

  if (doc.size !== before.size) changes.push(`Now a ${doc.size} game`);

  const old = new Map(enabledStations(before).map((s) => [s.uid, s]));
  const now = enabledStations(doc);
  const kept = now.filter((s) => old.has(s.uid));
  const differing = (differs: (a: (typeof now)[number], b: (typeof now)[number]) => boolean) =>
    kept.filter((s) => differs(old.get(s.uid)!, s)).length;
  const stations = [
    [now.length - kept.length, "added"],
    [old.size - kept.length, "removed"],
    [differing((a, b) => a.name !== b.name), "renamed"],
    [differing((a, b) => a.lng !== b.lng || a.lat !== b.lat), "moved"],
  ] as const;
  for (const [n, what] of stations) if (n) changes.push(`${count(n, "station")} ${what}`);

  const sizes = differing((a, b) => radiusOf(before, a) !== radiusOf(doc, b));
  if (doc.radius !== before.radius || sizes) changes.push("Hiding radius changed");
  if (
    !isSame(
      savedAccessibilityRule(doc.stationRules.accessibility),
      savedAccessibilityRule(before.stationRules.accessibility),
    ) ||
    differing((a, b) => !isSame(a.accessDecision, b.accessDecision))
  ) {
    changes.push("Step-free accessibility changed");
  }
  if (!isSame(doc.playArea, before.playArea)) changes.push("Play area changed");

  const oldLayers = new Map(before.layers.map((l) => [l.id, l]));
  for (const layer of doc.layers) {
    const was = oldLayers.get(layer.id);
    oldLayers.delete(layer.id);
    if (!was) changes.push(`${layer.name} added`);
    else if (!isSame(was, layer)) changes.push(`${layer.name} changed`);
  }
  for (const layer of oldLayers.values()) changes.push(`${layer.name} removed`);
  if (String(doc.radars) !== String(before.radars)) changes.push("Radars changed");
  for (const [key, name] of [
    ["thermometer", "Thermometer"],
    ["stationNameLength", "Station name length"],
  ] as const) {
    if (doc[key] !== before[key]) changes.push(`${name} ${doc[key] ? "added" : "removed"}`);
  }
  return changes;
}
