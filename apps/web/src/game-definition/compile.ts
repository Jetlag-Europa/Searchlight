import {
  deriveFeatureQuestionId,
  type DistanceRadius,
  type DistanceUnit,
  type GameDefinition,
  type QuestionDefinition,
  resolveGameDefinitionId,
} from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { FeatureCollection, MultiPolygon, Polygon } from "geojson";

export interface CompiledHidingZone {
  id: string | number;
  name: string;
  tier?: string;
  /** The station, or for a polygon zone a point inside it. */
  coordinates: [number, number];
  /** A polygon zone's own area. A station's zone is a circle of `radius`. */
  area?: Polygon | MultiPolygon;
  radius: DistanceRadius;
}

export interface CompiledGame {
  definition: GameDefinition;
  gameId: string;
  name: string;
  size: "small" | "medium" | "large";
  center: [number, number];
  bounds: [number, number, number, number];
  playArea: FeatureCollection<Polygon | MultiPolygon>;
  hidingZones: {
    kind: "points" | "polygons";
    features: FeatureCollection;
    stations?: CompiledHidingZone[];
    /** The game-wide radius, before tier and per-zone overrides. */
    baseRadius: DistanceRadius;
  };
  datasets: Record<string, any>;
  questions: QuestionDefinition[];
  questionMap: Map<string, QuestionDefinition>;
}

/** A layer's geometry family, from its first feature with a known type. */
export function detectFeatureGeometry(feat: any): "polygons" | "lines" | "points" {
  if (feat.data && typeof feat.data === "object") {
    const fc = feat.data as any;
    if (fc.type === "FeatureCollection" && Array.isArray(fc.features)) {
      for (const f of fc.features) {
        const type = f?.geometry?.type;
        if (type === "Polygon" || type === "MultiPolygon") return "polygons";
        if (type === "LineString" || type === "MultiLineString") return "lines";
        if (type === "Point") return "points";
      }
    }
  }
  return "points";
}

const isPositiveFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

const isDistanceUnit = (unit: unknown): unit is DistanceUnit =>
  unit === "meters" || unit === "kilometers" || unit === "miles";

function normalizeZoneName(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" || typeof raw === "boolean") return String(raw);
  return undefined;
}

function normalizeZoneId(raw: unknown): string | number | undefined {
  if (typeof raw === "string") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  return undefined;
}

function parseZoneRadius(raw: unknown, defaultUnit: DistanceUnit): DistanceRadius | undefined {
  if (isPositiveFinite(raw)) {
    return { value: raw, unit: defaultUnit };
  }
  if (raw && typeof raw === "object") {
    const candidate = raw as { value?: unknown; unit?: unknown };
    if (isPositiveFinite(candidate.value) && isDistanceUnit(candidate.unit)) {
      return { value: candidate.value, unit: candidate.unit };
    }
  }
  return undefined;
}

export function compileGameDefinition(definition: GameDefinition): CompiledGame {
  const gameId = resolveGameDefinitionId(definition);
  const size = definition.size ?? "medium";
  const unit = definition.unit ?? definition.hidingZones?.unit ?? "meters";
  const baseRadiusValue = definition.hidingZones?.radius ?? 400;
  const baseRadius: DistanceRadius = { value: baseRadiusValue, unit };
  const tierOverrides = definition.hidingZones?.tierOverrides ?? {};

  const resolveTierRadius = (tier: string | undefined): DistanceRadius | undefined => {
    if (!tier || !Object.hasOwn(tierOverrides, tier)) {
      return undefined;
    }
    const value = tierOverrides[tier];
    return isPositiveFinite(value) ? { value, unit } : undefined;
  };

  // 1. Process Hiding Zones
  const stations: CompiledHidingZone[] = [];
  const rawFeatures = (definition.hidingZones?.features as any)?.features || [];

  // Unnamed zones are numbered among their own kind, so a game's areas don't
  // renumber its stations.
  let stationCount = 0;
  let areaCount = 0;

  for (const feat of rawFeatures) {
    const isArea = feat.geometry?.type === "Polygon" || feat.geometry?.type === "MultiPolygon";
    const ordinal = (isArea ? areaCount : stationCount) + 1;
    const normalizedName = normalizeZoneName(feat.properties?.name);
    const zId =
      normalizeZoneId(feat.id) ??
      normalizedName ??
      (isArea ? `area-${ordinal}` : `zone-${ordinal}`);
    const name = normalizedName ?? (isArea ? `Area ${ordinal}` : `Station ${ordinal}`);
    // tierOverrides keys are strings; a numeric tier (1) selects the "1" key,
    // here and in the zone sidebar alike.
    const rawTier = feat.properties?.tier;
    const tier = rawTier == null ? undefined : String(rawTier);

    const effectiveRadius =
      parseZoneRadius(feat.properties?.radius, unit) ?? resolveTierRadius(tier) ?? baseRadius;

    if (feat.geometry?.type === "Point") {
      stationCount++;
      stations.push({
        id: zId,
        name,
        tier,
        coordinates: feat.geometry.coordinates as [number, number],
        radius: effectiveRadius,
      });
    } else if (isArea) {
      areaCount++;
      stations.push({
        id: zId,
        name,
        tier,
        coordinates: turf.pointOnFeature(feat).geometry.coordinates as [number, number],
        area: feat.geometry,
        radius: effectiveRadius,
      });
    }
  }

  // 2. Build Datasets from features. Each layer is keyed by its position, since
  // differently named layers can share a slug.
  const datasets: Record<string, any> = {};
  const datasetId = (index: number) => `layer-${index}`;
  definition.features?.forEach((feat, index) => {
    if (feat.data) {
      datasets[datasetId(index)] = {
        kind: "inline",
        features: feat.data,
        noOverlaps: feat.noOverlaps === true,
      };
    }
  });

  // 3. Synthesize Questions from radars, thermometer, features and station
  // name length. A game offers only the questions it declares; nothing is
  // enabled by default.
  const questions: QuestionDefinition[] = [];

  // Radar: one question, asked at any radius. The declared radii (or the base
  // hiding radius for `radars: true`) are where a new radar starts and the
  // card's quick picks.
  const radarValues = Array.isArray(definition.radars)
    ? [...new Set(definition.radars)]
    : definition.radars === true
      ? [baseRadiusValue]
      : [];
  if (radarValues.length) {
    const radii = radarValues.map((value): DistanceRadius => ({ value, unit }));
    const presets = radii.map(formatRadius).join(", ");
    questions.push({
      id: "radius",
      family: "radius",
      label:
        radii.length > 1
          ? `Radar: any radius (presets ${presets})`
          : `Radar: any radius (starts at ${presets})`,
      defaults: { radii, within: true },
      evaluator: { operator: "radius" },
    });
  }

  if (definition.weather === true) {
    questions.push({
      id: "weather",
      family: "weather",
      label: "Weather",
      evaluator: { operator: "weather" },
    });
  }

  // Thermometer
  if (definition.thermometer === true) {
    questions.push({
      id: "thermometer",
      family: "thermometer",
      label: "Thermometer",
      defaults: { warmer: true },
      evaluator: { operator: "thermometer" },
    });
  }

  // Feature-based questions
  if (definition.features) {
    for (const [index, feat] of definition.features.entries()) {
      const geomKind = detectFeatureGeometry(feat);
      const source = { kind: "dataset", datasetId: datasetId(index) } as const;

      if (feat.enabledFor.includes("matching")) {
        let operator = "nearest-feature-match";
        let label = /^nearest\b/i.test(feat.name) ? feat.name : `Nearest ${feat.name}`;
        if (geomKind === "polygons") {
          operator = "containing-region-match";
          label = /^same\b/i.test(feat.name) ? feat.name : `Same ${feat.name}`;
        }

        questions.push({
          id: deriveFeatureQuestionId("matching", feat.name),
          family: "matching",
          label,
          group: "Matching",
          defaults: { same: true },
          evaluator: { operator, source },
        });
      }

      if (feat.enabledFor.includes("measuring")) {
        let operator = "nearest-feature-distance";
        let label = `Distance to ${feat.name}`;
        if (geomKind === "polygons") {
          operator = "distance-to-containing-region-boundary";
          label = /boundary|border/i.test(feat.name)
            ? `Distance to ${feat.name}`
            : `Distance to ${feat.name} Boundary`;
        } else if (geomKind === "lines") {
          operator = "distance-to-lines";
          label = `Distance to ${feat.name}`;
        }

        questions.push({
          id: deriveFeatureQuestionId("measuring", feat.name),
          family: "measuring",
          label,
          group: "Measuring",
          defaults: { hiderCloser: true },
          evaluator: { operator, source },
        });
      }

      if (feat.enabledFor.includes("tentacle") && geomKind === "points") {
        const label = /^tentacles?\b/i.test(feat.name) ? feat.name : `Tentacles: ${feat.name}`;
        questions.push({
          id: deriveFeatureQuestionId("tentacle", feat.name),
          family: "tentacle",
          label,
          group: "Tentacles",
          defaults: { radius: baseRadius },
          evaluator: { operator: "tentacle-nearest-feature", source },
        });
      }
    }
  }

  // Station Name Length: answered from the zones' names (stationNameLength.ts).
  if (definition.stationNameLength === true) {
    questions.push({
      id: "station-name-length",
      family: "matching",
      label: "Station Name Length",
      evaluator: { operator: "station-name-length" },
    });
  }

  const questionMap = new Map<string, QuestionDefinition>();
  for (const q of questions) {
    questionMap.set(q.id, q);
  }

  // 4. Calculate bounds if not explicitly provided
  let bounds = definition.map.bounds;
  if (!bounds) {
    let [minLng, maxLng, minLat, maxLat] = [
      definition.map.center[0],
      definition.map.center[0],
      definition.map.center[1],
      definition.map.center[1],
    ];
    const extend = ([west, south, east, north]: number[]) => {
      minLng = Math.min(minLng, west);
      maxLng = Math.max(maxLng, east);
      minLat = Math.min(minLat, south);
      maxLat = Math.max(maxLat, north);
    };
    // The play area, which the map starts as, and every zone.
    if (definition.map.playArea?.features?.length) {
      extend(turf.bbox(definition.map.playArea as FeatureCollection, { recompute: true }));
    }
    for (const s of stations) {
      extend(
        s.area ? turf.bbox(s.area, { recompute: true }) : [...s.coordinates, ...s.coordinates],
      );
    }
    const margin = 0.05;
    bounds = [minLng - margin, minLat - margin, maxLng + margin, maxLat + margin];
  }

  return {
    definition,
    gameId,
    name: definition.name,
    size,
    center: definition.map.center,
    bounds,
    playArea: definition.map.playArea as FeatureCollection<Polygon | MultiPolygon>,
    hidingZones: {
      kind: stations.some((s) => !s.area) ? "points" : "polygons",
      features: definition.hidingZones?.features as FeatureCollection,
      stations,
      baseRadius,
    },
    datasets,
    questions,
    questionMap,
  };
}

/**
 * The radii a game's radar questions start at, in declaration order: its
 * `radars` entries, or the base hiding radius for `radars: true`. Empty when
 * the game declares no radar.
 */
export function radarRadii(compiled: Pick<CompiledGame, "questionMap">): DistanceRadius[] {
  const radar = compiled.questionMap.get("radius");
  return (radar?.defaults?.radii as DistanceRadius[] | undefined) ?? [];
}

const UNIT_ABBREVIATIONS: Record<DistanceRadius["unit"], string> = {
  meters: "m",
  kilometers: "km",
  miles: "mi",
};

/** A radius for people: 500 meters -> "500 m", 2000 meters -> "2 km". */
export const formatRadius = ({ value, unit }: DistanceRadius) =>
  unit === "meters" && value >= 1000 && value % 100 === 0
    ? `${value / 1000} km`
    : `${value} ${UNIT_ABBREVIATIONS[unit]}`;
