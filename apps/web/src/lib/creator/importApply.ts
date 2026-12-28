import type {
  FeatureEnabledFor,
  GeoJsonGeometry,
  PlayAreaFeatureCollection,
  Position,
} from "@searchlight/shared";
import * as turf from "@turf/turf";

import { newDoc } from "@/lib/creator/build/settings";
import { CATALOGUE } from "@/lib/creator/catalogue";
import {
  buildSurroundingPlayArea,
  type GeometryFamily,
  importedFeaturesToStations,
  type ImportedRawFeature,
  type ImportedStations,
  mergeImportedByName,
  sumFeatureVertices,
  unionPolygonsToPlayArea,
} from "@/lib/creator/importFile";
import {
  type Circle,
  circleOf,
  enclosedArea,
  type ImportRow,
  type Use,
} from "@/lib/creator/importGuess";
import {
  convertDistanceUnit,
  type GameScale,
  inferLayerColor,
  inferLayerIcon,
  parseMyMapsStyleUrl,
} from "@/lib/creator/presets";
import { type CreatorAction, type CreatorDoc, type Layer, reduce } from "@/lib/creator/state/doc";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** Kilometers around the outermost stations when a file has no play area. */
const MARGIN_KM = 1;

export interface FileContent {
  name: string;
  area: PlayAreaFeatureCollection | null;
  stations: ImportedStations;
  /** The questions, for a map of a size: small ones have no "Which is closest?". */
  layersFor: (size: GameScale) => Layer[];
  /** Draws an area when the file has none: along a set of regions, or around all points. */
  makeArea: () => PlayAreaFeatureCollection | null;
}

type Shape = Extract<GeoJsonGeometry, { type: "Polygon" | "MultiPolygon" }>;

const shapesOf = ({ features }: ImportRow) => features.map((f) => f.geometry as Shape);

/** The regions whose outer border can be the play area: the smallest set that all stations are in. */
export function regionsAsArea(rows: readonly ImportRow[]): ImportRow | null {
  const spots = sizedStations(rows).map((f) => f.geometry.coordinates as Position);
  const [best] = rows
    .filter((r) => r.use === "question" && r.features[0].family === "polygons")
    .filter((row) => {
      const shapes = shapesOf(row);
      const inside = spots.filter((at) => shapes.some((shape) => pointInArea(at, shape)));
      return shapes.length > 1 && inside.length >= spots.length * 0.95;
    })
    .map((row) => ({ row, size: shapesOf(row).reduce((sum, s) => sum + turf.area(s), 0) }))
    .sort((a, b) => a.size - b.size);
  return best?.row ?? null;
}

/** Without the hairlines left between regions whose borders don't quite meet. */
function withoutSpecks(area: PlayAreaFeatureCollection): PlayAreaFeatureCollection {
  const isLarge = (ring: Position[]) => turf.area(turf.polygon([ring])) > 100_000;
  const features = area.features.map((f) => {
    const polygons =
      f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates;
    const kept = polygons
      .filter(([outer]) => isLarge(outer))
      .map(([outer, ...holes]) => [outer, ...holes.filter(isLarge)]);
    return kept.length
      ? { ...f, geometry: { type: "MultiPolygon" as const, coordinates: kept } }
      : f;
  });
  return { ...area, features };
}

const featuresFor = (rows: readonly ImportRow[], use: Use) =>
  rows.filter((r) => r.use === use).flatMap((r) => r.features);

/** Stations with the zone size drawn around them, or in the middle of a circle without one. */
function sizedStations(rows: readonly ImportRow[]): ImportedRawFeature[] {
  const circles = new Map<string, Circle[]>();
  const all: Circle[] = [];
  for (const feature of featuresFor(rows, "sizes")) {
    const circle = circleOf(feature);
    if (!circle) continue;
    all.push(circle);
    circles.set(feature.name, [...(circles.get(feature.name) ?? []), circle]);
  }
  const around = (at: Position, found: readonly Circle[]) =>
    found.find((c) => turf.distance(at, c.center, { units: "meters" }) < c.meters / 2);
  return featuresFor(rows, "stations").flatMap((feature): ImportedRawFeature[] => {
    const own = circleOf(feature);
    const at = feature.geometry.type === "Point" ? feature.geometry.coordinates : own?.center;
    if (!at) return [];
    // By name first: circles of close stations overlap.
    const circle = own ?? around(at, circles.get(feature.name) ?? []) ?? around(at, all);
    const { radius_m = circle && String(circle.meters) } = feature.attributes ?? {};
    return [
      {
        ...feature,
        family: "points",
        geometry: { type: "Point", coordinates: at },
        attributes: radius_m ? { radius_m } : undefined,
      },
    ];
  });
}

const KINDS: Record<GeometryFamily, FeatureEnabledFor[]> = {
  points: ["matching", "measuring", "tentacle"],
  polygons: ["matching", "measuring"],
  lines: ["measuring"],
};

function kindsOf(name: string, family: GeometryFamily, count: number, size: GameScale) {
  if (count === 1) return KINDS.lines;
  const category = CATALOGUE.find((c) => c.name === name && c.family === family);
  const kinds = category?.kinds ?? KINDS[family];
  const hasTentacles = (category?.tentaclesIn ?? ["medium", "large"]).includes(size);
  return kinds.filter((kind) => kind !== "tentacle" || hasTentacles);
}

/** One question per name: rows given the same one come together. */
function layersOf(rows: readonly ImportRow[], size: GameScale): Layer[] {
  const byQuestion = new Map<string, ImportRow[]>();
  for (const row of rows) {
    if (row.use !== "question") continue;
    const key = `${row.question.trim()}|${row.features[0].family}`;
    byQuestion.set(key, [...(byQuestion.get(key) ?? []), row]);
  }
  return [...byQuestion.values()].map((same, i) => {
    const [{ question, folder, features }] = same;
    const name = question.trim();
    const [{ family, styleUrl }] = features;
    const parts = same.flatMap((r) => r.features);
    const items = mergeImportedByName(parts, family).map((item) => ({ ...item, pinned: true }));
    const style = parseMyMapsStyleUrl(styleUrl);
    return {
      id: crypto.randomUUID(),
      name,
      family,
      enabledFor: kindsOf(name, family, items.length, size),
      color: style.color ?? inferLayerColor(name, i),
      ...(family === "points" && { icon: style.icon ?? inferLayerIcon(name) }),
      // So that a file for My Maps keeps the folders it came with.
      ...(rows.some((r) => r.folder === folder && r.question !== question) &&
        folder !== "(Root)" && { kmlFolder: folder }),
      items,
      vertexCount: sumFeatureVertices(items),
    };
  });
}

export function readRows(name: string, rows: readonly ImportRow[]): FileContent {
  const outlines = featuresFor(rows, "area")
    .map(enclosedArea)
    .filter((s): s is Shape => s !== null);
  const stations = importedFeaturesToStations(sizedStations(rows));
  const makeArea = () => {
    const regions = regionsAsArea(rows);
    const along = regions && unionPolygonsToPlayArea(shapesOf(regions), name);
    if (along) return withoutSpecks(along);
    const spots = stations.stations.length
      ? stations.stations.map((s): Position => [s.lng, s.lat])
      : rows.flatMap((r) => r.features.flatMap((f) => turf.coordAll(f.geometry) as Position[]));
    return buildSurroundingPlayArea(spots, MARGIN_KM, name);
  };
  return {
    name,
    area: unionPolygonsToPlayArea(outlines, name),
    stations,
    layersFor: (size) => layersOf(rows, size),
    makeArea,
  };
}

/** Puts what the file has into a map. */
export function addToMap(
  doc: CreatorDoc,
  { area, stations, layersFor }: FileContent,
): CreatorAction {
  const { tierRadiiMeters, baseTier } = stations;
  const toUnit = (meters: number) => convertDistanceUnit(meters, "meters", doc.unit);
  const tiers = Object.fromEntries(
    Object.entries(tierRadiiMeters).map(([name, meters]) => [name, toUnit(meters)]),
  );
  let { stations: added } = stations;
  let radius: number | undefined;
  // The usual size becomes the map's own, unless other stations have that already.
  if (baseTier && !doc.stations.some((s) => s.enabled)) {
    radius = tiers[baseTier];
    delete tiers[baseTier];
    added = added.map((s) => (s.tier === baseTier ? { ...s, tier: undefined } : s));
  }
  const actions: CreatorAction[] = [];
  if (area) actions.push({ type: "area", playArea: area });
  if (added.length) {
    actions.push(
      { type: "set", patch: { tiers: { ...tiers, ...doc.tiers }, ...(radius && { radius }) } },
      { type: "stations/add", stations: added },
    );
  }
  for (const layer of layersFor(doc.size)) actions.push({ type: "layer/add", layer });
  return { type: "all", actions };
}

/** A new map of just the file; null when it has nothing to go by. */
export function mapFromFile(content: FileContent): CreatorDoc | null {
  const area = content.area ?? content.makeArea();
  if (!area) return null;
  const doc = newDoc(content.name, area, "meters");
  return reduce(doc, addToMap(doc, content));
}
