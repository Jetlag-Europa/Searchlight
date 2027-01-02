import type { DistanceUnit, GameDefinition, HidingZoneFeature } from "@searchlight/shared";

import {
  readAccessibilityRule,
  readSavedStationAccessibility,
  readStationAccessDecision,
} from "@/lib/creator/accessibility";
import { readRule } from "@/lib/creator/departures";
import { showDistance } from "@/lib/creator/distance";
import { type GeometryFamily, sumFeatureVertices } from "@/lib/creator/geometry/shapes";
import type { LegacyDraft } from "@/lib/creator/handoff";
import type { CreatorReplaceTarget } from "@/lib/creator/handoff";
import { decodeImportedText } from "@/lib/creator/import/text";
import { convertDistanceUnit, inferLayerColor, inferLayerIcon } from "@/lib/creator/presets";
import { emptyDoc, newMapId } from "@/lib/creator/state/defaults";
import type { CreatorDoc, Layer, Place, Station } from "@/lib/creator/state/doc";

function familyOf(geometryType: string | undefined): GeometryFamily {
  if (geometryType === undefined || geometryType.endsWith("Point")) return "points";
  return geometryType.endsWith("LineString") ? "lines" : "polygons";
}

const nameOf = (properties: Record<string, unknown> | null | undefined, fallback: string) =>
  (typeof properties?.name === "string" && decodeImportedText(properties.name)) || fallback;

type Sizes = Pick<CreatorDoc, "radius" | "tiers" | "unit">;

/**
 * The name of a station's zone size. A radius of its own wins over its tier, and
 * joins the map's sizes here: they are what the Creator shows and changes.
 */
function sizeNameOf(properties: Record<string, unknown>, sizes: Sizes): string | undefined {
  const { tier, radius } = properties;
  const own =
    typeof radius === "object" && radius !== null && "value" in radius && "unit" in radius
      ? convertDistanceUnit(Number(radius.value), radius.unit as DistanceUnit, sizes.unit)
      : radius;
  if (typeof own !== "number" || !(own > 0)) return tier == null ? undefined : String(tier);
  if (own === sizes.radius) return undefined;
  const known = Object.keys(sizes.tiers).find((name) => sizes.tiers[name] === own);
  if (known) return known;
  const base = showDistance(own, sizes.unit);
  let name = base;
  for (let n = 2; name in sizes.tiers; n++) name = `${base} (${n})`;
  sizes.tiers[name] = own;
  return name;
}

/** A game to change further. Its stations and places count as chosen by hand, so no rule drops them. */
export function docFromGame(
  game: GameDefinition,
  replaces: CreatorReplaceTarget | null = null,
): CreatorDoc {
  const mapId = newMapId();
  const unit = game.unit ?? game.hidingZones.unit ?? "meters";
  const base = emptyDoc(game.size, unit);
  const sizes: Sizes = {
    // What the game itself takes for it, whatever is usual for a new map.
    radius: game.hidingZones.radius ?? 400,
    tiers: { ...game.hidingZones.tierOverrides },
    unit,
  };
  const accessibility = readAccessibilityRule(game.hidingZones.accessibility);
  const stations: Station[] = [];
  const extraZones: HidingZoneFeature[] = [];
  game.hidingZones.features.features.forEach((f, i) => {
    if (f.geometry.type !== "Point") {
      extraZones.push(f);
      return;
    }
    const properties: Record<string, unknown> = { ...f.properties };
    const tier = sizeNameOf(properties, sizes);
    const savedAccessibility = readSavedStationAccessibility(properties.accessibility);
    const accessDecision = readStationAccessDecision(
      properties.accessibility,
      accessibility?.requirement,
    );
    delete properties.radius;
    // Strip saved accessibility snapshot from originalProperties so disabling the rule never
    // re-exports stale data while keeping savedAccessibility as a fallback until live lookup lands.
    delete properties.accessibility;
    stations.push({
      uid: `${mapId}-s${i}`,
      name: nameOf(f.properties, `Station ${i + 1}`),
      lng: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
      ...(tier !== undefined && { tier }),
      ...(accessDecision && { accessDecision }),
      ...(savedAccessibility && { savedAccessibility }),
      enabled: true,
      custom: true,
      originalId: f.id,
      originalProperties: f.properties ? properties : undefined,
    });
  });
  const layers = (game.features ?? []).map((feature, i): Layer => {
    const family = familyOf(feature.data.features[0]?.geometry.type);
    const items = feature.data.features.map(
      (f, n): Place => ({
        uid: `${mapId}-f${i}-${n}`,
        name: nameOf(f.properties, `${feature.name} ${n + 1}`),
        geometry: f.geometry,
        enabled: true,
        pinned: true,
        originalId: f.id,
        originalProperties: f.properties ? { ...f.properties } : undefined,
      }),
    );
    return {
      id: `${mapId}-l${i}`,
      name: decodeImportedText(feature.name),
      family,
      enabledFor: [...feature.enabledFor],
      color: feature.color ?? inferLayerColor(feature.name, i),
      ...(family === "points" && { icon: feature.icon ?? inferLayerIcon(feature.name) }),
      ...(feature.kmlFolder && { kmlFolder: feature.kmlFolder }),
      noOverlaps: feature.noOverlaps === true,
      items,
      vertexCount: sumFeatureVertices(items),
    };
  });
  const departures = readRule(game.hidingZones.departures);
  const doc: CreatorDoc = {
    ...base,
    mapId,
    name: decodeImportedText(game.name),
    customId: game.id ?? "",
    ...sizes,
    radars: game.radars ?? false,
    thermometer: Boolean(game.thermometer),
    stationNameLength: Boolean(game.stationNameLength),
    playArea: game.map.playArea,
    stations,
    // The kinds of transport of its stations aren't known; adding one downloads just that.
    stationRules: {
      ...base.stationRules,
      modes: [],
      ...(departures && { departures }),
      ...(accessibility && { accessibility }),
    },
    extraZones,
    layers,
    preserved: {
      serverId: game.serverId,
      revision: game.revision,
      visibility: game.visibility,
      bounds: game.map.bounds,
      center: game.map.center,
    },
  };
  return { ...doc, replaces: replaces && { ...replaces, before: doc } };
}

/** The map an older version saved. */
export function docFromLegacyDraft(d: LegacyDraft): CreatorDoc {
  const base = emptyDoc(d.scale, d.unit);
  const radars = d.radarsText
    .split(/[,\s]+/)
    .map(Number)
    .filter((n) => n > 0);
  return {
    ...base,
    name: d.gameName,
    customId: d.customId,
    radius: d.hidingRadius,
    tiers: d.tierOverrides,
    radars: d.radarMode === "off" ? false : radars.length > 0 ? radars : true,
    thermometer: d.thermometer,
    stationNameLength: d.stationNameLength ?? false,
    playArea: d.playArea,
    // They were picked under other rules, so keep each as it was.
    stations: d.stations.map((s) =>
      s.enabled ? { ...s, pinned: true } : { ...s, removed: true, off: "user" as const },
    ),
    stationRules: {
      modes: d.stationTypes ?? base.stationRules.modes,
      spacing: d.minStationSpacingMeters ?? 0,
      keepRail: d.thinBusOnly ?? true,
    },
    extraZones: d.extraHidingZones,
    layers: d.layers.map(({ selected, osmFilter, ...l }) => ({
      ...l,
      enabledFor: selected ? l.enabledFor : [],
      ...(osmFilter && { source: { key: `osm:${osmFilter}` } }),
      items: l.items.map((p) =>
        p.enabled ? { ...p, pinned: true } : { ...p, removed: true, off: "user" as const },
      ),
    })),
    englishNames: d.preferEnglishName,
    kml: {
      maxLayers: d.maxKmlLayers,
      playArea: d.includePlayAreaKml,
      circles: d.includeCirclesKml,
    },
    preserved: d.preservedMetadata,
    replaces: d.replaceTarget ?? null,
  };
}
