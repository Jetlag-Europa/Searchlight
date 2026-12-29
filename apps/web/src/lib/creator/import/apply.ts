import type { HidingZoneFeature, PlayAreaFeatureCollection, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { newDoc } from "@/lib/creator/build/settings";
import { areaKm2 } from "@/lib/creator/derive";
import { polygonsOf, type Shape, sumFeatureVertices } from "@/lib/creator/geometry/shapes";
import { buildSurroundingPlayArea, playAreaFrom } from "@/lib/creator/import/area";
import { mainGroup } from "@/lib/creator/import/doubts";
import { usualStyle } from "@/lib/creator/import/groups";
import { type ImportRow, kindsOf, type Use } from "@/lib/creator/import/guess";
import { placesFrom } from "@/lib/creator/import/items";
import { type Circle, circleOf, enclosedArea } from "@/lib/creator/import/outlines";
import { type ImportedRawFeature, ROOT_FOLDER } from "@/lib/creator/import/parsed";
import { type ImportedStations, stationsFrom } from "@/lib/creator/import/stations";
import type { KmlSettings } from "@/lib/creator/kmlSettings";
import { containsName, plainNamesOf } from "@/lib/creator/names";
import {
  convertDistanceUnit,
  type GameScale,
  inferLayerColor,
  inferLayerIcon,
  parseMyMapsStyleUrl,
} from "@/lib/creator/presets";
import { metersBetween } from "@/lib/creator/sources/grid";
import {
  type CreatorAction,
  type CreatorDoc,
  isSameStation,
  type Layer,
  reduce,
  type Station,
} from "@/lib/creator/state/doc";
import { groupedBy } from "@/lib/newerBrowsers";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** Kilometers around the outermost stations when a file has no play area. */
const MARGIN_KM = 1;
/** Pins spread over more than a large country aren't those of one map. */
const MOST_AROUND_KM2 = 1_000_000;

export interface FileContent {
  name: string;
  area: PlayAreaFeatureCollection | null;
  stations: ImportedStations;
  /** Hiding zones that are shapes rather than a circle around a station. */
  zones: HidingZoneFeature[];
  settings?: KmlSettings;
  /** The questions, for a map of a size: small ones have no "Which is closest?". */
  layersFor: (size: GameScale) => Layer[];
  /** Draws an area when the file has none: along a set of regions, or around all points. */
  makeArea: () => PlayAreaFeatureCollection | null;
}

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
    const kept = polygonsOf(f.geometry)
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

/** What is marked as play area but encloses nothing. */
export const unusableAreas = (rows: readonly ImportRow[]): ImportedRawFeature[] =>
  featuresFor(rows, "area").filter((f) => {
    const shape = enclosedArea(f);
    return !shape || !playAreaFrom([shape]);
  });

/** Stations with the zone size drawn around them, or in the middle of a circle without one. */
function sizedStations(rows: readonly ImportRow[]): ImportedRawFeature[] {
  const all = featuresFor(rows, "sizes").flatMap((f) => {
    const circle = circleOf(f);
    return circle ? [{ ...circle, name: f.name }] : [];
  });
  const byName = groupedBy(all, (circle) => circle.name);
  const around = (at: Position, found: readonly Circle[] = []) =>
    found.find((c) => turf.distance(at, c.center, { units: "meters" }) < c.meters / 2);
  return featuresFor(rows, "stations").flatMap((feature): ImportedRawFeature[] => {
    const own = circleOf(feature);
    const at = feature.geometry.type === "Point" ? feature.geometry.coordinates : own?.center;
    if (!at) return [];
    // By name first: circles of close stations overlap.
    const circle = own ?? around(at, byName.get(feature.name)) ?? around(at, all);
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

/** One question per name: rows given the same one come together. */
function layersOf(rows: readonly ImportRow[], size: GameScale, settings?: KmlSettings): Layer[] {
  const questions = rows.filter((r) => r.use === "question");
  const byQuestion = groupedBy(questions, (r) => `${r.question.trim()}|${r.features[0].family}`);
  return [...byQuestion.values()].map((same, i) => {
    const [row] = same;
    const name = row.question.trim();
    const [{ family }] = row.features;
    const items = placesFrom(
      same.flatMap((r) => r.features),
      row.areSeparate,
    ).map((item) => ({ ...item, pinned: true }));
    const style = parseMyMapsStyleUrl(usualStyle(row.features));
    const known = settings?.questions.find((q) => q.name === name);
    // So that a file for My Maps keeps the folders it came with.
    const isShared =
      row.folder !== ROOT_FOLDER &&
      rows.some((r) => r.folder === row.folder && r.question !== row.question);
    const kmlFolder = settings ? known?.kmlFolder : isShared ? row.folder : undefined;
    return {
      id: crypto.randomUUID(),
      name,
      family,
      enabledFor: items.length === 1 && !known ? ["measuring"] : kindsOf(row, size),
      color: known?.color ?? style.color ?? inferLayerColor(name, i),
      ...(family === "points" && { icon: known?.icon ?? style.icon ?? inferLayerIcon(name) }),
      ...(kmlFolder && { kmlFolder }),
      noOverlaps: known?.noOverlaps,
      items,
      vertexCount: sumFeatureVertices(items),
    };
  });
}

/** Stations of a file that says which sizes there are and which one each has. */
function knownStations(
  features: readonly ImportedRawFeature[],
  { radius, tiers, unit }: KmlSettings["rules"],
): ImportedStations {
  const toMeters = (size: number) => convertDistanceUnit(size, unit, "meters");
  return {
    ...stationsFrom(features.map((f) => ({ ...f, attributes: undefined }))),
    radius: toMeters(radius),
    tiers: Object.fromEntries(Object.entries(tiers).map(([name, r]) => [name, toMeters(r)])),
  };
}

const shapedZones = (features: readonly ImportedRawFeature[]) =>
  features.flatMap(({ name, geometry }): HidingZoneFeature[] =>
    geometry.type === "Polygon" || geometry.type === "MultiPolygon"
      ? [{ type: "Feature", geometry, properties: { name } }]
      : [],
  );

/** What the rows amount to. `settings` are those of a file from the Map Creator. */
export function readRows(
  name: string,
  rows: readonly ImportRow[],
  settings?: KmlSettings,
): FileContent {
  const outlines = featuresFor(rows, "area").flatMap((f) => enclosedArea(f) ?? []);
  const stations = settings
    ? knownStations(featuresFor(rows, "stations"), settings.rules)
    : stationsFrom(sizedStations(rows));
  const makeArea = () => {
    const regions = regionsAsArea(rows);
    const along = regions && playAreaFrom(shapesOf(regions), name);
    if (along) return withoutSpecks(along);
    const spots = stations.stations.length
      ? stations.stations.map((s): Position => [s.lng, s.lat])
      : rows.flatMap((r) => r.features.flatMap((f) => turf.coordAll(f.geometry) as Position[]));
    const around = buildSurroundingPlayArea(
      spots.filter(mainGroup(spots) ?? (() => true)),
      MARGIN_KM,
      name,
    );
    return around && areaKm2(around) <= MOST_AROUND_KM2 ? around : null;
  };
  return {
    name,
    area: playAreaFrom(outlines, name),
    stations,
    zones: settings ? shapedZones(featuresFor(rows, "stations")) : [],
    settings,
    layersFor: (size) => layersOf(rows, size, settings),
    makeArea,
  };
}

/** Lists rarely have a station's exact place and full name: "Oxford Road", "Manchester Oxford Road". */
const ALIKE_METERS = 150;
const isAlike = (a: Station, b: Station): boolean =>
  metersBetween(a, b) <= ALIKE_METERS && containsName(plainNamesOf(a), plainNamesOf(b));

/** The station on the map that is meant, one in the game before one left out. */
function twinOf(station: Station, inOrder: readonly Station[]): Station | undefined {
  return inOrder.find((s) => isSameStation(s, station)) ?? inOrder.find((s) => isAlike(s, station));
}

/** Adds stations; those the map has already are switched on, as they know their lines and transport. */
function addStations(
  { stations }: CreatorDoc,
  added: readonly Station[],
  onlyThese: boolean,
): CreatorAction[] {
  const inOrder = [...stations.filter((s) => s.enabled), ...stations.filter((s) => !s.enabled)];
  const fresh: Station[] = [];
  const known = new Set<string>();
  const bySize = new Map<string, string[]>();
  for (const station of added) {
    const twin = twinOf(station, inOrder);
    if (!twin) fresh.push(station);
    else known.add(twin.uid);
    if (twin && station.tier) {
      bySize.set(station.tier, [...(bySize.get(station.tier) ?? []), twin.uid]);
    }
  }
  const others = stations.filter((s) => s.enabled && !known.has(s.uid)).map((s) => s.uid);
  return [
    ...(onlyThese ? [{ type: "stations/on" as const, uids: others, on: false }] : []),
    { type: "stations/on", uids: [...known], on: true },
    ...[...bySize].map(
      ([tier, uids]): CreatorAction => ({ type: "stations/edit", uids, patch: { tier } }),
    ),
    { type: "stations/add", stations: fresh },
  ];
}

/**
 * Puts what the file has into a map. Its usual zone size becomes the map's, unless stations
 * have that already. `onlyThese`: its stations take the place of the others.
 */
export function addToMap(
  doc: CreatorDoc,
  content: FileContent,
  { onlyThese = false } = {},
): CreatorAction {
  const { stations, radius, tiers } = content.stations;
  const toUnit = (meters: number) => convertDistanceUnit(meters, "meters", doc.unit);
  const actions: CreatorAction[] = [];
  if (content.area) actions.push({ type: "area", playArea: content.area });
  if (content.zones.length) {
    const extraZones = [...doc.extraZones, ...content.zones];
    actions.push({ type: "set", patch: { extraZones } });
  }
  if (stations.length) {
    const size = radius && toUnit(radius);
    const isFirst = !doc.stations.some((s) => s.enabled);
    const usual = size && !isFirst && size !== doc.radius ? `${radius} m` : undefined;
    const sizes = Object.entries({ ...tiers, ...(usual && radius && { [usual]: radius }) });
    const converted = Object.fromEntries(sizes.map(([name, meters]) => [name, toUnit(meters)]));
    actions.push(
      {
        type: "set",
        patch: { tiers: { ...converted, ...doc.tiers }, ...(isFirst && size && { radius: size }) },
      },
      ...addStations(
        doc,
        usual ? stations.map((s) => ({ tier: usual, ...s })) : stations,
        onlyThese,
      ),
    );
  }
  for (const layer of content.layersFor(doc.size)) actions.push({ type: "layer/add", layer });
  return { type: "all", actions };
}

/** A new map of just the file; null when it has nothing to go by. */
export function mapFromFile(content: FileContent): CreatorDoc | null {
  const { settings, name } = content;
  const area = content.area ?? content.makeArea();
  if (!area) return null;
  const doc = newDoc(name, area, settings?.rules.unit ?? "meters");
  if (!settings) return reduce(doc, addToMap(doc, content));
  const { rules } = settings;
  return { ...reduce({ ...doc, ...rules }, addToMap({ ...doc, ...rules }, content)), ...rules };
}
