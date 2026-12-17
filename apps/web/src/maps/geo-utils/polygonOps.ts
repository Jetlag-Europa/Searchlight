import {
  booleanOpDWithPolyTree,
  ClipType,
  FillRule,
  type PathD,
  type PathsD,
  type PolyPathD,
  PolyTreeD,
} from "clipper2-ts";
import type {
  Feature,
  FeatureCollection,
  GeoJsonProperties,
  MultiPolygon,
  Polygon,
  Position,
} from "geojson";

type Region = Feature<Polygon | MultiPolygon>;
type RegionInput = Region | Polygon | MultiPolygon;

/**
 * Coordinates are rounded to this many decimal places of a degree (about a
 * millimetre). Game data has six or seven, so a vertex taken from it comes
 * out exactly as it went in, and regions sharing a border keep sharing it.
 */
const PRECISION = 8;
const SCALE = 10 ** PRECISION;

/**
 * Clipper scales its results back by multiplying with 1e-8, which leaves
 * 50.8 as 50.800000000000004: a point on the input's edge would fall
 * outside. Dividing gives the input's own number back.
 */
const snap = (value: number) => Math.round(value * SCALE) / SCALE;

const geometryOf = (input: RegionInput): Polygon | MultiPolygon =>
  input.type === "Feature" ? input.geometry : input;

/** Twice the ring's signed area, positive when counterclockwise. */
function signedArea(path: PathD): number {
  let sum = 0;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    sum += (path[j].x - path[i].x) * (path[j].y + path[i].y);
  }
  return -sum;
}

/**
 * A polygon's rings as Clipper paths: the outer ring counterclockwise and
 * its holes clockwise, whatever way the GeoJSON runs them, so that with the
 * nonzero rule overlapping polygons add up as a union and holes cut out.
 */
function addPolygon(rings: Position[][], paths: PathsD): void {
  rings.forEach((ring, index) => {
    if (ring.length < 4) return;
    let path: PathD = new Array(ring.length - 1);
    for (let i = 0; i < ring.length - 1; i++) {
      const [x, y] = ring[i];
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error("A polygon has a coordinate that is not a finite number");
      }
      path[i] = { x, y };
    }
    const area = signedArea(path);
    if (area === 0) return;
    if (index === 0 ? area < 0 : area > 0) path = path.reverse();
    paths.push(path);
  });
}

function toPaths(input: RegionInput): PathsD {
  const geometry = geometryOf(input);
  const paths: PathsD = [];
  if (geometry.type === "Polygon") addPolygon(geometry.coordinates, paths);
  else for (const polygon of geometry.coordinates) addPolygon(polygon, paths);
  return paths;
}

const closedRing = (path: PathD, reverse: boolean): Position[] => {
  const ring: Position[] = path.map(({ x, y }) => [snap(x), snap(y)]);
  if (reverse) ring.reverse();
  ring.push([...ring[0]]);
  return ring;
};

/** Outer rings counterclockwise, holes clockwise, islands as polygons of their own. */
function polygonsOf(tree: PolyTreeD): Position[][][] {
  const polygons: Position[][][] = [];
  const addOuter = (node: PolyPathD) => {
    const outer = node.poly;
    if (!outer || outer.length < 3) return;
    const polygon = [closedRing(outer, signedArea(outer) < 0)];
    for (let i = 0; i < node.count; i++) {
      const hole = node.child(i);
      if (hole.poly && hole.poly.length >= 3) {
        polygon.push(closedRing(hole.poly, signedArea(hole.poly) > 0));
      }
      for (let j = 0; j < hole.count; j++) addOuter(hole.child(j));
    }
    polygons.push(polygon);
  };
  for (let i = 0; i < tree.count; i++) addOuter(tree.child(i));
  return polygons;
}

function toRegion(tree: PolyTreeD, properties: GeoJsonProperties = {}): Region | null {
  const polygons = polygonsOf(tree);
  if (!polygons.length) return null;
  return {
    type: "Feature",
    properties,
    geometry:
      polygons.length === 1
        ? { type: "Polygon", coordinates: polygons[0] }
        : { type: "MultiPolygon", coordinates: polygons },
  };
}

function run(clipType: ClipType, subject: PathsD, clip: PathsD | null): Region | null {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(clipType, subject, clip, tree, FillRule.NonZero, PRECISION);
  return toRegion(tree);
}

const featuresOf = (
  input: FeatureCollection<Polygon | MultiPolygon> | readonly RegionInput[],
): readonly RegionInput[] => ("features" in input ? input.features : input);

/**
 * The area every region covers, like turf.intersect: null when there is
 * none. Robust where Turf's clipper gives up on near-coincident edges.
 */
export function polygonIntersect(
  input: FeatureCollection<Polygon | MultiPolygon> | readonly RegionInput[],
): Region | null {
  const features = featuresOf(input);
  if (!features.length) return null;
  let result: PathsD = toPaths(features[0]);
  for (let i = 1; i < features.length; i++) {
    if (!result.length) return null;
    const tree = new PolyTreeD();
    booleanOpDWithPolyTree(
      ClipType.Intersection,
      result,
      toPaths(features[i]),
      tree,
      FillRule.NonZero,
      PRECISION,
    );
    if (i === features.length - 1) return toRegion(tree);
    result = pathsOf(tree);
  }
  return run(ClipType.Union, result, null);
}

/** The first region less every other, like turf.difference: null when nothing is left. */
export function polygonDifference(
  input: FeatureCollection<Polygon | MultiPolygon> | readonly RegionInput[],
): Region | null {
  const features = featuresOf(input);
  if (!features.length) return null;
  const clip: PathsD = [];
  for (let i = 1; i < features.length; i++) clip.push(...toPaths(features[i]));
  return run(ClipType.Difference, toPaths(features[0]), clip);
}

/** The area any region covers, like turf.union: null when there is none. */
export function polygonUnion(
  input: FeatureCollection<Polygon | MultiPolygon> | readonly RegionInput[],
): Region | null {
  const subject: PathsD = [];
  for (const feature of featuresOf(input)) subject.push(...toPaths(feature));
  return run(ClipType.Union, subject, null);
}

function pathsOf(tree: PolyTreeD): PathsD {
  const paths: PathsD = [];
  const walk = (node: PolyPathD) => {
    if (node.poly) paths.push(node.poly);
    for (let i = 0; i < node.count; i++) walk(node.child(i));
  };
  for (let i = 0; i < tree.count; i++) walk(tree.child(i));
  return paths;
}
