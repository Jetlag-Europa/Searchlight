import type { GameDefinition, HidingZoneFeature } from "@searchlight/shared";

import { type GeometryFamily, sumFeatureVertices } from "@/lib/creator/geometry/shapes";
import type { LegacyDraft } from "@/lib/creator/handoff";
import type { CreatorReplaceTarget } from "@/lib/creator/handoff";
import { decodeImportedText } from "@/lib/creator/import/text";
import { inferLayerColor, inferLayerIcon } from "@/lib/creator/presets";
import { emptyDoc, newMapId } from "@/lib/creator/state/defaults";
import type { CreatorDoc, Layer, Place, Station } from "@/lib/creator/state/doc";

function familyOf(geometryType: string | undefined): GeometryFamily {
  if (geometryType === undefined || geometryType.endsWith("Point")) return "points";
  return geometryType.endsWith("LineString") ? "lines" : "polygons";
}

const nameOf = (properties: Record<string, unknown> | null | undefined, fallback: string) =>
  (typeof properties?.name === "string" && decodeImportedText(properties.name)) || fallback;

/** A game to change further. Its stations and places count as chosen by hand, so no rule drops them. */
export function docFromGame(
  game: GameDefinition,
  replaces: CreatorReplaceTarget | null = null,
): CreatorDoc {
  const mapId = newMapId();
  const stations: Station[] = [];
  const extraZones: HidingZoneFeature[] = [];
  game.hidingZones.features.features.forEach((f, i) => {
    if (f.geometry.type !== "Point") {
      extraZones.push(f);
      return;
    }
    const tier = f.properties?.tier;
    stations.push({
      uid: `${mapId}-s${i}`,
      name: nameOf(f.properties, `Station ${i + 1}`),
      lng: f.geometry.coordinates[0],
      lat: f.geometry.coordinates[1],
      ...(tier !== undefined && tier !== null && { tier: String(tier) }),
      enabled: true,
      custom: true,
      originalId: f.id,
      originalProperties: f.properties ? { ...f.properties } : undefined,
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
  const unit = game.unit ?? game.hidingZones.unit ?? "meters";
  const base = emptyDoc(game.size, unit);
  const doc: CreatorDoc = {
    ...base,
    mapId,
    name: decodeImportedText(game.name),
    customId: game.id ?? "",
    radius: game.hidingZones.radius ?? base.radius,
    tiers: { ...game.hidingZones.tierOverrides },
    radars: game.radars ?? false,
    thermometer: Boolean(game.thermometer),
    stationNameLength: Boolean(game.stationNameLength),
    playArea: game.map.playArea,
    stations,
    // The kinds of transport of its stations aren't known; adding one downloads just that.
    stationRules: { ...base.stationRules, modes: [] },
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
    customEndpoint: d.customEndpoint,
    kml: {
      maxLayers: d.maxKmlLayers,
      playArea: d.includePlayAreaKml,
      circles: d.includeCirclesKml,
    },
    preserved: d.preservedMetadata,
    replaces: d.replaceTarget ?? null,
  };
}
