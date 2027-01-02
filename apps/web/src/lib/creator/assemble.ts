import {
  type Bounds,
  CASUAL_SERVER_ID,
  deriveFeatureQuestionId,
  type DistanceUnit,
  type FeatureEnabledFor,
  type FeatureIcon,
  GAME_DEFINITION_SCHEMA_URL,
  type GameDefinition,
  type GameFeature,
  type HidingZoneFeature,
  type PlayAreaFeatureCollection,
  type SavedAccessibilityRule,
  type SavedDepartureRule,
} from "@searchlight/shared";

import { type AccessibilityRule, savedStationAccessibility } from "@/lib/creator/accessibility";
import { round6 } from "@/lib/creator/geometry/positions";
import type { GeometryFamily } from "@/lib/creator/geometry/shapes";
import { boundsToShow, expandBoundsKm } from "@/lib/creator/playArea";
import type { GameScale, StationTypeId } from "@/lib/creator/presets";
import type { CreatorGeoFeatureItem } from "@/lib/creator/sources/types";
import type { CreatorPointItem } from "@/lib/creator/sources/types";

/** Where a question's places or shapes come from. */
export interface LayerSource {
  /**
   * What was downloaded; a map has at most one question per key. A category's
   * id ("museum"), "regions:<level>", "osm:<tag filter>" or "file:<name>".
   */
  key: string;
  /** How far the shapes may stray from the original, in meters. */
  toleranceMeters?: number;
  /** Also takes places this far outside the play area. */
  marginKm?: number;
}

/** What a set of questions is about: museums, districts, a coastline. */
export interface CreatorGeometryLayer {
  id: string;
  name: string;
  family: GeometryFamily;
  /** The kinds of question asked about it. None: it stays on the map being made, but out of the game. */
  enabledFor: FeatureEnabledFor[];
  color: string;
  /** Stored in .game.json and mapped to a My Maps icon on KML export. */
  icon?: FeatureIcon;
  noOverlaps?: boolean;
  source?: LayerSource;
  /** Still what the play area before this one had: the download for this one is to come, or failed. */
  isOutdated?: boolean;
  /** Uses this many places at most, the best known first. */
  limit?: number;
  /** Which of a KML file's folders it shares when there are more questions than folders. */
  kmlGroup?: string;
  /** KML folder chosen by hand, kept in `.game.json`. */
  kmlFolder?: string;
  items: CreatorGeoFeatureItem[];
  vertexCount: number;
}

export interface PreservedGameMetadata {
  serverId?: string;
  revision?: number;
  visibility?: GameDefinition["visibility"];
  bounds?: Bounds;
  center?: [number, number];
}

export interface CreatorDraftInput {
  name: string;
  id?: string;
  size: GameScale;
  unit: DistanceUnit;
  hidingRadius: number;
  tierOverrides: Record<string, number>;
  radars: boolean | number[];
  thermometer: boolean;
  stationNameLength?: boolean;
  playArea: PlayAreaFeatureCollection;
  stations: readonly CreatorPointItem[];
  /** Non-point hiding zone features (e.g. Polygon zones) preserved from a loaded .game.json. */
  extraHidingZones?: readonly HidingZoneFeature[];
  /** Server/visibility/map metadata preserved when editing an existing .game.json. */
  preservedMetadata?: PreservedGameMetadata | null;
  layers: readonly CreatorGeometryLayer[];
  /** How often something has to leave a station, to check it again later. */
  departures?: SavedDepartureRule;
  /** Step-free accessibility filter rule saved in `hidingZones.accessibility`. */
  accessibility?: SavedAccessibilityRule;
  /** Active rule & mode context for emitting compact per-station accessibility properties. */
  accessibilityContext?: {
    rule?: AccessibilityRule;
    activeModes: readonly StationTypeId[];
    coveredModes?: readonly StationTypeId[];
  };
  /** Ids that no zone, or place of a layer (by its id), without one of its own may get. */
  takenIds?: { zones: readonly (string | number)[]; places: Map<string, (string | number)[]> };
}

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;

function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** A letter that `slugify` drops. Those of Latin names look like a typo, not like nothing. */
const LOST_LETTER = /(?![\p{Script=Latin}\p{Lm}])\p{L}/u;

/** Always the same few letters for the same text (FNV-1a). */
function shortHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const char of text) hash = Math.imul(hash ^ char.codePointAt(0)!, 0x01000193);
  return (hash >>> 0).toString(36);
}

/** A game's id from its name: "zurich", "2026-1k2j3h" for "東京 2026". */
function gameIdOf(name: string): string {
  const slug = slugify(name);
  if (slug && !LOST_LETTER.test(name)) return slug;
  return `${slug || "game"}-${shortHash(name.normalize("NFC").toLowerCase())}`;
}

export function layerSlugOf(name: string): string {
  return slugify(name.trim());
}

/** The kinds of question about it that are in the game: none without places, no tentacles to shapes. */
export function playedKinds({
  family,
  enabledFor,
  items,
}: Pick<CreatorGeometryLayer, "family" | "enabledFor" | "items">): FeatureEnabledFor[] {
  if (!items.some((item) => item.enabled)) return [];
  return enabledFor.filter((kind) => kind !== "tentacle" || family === "points");
}

/**
 * Checks selected feature layers using the same uniqueness rules as shared
 * `validateGameDefinition`: unique exact names, non-empty ASCII question IDs,
 * and unique `(kind, slug)` question IDs across layers.
 */
export function validateCreatorLayers(
  layers: readonly Pick<CreatorGeometryLayer, "name" | "enabledFor">[],
): string[] {
  const errors: string[] = [];
  const seenNames = new Set<string>();
  const seenQuestionIds = new Map<string, string>();
  for (const layer of layers) {
    if (layer.enabledFor.length === 0) continue;
    const trimmed = layer.name.trim();
    if (!trimmed) {
      errors.push('Layer "(unnamed)" must include at least one ASCII letter or digit (a–z, 0–9).');
      continue;
    }
    if (seenNames.has(trimmed)) {
      errors.push(`Duplicate layer name "${trimmed}"; every layer needs its own name.`);
    }
    seenNames.add(trimmed);

    const slug = slugify(trimmed);
    if (!slug) {
      errors.push(`Layer "${trimmed}" must include at least one ASCII letter or digit (a–z, 0–9).`);
      continue;
    }
    for (const kind of layer.enabledFor) {
      const qId = deriveFeatureQuestionId(kind, trimmed);
      const existing = seenQuestionIds.get(qId);
      if (existing && existing !== trimmed) {
        errors.push(
          `Layer "${trimmed}" collides with "${existing}" on question ID "${qId}". Rename one of them.`,
        );
      } else {
        seenQuestionIds.set(qId, trimmed);
      }
    }
  }
  return errors;
}

function uniqueId(name: string, fallback: string, seen: Set<string>): string {
  const base = slugify(name) || fallback;
  let candidate = base;
  let n = 2;
  while (seen.has(candidate)) {
    candidate = `${base}-${n++}`;
  }
  seen.add(candidate);
  return candidate;
}

/** So that nobody else gets the id of an item that is switched off, or gone. */
function reserve(
  ids: Set<string>,
  items: readonly { originalId?: string | number }[],
  taken: readonly (string | number)[] = [],
): void {
  for (const { originalId } of items) if (originalId !== undefined) ids.add(String(originalId));
  for (const id of taken) ids.add(String(id));
}

/**
 * Assembles a canonical, schema-valid Searchlight GameDefinition from the
 * Map Creator's state. Only enabled stations and enabled features in selected
 * layers are emitted.
 */
export function assembleGameDefinition(draft: CreatorDraftInput): GameDefinition {
  const trimmedName = draft.name.trim() || "Untitled Game";
  const resolvedId = slugify(draft.id?.trim() || "") || gameIdOf(trimmedName);

  const rawBounds = boundsToShow(draft.playArea, draft.stations);
  const bounds: Bounds | undefined =
    draft.preservedMetadata?.bounds ?? (rawBounds ? expandBoundsKm(rawBounds, 0.5) : undefined);
  const center: [number, number] = draft.preservedMetadata?.center
    ? [round6(draft.preservedMetadata.center[0]), round6(draft.preservedMetadata.center[1])]
    : rawBounds
      ? [round6((rawBounds[0] + rawBounds[2]) / 2), round6((rawBounds[1] + rawBounds[3]) / 2)]
      : bounds
        ? [round6((bounds[0] + bounds[2]) / 2), round6((bounds[1] + bounds[3]) / 2)]
        : [0, 0];

  const zoneIds = new Set<string>();
  const activeTierKeys = new Set<string>();
  const zoneFeatures: HidingZoneFeature[] = [];

  // Claim every loaded zone's original ID (both point and polygon zones) up front
  // so newly added stations never steal or duplicate an existing zone ID.
  const claimedOriginalIds = new Set<string>();
  for (const extra of draft.extraHidingZones ?? []) {
    if (extra.id !== undefined) {
      zoneIds.add(String(extra.id));
      claimedOriginalIds.add(String(extra.id));
    }
  }
  const stationResolvedOriginalIds = new Map<CreatorPointItem, string | number>();
  for (const station of draft.stations) {
    if (!station.enabled || station.originalId === undefined) continue;
    const key = String(station.originalId);
    if (key && !claimedOriginalIds.has(key)) {
      claimedOriginalIds.add(key);
      zoneIds.add(key);
      stationResolvedOriginalIds.set(station, station.originalId);
    }
  }
  reserve(zoneIds, draft.stations, draft.takenIds?.zones);

  for (const station of draft.stations) {
    if (!station.enabled) continue;
    const baseProps: Record<string, unknown> = station.originalProperties
      ? { ...station.originalProperties }
      : {};
    baseProps.name = station.name.trim() || "Station";
    const tier = station.tier?.trim();
    if (tier) {
      // Preserve numeric tier type if it came from a loaded .game.json unchanged.
      const origTier = station.originalProperties?.tier;
      baseProps.tier = typeof origTier === "number" && String(origTier) === tier ? origTier : tier;
      if (Number.isFinite(draft.tierOverrides[tier]) && draft.tierOverrides[tier] > 0) {
        activeTierKeys.add(tier);
      }
    } else {
      delete baseProps.tier;
    }
    // Always clear stale accessibility metadata before optionally writing current compact state.
    delete baseProps.accessibility;
    if (draft.accessibilityContext) {
      const accessProp = savedStationAccessibility(
        station,
        draft.accessibilityContext.rule,
        new Set(draft.accessibilityContext.activeModes),
        draft.accessibilityContext.coveredModes,
      );
      if (accessProp) baseProps.accessibility = accessProp;
    }
    const preservedId = stationResolvedOriginalIds.get(station);
    const id: string | number =
      preservedId !== undefined ? preservedId : uniqueId(station.name, "zone", zoneIds);
    zoneFeatures.push({
      type: "Feature",
      id,
      geometry: {
        type: "Point",
        coordinates: [round6(station.lng), round6(station.lat)],
      },
      properties: baseProps,
    });
  }

  for (const extra of draft.extraHidingZones ?? []) {
    const extraTier =
      extra.properties?.tier !== undefined && extra.properties?.tier !== null
        ? String(extra.properties.tier).trim()
        : "";
    if (
      extraTier &&
      Number.isFinite(draft.tierOverrides[extraTier]) &&
      draft.tierOverrides[extraTier] > 0
    ) {
      activeTierKeys.add(extraTier);
    }
    zoneFeatures.push(extra);
  }

  const usedTierOverrides: Record<string, number> = {};
  for (const key of activeTierKeys) {
    usedTierOverrides[key] = draft.tierOverrides[key];
  }

  const features: GameFeature[] = [];
  const seenLayerNames = new Set<string>();
  const seenQuestionIds = new Set<string>();

  for (const geoLayer of draft.layers) {
    const allowedKinds = playedKinds(geoLayer);
    if (allowedKinds.length === 0) continue;
    const activeItems = geoLayer.items.filter((item) => item.enabled);
    const layerName = geoLayer.name.trim();
    const layerSlug = slugify(layerName);
    if (!layerSlug || seenLayerNames.has(layerName)) continue;
    const qIds = allowedKinds.map((k) => deriveFeatureQuestionId(k, layerName));
    if (qIds.some((id) => seenQuestionIds.has(id))) continue;
    seenLayerNames.add(layerName);
    qIds.forEach((id) => seenQuestionIds.add(id));

    const itemIds = new Set<string>();
    const preservedItemIds = new Map<(typeof activeItems)[number], string | number>();
    for (const item of activeItems) {
      if (item.originalId === undefined) continue;
      const key = String(item.originalId);
      if (key && !itemIds.has(key)) {
        itemIds.add(key);
        preservedItemIds.set(item, item.originalId);
      }
    }
    reserve(itemIds, geoLayer.items, draft.takenIds?.places.get(geoLayer.id));
    features.push({
      name: layerName,
      enabledFor: allowedKinds,
      ...(geoLayer.family === "polygons" && geoLayer.noOverlaps && { noOverlaps: true }),
      ...(HEX_COLOR_RE.test(geoLayer.color) && { color: geoLayer.color }),
      ...(geoLayer.family === "points" && geoLayer.icon && { icon: geoLayer.icon }),
      ...(geoLayer.kmlFolder?.trim() && {
        kmlFolder: geoLayer.kmlFolder.trim().slice(0, 100),
      }),
      data: {
        type: "FeatureCollection",
        features: activeItems.map((item) => {
          const baseProps: Record<string, unknown> = item.originalProperties
            ? { ...item.originalProperties }
            : {};
          baseProps.name = item.name.trim() || layerName;
          const preservedId = preservedItemIds.get(item);
          return {
            type: "Feature",
            id: preservedId !== undefined ? preservedId : uniqueId(item.name, "feature", itemIds),
            geometry: item.geometry,
            properties: baseProps,
          };
        }),
      },
    });
  }

  const definition: GameDefinition = {
    $schema: GAME_DEFINITION_SCHEMA_URL,
    id: resolvedId,
    ...(typeof draft.preservedMetadata?.revision === "number" && {
      revision: draft.preservedMetadata.revision,
    }),
    name: trimmedName.slice(0, 120),
    serverId: draft.preservedMetadata?.serverId || CASUAL_SERVER_ID,
    ...(draft.preservedMetadata?.visibility && {
      visibility: draft.preservedMetadata.visibility,
    }),
    size: draft.size,
    unit: draft.unit,
    map: {
      center,
      ...(bounds && { bounds }),
      playArea: draft.playArea,
    },
    hidingZones: {
      radius: draft.hidingRadius > 0 ? draft.hidingRadius : 400,
      unit: draft.unit,
      ...(Object.keys(usedTierOverrides).length > 0 && {
        tierOverrides: usedTierOverrides,
      }),
      ...(draft.departures && { departures: draft.departures }),
      ...(draft.accessibility && { accessibility: draft.accessibility }),
      features: {
        type: "FeatureCollection",
        features: zoneFeatures,
      },
    },
    radars: Array.isArray(draft.radars)
      ? draft.radars.filter((r) => Number.isFinite(r) && r > 0)
      : Boolean(draft.radars),
    thermometer: Boolean(draft.thermometer),
    // Only when on: validators from before the flag reject the key.
    ...(draft.stationNameLength && { stationNameLength: true }),
    ...(features.length > 0 && { features }),
  };

  // An empty radar array is schema-invalid (`minItems: 1`): turn radars off.
  if (Array.isArray(definition.radars) && definition.radars.length === 0) {
    definition.radars = false;
  }

  return definition;
}
