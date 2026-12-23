import {
  booleanOpWithPolyTree,
  ClipType,
  FillRule,
  intersect,
  type Path64,
  type Paths64,
  PolyTree64,
  union,
} from "clipper2-ts";
import type { BBox, Feature, MultiPolygon, Polygon, Position } from "geojson";

type Region = Feature<Polygon | MultiPolygon>;
type RegionInput = Region | Polygon | MultiPolygon;
type Box = [number, number, number, number];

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

/** Each outer ring of a clipped tree with its holes: outers run anticlockwise, holes clockwise. */
export function treeToPolygons<P extends { x: number; y: number }>(tree: TreeNode<P>): P[][][] {
  const polygons: P[][][] = [];
  const turned = (path: P[], outer: boolean) =>
    signedArea(path) > 0 === outer ? path : [...path].reverse();
  const addOuter = (node: TreeNode<P>) => {
    if (!node.poly || node.poly.length < 3) return;
    const polygon = [turned(node.poly, true)];
    for (let i = 0; i < node.count; i++) {
      const hole = node.child(i);
      if (hole.poly && hole.poly.length >= 3) polygon.push(turned(hole.poly, false));
      for (let j = 0; j < hole.count; j++) addOuter(hole.child(j));
    }
    polygons.push(polygon);
  };
  for (let i = 0; i < tree.count; i++) addOuter(tree.child(i));
  return polygons;
}

const SCALE = 1e8;

function polygonsOf(input: RegionInput): Position[][][] {
  const geometry = input.type === "Feature" ? input.geometry : input;
  return geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
}

function ringBox(ring: Position[]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error("A polygon has a coordinate that is not a finite number");
    }
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function polygonBox(rings: Position[][]): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const ring of rings) {
    const b = ringBox(ring);
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] > maxX) maxX = b[2];
    if (b[3] > maxY) maxY = b[3];
  }
  return [minX, minY, maxX, maxY];
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
}

function regionStats(input: RegionInput): { box: Box; vertices: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let vertices = 0;
  for (const rings of polygonsOf(input)) {
    for (const ring of rings) {
      vertices += ring.length;
      const b = ringBox(ring);
      if (b[0] < minX) minX = b[0];
      if (b[1] < minY) minY = b[1];
      if (b[2] > maxX) maxX = b[2];
      if (b[3] > maxY) maxY = b[3];
    }
  }
  return { box: [minX, minY, maxX, maxY], vertices };
}

function pathsBox(paths: Paths64): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const path of paths) {
    for (let i = 0; i < path.length; i++) {
      const { x, y } = path[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  return [minX / SCALE, minY / SCALE, maxX / SCALE, maxY / SCALE];
}

function ringsToPaths(rings: Position[][], drawn: boolean, out: Paths64, filterBox?: Box): void {
  for (let index = 0; index < rings.length; index++) {
    const ring = rings[index];
    const len = ring.length - 1;
    if (len < 3) continue;
    if (index > 0 && filterBox && !boxesOverlap(ringBox(ring), filterBox)) continue;
    const path: Path64 = new Array(len);
    for (let i = 0; i < len; i++) {
      const x = ring[i][0];
      const y = ring[i][1];
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        throw new Error("A polygon has a coordinate that is not a finite number");
      }
      path[i] = { x: Math.round(x * SCALE), y: Math.round(y * SCALE) };
    }
    const area = signedArea(path);
    if (drawn || area === 0) {
      // Resolve self-intersecting rings (e.g. bow ties) before combining so lobes cannot cancel.
      for (const part of union([path], FillRule.NonZero)) {
        out.push(index === 0 ? part : part.reverse());
      }
      continue;
    }
    out.push((index === 0) === area > 0 ? path : path.reverse());
  }
}

function toPaths(input: RegionInput, filterBox?: Box, drawn = false): Paths64 {
  const paths: Paths64 = [];
  for (const rings of polygonsOf(input)) {
    if (filterBox && !boxesOverlap(polygonBox(rings), filterBox)) continue;
    ringsToPaths(rings, drawn, paths, filterBox);
  }
  return paths;
}

function toFeature(polygons: Position[][][]): Region | null {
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

function run(clipType: ClipType, subject: Paths64, clip: Paths64 | null): Region | null {
  if (!subject.length) return null;
  const tree = new PolyTree64();
  booleanOpWithPolyTree(clipType, subject, clip, tree, FillRule.NonZero);
  return toFeature(
    treeToPolygons(tree).map((rings) =>
      rings.map((path) => {
        const ring: Position[] = path.map(({ x, y }) => [x / SCALE, y / SCALE]);
        ring.push([...ring[0]]);
        return ring;
      }),
    ),
  );
}

function intersectBoxes(a: Box, b: Box): Box | null {
  const minX = Math.max(a[0], b[0]);
  const minY = Math.max(a[1], b[1]);
  const maxX = Math.min(a[2], b[2]);
  const maxY = Math.min(a[3], b[3]);
  return minX > maxX || minY > maxY ? null : [minX, minY, maxX, maxY];
}

function intersectRegionsToPaths(
  regions: readonly RegionInput[],
  stopBeforeLast: boolean,
): { paths: Paths64; last?: Paths64 } | null {
  if (!regions.length) return null;
  const entries = regions.map((region) => ({ region, ...regionStats(region) }));
  let common: Box = [-Infinity, -Infinity, Infinity, Infinity];
  for (const { box } of entries) {
    const nextCommon = intersectBoxes(common, box);
    if (!nextCommon) return null;
    common = nextCommon;
  }
  entries.sort((a, b) => a.vertices - b.vertices);

  let paths = toPaths(entries[0].region, common);
  if (!paths.length) return null;
  const limit = stopBeforeLast ? entries.length - 1 : entries.length;
  for (let i = 1; i < limit; i++) {
    const next = toPaths(entries[i].region, common);
    if (!next.length) return null;
    paths = intersect(paths, next, FillRule.NonZero);
    if (!paths.length) return null;
    if (i < entries.length - 1) {
      const tightened = intersectBoxes(common, pathsBox(paths));
      if (!tightened) return null;
      common = tightened;
    }
  }
  if (stopBeforeLast) {
    const last = toPaths(entries[entries.length - 1].region, common);
    if (!last.length) return null;
    return { paths, last };
  }
  return { paths };
}

export function polygonIntersect(regions: readonly RegionInput[]): Region | null {
  if (!regions.length) return null;
  if (regions.length === 1) return run(ClipType.Union, toPaths(regions[0]), null);
  const prepared = intersectRegionsToPaths(regions, true);
  if (!prepared?.last) return null;
  return run(ClipType.Intersection, prepared.paths, prepared.last);
}

export function polygonIntersectAndMask(
  blank: RegionInput,
  regions: readonly RegionInput[],
): { mask: Region | null; bbox: BBox | null } {
  const remaining =
    regions.length === 1
      ? toPaths(regions[0])
      : (intersectRegionsToPaths(regions, false)?.paths ?? []);
  const mask = run(ClipType.Difference, toPaths(blank), remaining.length ? remaining : null);
  return { mask, bbox: remaining.length ? pathsBox(remaining) : null };
}

export function polygonDifference([first, ...rest]: readonly RegionInput[]): Region | null {
  if (!first) return null;
  const firstBox = regionStats(first).box;
  const clip: Paths64 = [];
  for (const region of rest) {
    for (const rings of polygonsOf(region)) {
      if (boxesOverlap(polygonBox(rings), firstBox)) ringsToPaths(rings, false, clip, firstBox);
    }
  }
  return run(ClipType.Difference, toPaths(first), clip.length ? clip : null);
}

const JOIN_AT_ONCE = 16;
const MANY_REGIONS = 500;

export function polygonUnion(regions: readonly RegionInput[]): Region | null {
  let parts = regions.map((region) => {
    const paths: Paths64 = [];
    for (const rings of polygonsOf(region)) ringsToPaths(rings, false, paths);
    return paths;
  });
  // Clipper slows down with the number of edges side by side, so join many
  // regions a few neighbours (they mostly come in order) at a time.
  while (regions.length > MANY_REGIONS && parts.length > JOIN_AT_ONCE) {
    const joined: Paths64[] = [];
    for (let i = 0; i < parts.length; i += JOIN_AT_ONCE) {
      joined.push(union(parts.slice(i, i + JOIN_AT_ONCE).flat(), FillRule.NonZero));
    }
    parts = joined;
  }
  return run(ClipType.Union, parts.flat(), null);
}

export function clipDrawnZones(base: Region, zones: Region[], within: boolean): Region | null {
  return run(
    within ? ClipType.Intersection : ClipType.Difference,
    toPaths(base),
    zones.flatMap((zone) => toPaths(zone, undefined, true)),
  );
}
