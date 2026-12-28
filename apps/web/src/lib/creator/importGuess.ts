import type { GeoJsonGeometry, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { CATALOGUE } from "@/lib/creator/catalogue";
import {
  detectFolderSplitFields,
  detectNameFields,
  type ImportedFolder,
  type ImportedRawFeature,
  nameFeaturesBy,
  SPLIT_BY_STYLE_KEY,
  splitFeaturesByField,
  suggestSingularLayerName,
} from "@/lib/creator/importFile";
import { FEATURE_ICON_META, inferLayerIcon, parseMyMapsStyleUrl } from "@/lib/creator/presets";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

/** What a part of a file becomes. */
export type Use = "area" | "stations" | "sizes" | "question" | "skip";

/** A part of a file: a folder, or the pins of one kind in it. */
export interface ImportRow {
  id: string;
  folder: string;
  label: string;
  features: ImportedRawFeature[];
  use: Use;
  /** The name of the question it becomes; empty when that can't be told. */
  question: string;
  color?: string;
  /** What its folder could be split into, and whether it is. */
  split?: { key: string; isSplit: boolean };
}

type Shape = Extract<GeoJsonGeometry, { type: "Polygon" | "MultiPolygon" }>;

const AREA_NAME =
  /(play|game|playing) ?(area|zone)|boundary|outline|spiel(gebiet|feld)|speelgebied|zone de jeu|area de juego/i;
const CIRCLE_NAME = /circle|radius|radii|hiding ?zones?|kreise|cirkel|cercle/i;
const STATION_NAME =
  /station|stops?\b|hiding|haltes?\b|haltestelle|bahnh[oö]f|gares?\b|transit|verstecke?|arr[eê]ts?\b/i;
const KIND_FIELD = /^(type|category|kind)$/i;
const MOST_GROUPS = 12;

/** My Maps marks where a game starts with a pin that is not part of any question. */
const isStart = (name: string) => /^start/i.test(name.trim());

const ringsOf = (g: GeoJsonGeometry): Position[][] => {
  switch (g.type) {
    case "LineString":
      return [g.coordinates];
    case "MultiLineString":
    case "Polygon":
      return g.coordinates;
    case "MultiPolygon":
      return g.coordinates.flat();
    default:
      return [];
  }
};

const isClosed = (ring: Position[]) => ring.length > 3 && ring[0].join() === ring.at(-1)!.join();

/** The area a feature encloses, also when it is only drawn as an outline; null when it isn't closed. */
export function enclosedArea({ geometry }: ImportedRawFeature): Shape | null {
  if (geometry.type === "Polygon" || geometry.type === "MultiPolygon") return geometry;
  const rings = ringsOf(geometry);
  if (!rings.length || !rings.every(isClosed)) return null;
  const within = (ring: Position[], other: Position[]) =>
    ring !== other && pointInArea(ring[0], { type: "Polygon", coordinates: [other] });
  const outers = rings.filter((ring) => !rings.some((other) => within(ring, other)));
  return {
    type: "MultiPolygon",
    coordinates: outers.map((outer) => [outer, ...rings.filter((ring) => within(ring, outer))]),
  };
}

export interface Circle {
  center: Position;
  meters: number;
}

/** The circle a shape was drawn as; null when it isn't round. */
export function circleOf(feature: ImportedRawFeature): Circle | null {
  const rings = ringsOf(feature.geometry);
  if (rings.length !== 1 || rings[0].length < 9 || !isClosed(rings[0])) return null;
  const corners = rings[0].slice(1);
  const center = [0, 1].map(
    (axis) => corners.reduce((sum, p) => sum + p[axis], 0) / corners.length,
  ) as Position;
  const reach = corners.map((p) => turf.distance(center, p, { units: "meters" }));
  const [least, most] = [Math.min(...reach), Math.max(...reach)];
  if (most > least * 1.1) return null;
  const given = Number(feature.attributes?.radius_m);
  // Corners lie a little off the true circle: 399.7 m was drawn as 400 m.
  return { center, meters: given > 0 ? given : Math.round(most / 10) * 10 };
}

const COLOR_NAMES: [name: string, hue: number][] = [
  ["red", 0],
  ["orange", 30],
  ["yellow", 55],
  ["green", 120],
  ["light blue", 195],
  ["blue", 225],
  ["purple", 280],
  ["pink", 325],
  ["red", 360],
];

function colorName(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [most, least] = [Math.max(r, g, b), Math.min(r, g, b)];
  const range = most - least;
  if (range < 0.12) return most > 0.8 ? "white" : most < 0.25 ? "black" : "grey";
  const sixth =
    most === r ? ((g - b) / range + 6) % 6 : most === g ? (b - r) / range + 2 : (r - g) / range + 4;
  const hue = sixth * 60;
  if (hue < 45 && most < 0.5) return "brown";
  return COLOR_NAMES.reduce((a, c) => (Math.abs(c[1] - hue) < Math.abs(a[1] - hue) ? c : a))[0];
}

/** The catalogue's name for what a folder or its pins are about, or the folder's own. */
function questionFor(name: string, styleUrl?: string): string {
  const own = suggestSingularLayerName(name);
  const known = CATALOGUE.find((c) =>
    [c.name, ...(c.keywords ?? [])].some((w) => w.toLowerCase() === own.toLowerCase()),
  );
  if (known) return known.name;
  if (own && inferLayerIcon(own) !== "pin") return own;
  const { icon } = parseMyMapsStyleUrl(styleUrl);
  return icon && icon !== "pin" && icon !== "star" ? FEATURE_ICON_META[icon].label : own;
}

interface FileContext {
  /** Every point in the file, to tell the shape around all of them. */
  points: Position[];
  /** Whether another folder is called stations. */
  hasStations: boolean;
}

function useFor(name: string, features: ImportedRawFeature[], file: FileContext): Use {
  const [first] = features;
  if (isStart(name)) return "skip";
  if (first.family === "points") {
    const { icon } = parseMyMapsStyleUrl(first.styleUrl);
    const isStation = STATION_NAME.test(name) || (icon === "station" && !file.hasStations);
    return isStation ? "stations" : "question";
  }
  if (AREA_NAME.test(name) && enclosedArea(first)) return "area";
  if (features.length > 1 || CIRCLE_NAME.test(name)) {
    const circles = features.filter((f) => circleOf(f));
    if (circles.length > features.length / 2) return file.hasStations ? "sizes" : "stations";
  }
  const around = features.length === 1 && file.points.length > 1 && enclosedArea(first);
  if (
    around &&
    file.points.filter((p) => pointInArea(p, around)).length > file.points.length * 0.9
  ) {
    return "area";
  }
  return "question";
}

/** The rows for one folder, split into its kinds of pin when it holds several. */
export function rowsFor(folder: ImportedFolder, file: FileContext, isSplit = true): ImportRow[] {
  const name = folder.name === "(Root)" ? "" : folder.name;
  const isUnnamed = folder.features.every((f) => f.unnamed);
  const nameField = isUnnamed ? detectNameFields(folder.features)[0] : undefined;
  const features = nameField ? nameFeaturesBy(folder.features, nameField) : folder.features;
  const families = (["points", "lines", "polygons"] as const)
    .map((family) => features.filter((f) => f.family === family))
    .filter((list) => list.length > 0);

  return families.flatMap((list): ImportRow[] => {
    const use = useFor(name, list, file);
    const { color } = parseMyMapsStyleUrl(list[0].styleUrl);
    const row: ImportRow = {
      id: `${folder.name}|${list[0].family}`,
      folder: folder.name,
      label: name || "Everything",
      features: list,
      use,
      question: use === "skip" ? "" : questionFor(name, list[0].styleUrl),
      color,
    };
    if (list[0].family !== "points" || use === "stations") return [row];
    const field = detectFolderSplitFields(list).find(
      (o) =>
        o.groupCount <= MOST_GROUPS && (KIND_FIELD.test(o.key) || o.key === SPLIT_BY_STYLE_KEY),
    );
    if (!field) return [row];
    const split = { key: field.key, isSplit };
    if (!isSplit) return [{ ...row, split }];
    return splitFeaturesByField(list, field.key).map((group) => {
      const style = parseMyMapsStyleUrl(group.features[0].styleUrl);
      const byStyle = field.key === SPLIT_BY_STYLE_KEY;
      // A plain pin's color says nothing about what it stands for.
      const question = questionFor(byStyle ? "" : group.suggestedName, group.features[0].styleUrl);
      const what = byStyle
        ? question || (style.color ? colorName(style.color) : "other pins")
        : group.suggestedName;
      return {
        ...row,
        id: `${row.id}|${group.key}`,
        label: what[0].toUpperCase() + what.slice(1),
        features: group.features,
        use: isStart(group.key) ? "skip" : "question",
        question,
        color: style.color,
        split,
      };
    });
  });
}

export function guessRows(folders: readonly ImportedFolder[]): ImportRow[] {
  const file = contextOf(folders);
  const rows = folders.flatMap((folder) => rowsFor(folder, file));
  const isLoneList = rows.length === 1 && rows[0].features[0].family === "points";
  // A file with nothing but points is a station list, unless its name says something else.
  if (isLoneList && inferLayerIcon(rows[0].folder) === "pin") rows[0].use = "stations";
  // Those only the user can tell come first.
  return rows.sort((a, b) => Number(isUnsure(b)) - Number(isUnsure(a)));
}

export const contextOf = (folders: readonly ImportedFolder[]): FileContext => ({
  points: folders.flatMap((folder) =>
    folder.features.flatMap(({ geometry }) =>
      geometry.type === "Point" ? [geometry.coordinates] : [],
    ),
  ),
  hasStations: folders.some((f) => f.counts.points > 0 && STATION_NAME.test(f.name)),
});

export const isUnsure = (row: ImportRow) => row.use === "question" && !row.question.trim();
