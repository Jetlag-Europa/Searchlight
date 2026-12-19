import {
  booleanOpDWithPolyTree,
  ClipType,
  FillRule,
  intersectD,
  type PathsD,
  PolyTreeD,
  unionD,
} from "clipper2-ts";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";

// Polygon operations with Clipper2: tens of times faster than Turf's clipper
// on a large play area, and it doesn't give up on near-coincident edges.

type Region = Feature<Polygon | MultiPolygon>;
type RegionInput = Region | Polygon | MultiPolygon;

/** Twice the ring's signed area, positive when counterclockwise. */
export function signedArea(ring: readonly { x: number; y: number }[]): number {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    sum += (ring[j].x + ring[i].x) * (ring[i].y - ring[j].y);
  }
  return sum;
}

interface TreeNode<P> {
  readonly poly: P[] | null;
  readonly count: number;
  child(index: number): TreeNode<P>;
}

/**
 * A Clipper polygon tree as MultiPolygon coordinates: outer rings
 * counterclockwise, holes clockwise, islands in holes as polygons of their
 * own. `ring` turns a path into an open ring of positions.
 */
export function treeToPolygons<P extends { x: number; y: number }>(
  tree: TreeNode<P>,
  ring: (path: P[]) => Position[],
): Position[][][] {
  const polygons: Position[][][] = [];
  const closed = (path: P[], outer: boolean) => {
    const positions = ring(path);
    if (signedArea(path) > 0 !== outer) positions.reverse();
    positions.push([...positions[0]]);
    return positions;
  };
  const addOuter = (node: TreeNode<P>) => {
    if (!node.poly || node.poly.length < 3) return;
    const polygon = [closed(node.poly, true)];
    for (let i = 0; i < node.count; i++) {
      const hole = node.child(i);
      if (hole.poly && hole.poly.length >= 3) polygon.push(closed(hole.poly, false));
      for (let j = 0; j < hole.count; j++) addOuter(hole.child(j));
    }
    polygons.push(polygon);
  };
  for (let i = 0; i < tree.count; i++) addOuter(tree.child(i));
  return polygons;
}

/**
 * Coordinates are rounded to this many decimal places of a degree (about a
 * millimetre). Game data has six or seven, so a vertex taken from it comes
 * out exactly as it went in, and regions sharing a border keep sharing it.
 */
const PRECISION = 8;
const SCALE = 10 ** PRECISION;
// Clipper scales back by multiplying with 1e-8, which leaves 50.8 as
// 50.800000000000004, just off the input's edge. Dividing gives it back.
const snap = (value: number) => Math.round(value * SCALE) / SCALE;

/**
 * The polygons' rings as Clipper paths, outer rings counterclockwise and
 * holes clockwise, so that with the nonzero rule overlapping polygons add up
 * and holes cut out.
 */
function toPaths(input: RegionInput): PathsD {
  return regionPaths(input, false);
}

function regionPaths(input: RegionInput, drawn: boolean): PathsD {
  const geometry = input.type === "Feature" ? input.geometry : input;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const paths: PathsD = [];
  for (const rings of polygons) {
    rings.forEach((ring, index) => {
      const path = ring.slice(0, -1).map(([x, y]) => {
        if (!Number.isFinite(x) || !Number.isFinite(y)) {
          throw new Error("A polygon has a coordinate that is not a finite number");
        }
        return { x, y };
      });
      const area = signedArea(path);
      if (path.length < 3) return;
      if (drawn || area === 0) {
        // A drawn bow tie can have oppositely wound lobes. Resolve
        // them before combining rings so neither cancels another polygon.
        for (const part of unionD([path], FillRule.NonZero, PRECISION)) {
          paths.push(index === 0 ? part : part.reverse());
        }
        return;
      }
      paths.push((index === 0) === area > 0 ? path : path.reverse());
    });
  }
  return paths;
}

function run(clipType: ClipType, subject: PathsD, clip: PathsD | null): Region | null {
  const tree = new PolyTreeD();
  booleanOpDWithPolyTree(clipType, subject, clip, tree, FillRule.NonZero, PRECISION);
  const polygons = treeToPolygons(tree, (path) => path.map(({ x, y }) => [snap(x), snap(y)]));
  if (!polygons.length) return null;
  return {
    type: "Feature",
    properties: {},
    geometry:
      polygons.length === 1
        ? { type: "Polygon", coordinates: polygons[0] }
        : { type: "MultiPolygon", coordinates: polygons },
  };
}

/** The area every region covers, like turf.intersect: null when there is none. */
export function polygonIntersect(regions: readonly RegionInput[]): Region | null {
  if (!regions.length) return null;
  let paths = toPaths(regions[0]);
  for (let i = 1; i < regions.length - 1; i++) {
    paths = intersectD(paths, toPaths(regions[i]), FillRule.NonZero, PRECISION);
  }
  return regions.length === 1
    ? run(ClipType.Union, paths, null)
    : run(ClipType.Intersection, paths, toPaths(regions[regions.length - 1]));
}

/** The first region less every other, like turf.difference: null when nothing is left. */
export function polygonDifference([first, ...rest]: readonly RegionInput[]): Region | null {
  if (!first) return null;
  return run(ClipType.Difference, toPaths(first), rest.flatMap(toPaths));
}

/** The area any region covers, like turf.union: null when there is none. */
export function polygonUnion(regions: readonly RegionInput[]): Region | null {
  return run(ClipType.Union, regions.flatMap(toPaths), null);
}

/** Resolve each player-drawn ring separately before clipping against all of them. */
export function clipDrawnZones(base: Region, zones: Region[], within: boolean): Region | null {
  return run(
    within ? ClipType.Intersection : ClipType.Difference,
    toPaths(base),
    zones.flatMap((zone) => regionPaths(zone, true)),
  );
}
