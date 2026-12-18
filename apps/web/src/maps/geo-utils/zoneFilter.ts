import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon, Position } from "geojson";
import { orient2d } from "robust-predicates";

export type FilterZoneRequest = {
  kind: "filterZone";
  circles: Feature<Polygon | MultiPolygon>[];
  regions: FeatureCollection<Polygon | MultiPolygon>[];
};

const polygonsOf = (geometry: Polygon | MultiPolygon): Position[][][] =>
  geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;

// In degrees: a ring this far clear of a box has no part in it, even after
// rounding in the cut's intermediate steps.
const CLEAR = 1e-9;

/**
 * The polygons of a geometry, cut to a box. A polygon whose outer ring has no
 * part in the box is left out, so a hole never stands in for it. A ring
 * clear of the box is left out without cutting it, as cutting would.
 */
function partInBox(
  geometry: Polygon | MultiPolygon,
  box: BBox,
  ringBox: (ring: Position[]) => BBox,
): Position[][][] {
  const cut = (ring: Position[]) => {
    const [west, south, east, north] = ringBox(ring);
    if (
      east < box[0] - CLEAR ||
      west > box[2] + CLEAR ||
      north < box[1] - CLEAR ||
      south > box[3] + CLEAR
    ) {
      return undefined;
    }
    return turf.bboxClip({ type: "Polygon", coordinates: [ring] }, box).geometry.coordinates[0] as
      | Position[]
      | undefined;
  };
  const part: Position[][][] = [];
  for (const [outer, ...holes] of polygonsOf(geometry)) {
    const cutOuter = outer && cut(outer);
    if (!cutOuter) continue;
    part.push([cutOuter, ...holes.map(cut).filter((ring) => ring !== undefined)]);
  }
  return part;
}

/** Each ring's bounding box, worked out once per filter. */
function ringBoxes() {
  const boxes = new Map<Position[], BBox>();
  return (ring: Position[]): BBox => {
    let box = boxes.get(ring);
    if (!box) {
      box = [Infinity, Infinity, -Infinity, -Infinity];
      for (const [x, y] of ring) {
        box[0] = Math.min(box[0], x);
        box[1] = Math.min(box[1], y);
        box[2] = Math.max(box[2], x);
        box[3] = Math.max(box[3], y);
      }
      boxes.set(ring, box);
    }
    return box;
  };
}

/** A polygon's edges, sorted into bands of latitude, each band listing the edges that reach it. */
interface BandedPolygon {
  /** Each edge's ends: x1, y1, x2, y2 in turn. */
  edges: Float64Array;
  south: number;
  north: number;
  height: number;
  /** Band b's edges are bandEdges[bandStart[b]] up to bandEdges[bandStart[b + 1]]. */
  bandStart: Int32Array;
  bandEdges: Int32Array;
}

const bandOf = (polygon: Pick<BandedPolygon, "south" | "height" | "bandStart">, y: number) =>
  polygon.height > 0
    ? Math.min(polygon.bandStart.length - 2, Math.floor((y - polygon.south) / polygon.height))
    : 0;

function bandPolygon(rings: Position[][]): BandedPolygon {
  let count = 0;
  let south = Infinity;
  let north = -Infinity;
  for (const ring of rings) {
    count += ring.length - 1;
    for (const [, y] of ring) {
      south = Math.min(south, y);
      north = Math.max(north, y);
    }
  }
  const edges = new Float64Array(4 * count);
  let e = 0;
  for (const ring of rings) {
    for (let i = 0; i + 1 < ring.length; i++, e += 4) {
      edges[e] = ring[i][0];
      edges[e + 1] = ring[i][1];
      edges[e + 2] = ring[i + 1][0];
      edges[e + 3] = ring[i + 1][1];
    }
  }
  const bands = Math.max(1, Math.min(4096, Math.ceil(count / 8)));
  const polygon = {
    edges,
    south,
    north,
    height: (north - south) / bands,
    bandStart: new Int32Array(bands + 1),
    bandEdges: new Int32Array(0),
  };
  // Each edge is listed in every band between its ends' bands.
  const span = (edge: number): [number, number] => {
    const [y1, y2] = [edges[4 * edge + 1], edges[4 * edge + 3]];
    return [bandOf(polygon, Math.min(y1, y2)), bandOf(polygon, Math.max(y1, y2))];
  };
  for (let edge = 0; edge < count; edge++) {
    const [first, last] = span(edge);
    for (let band = first; band <= last; band++) polygon.bandStart[band + 1]++;
  }
  for (let band = 0; band < bands; band++) {
    polygon.bandStart[band + 1] += polygon.bandStart[band];
  }
  polygon.bandEdges = new Int32Array(polygon.bandStart[bands]);
  const filled = polygon.bandStart.slice(0, bands);
  for (let edge = 0; edge < count; edge++) {
    const [first, last] = span(edge);
    for (let band = first; band <= last; band++) polygon.bandEdges[filled[band]++] = edge;
  }
  return polygon;
}

/**
 * point-in-polygon-hao's answer for a polygon (1 inside, 0 on its boundary,
 * -1 outside), from the edges in the point's band. Only an edge that reaches
 * the point's latitude can cross the ray from it, or hold it, so the others,
 * which the package also visits, change nothing.
 */
function bandedPointInPolygon([x, y]: Position, polygon: BandedPolygon): number {
  if (!(y >= polygon.south && y <= polygon.north)) return -1;
  const { edges, bandStart, bandEdges } = polygon;
  const band = bandOf(polygon, y);
  let crossings = 0;
  for (let k = bandStart[band]; k < bandStart[band + 1]; k++) {
    const e = 4 * bandEdges[k];
    // As the package works it out.
    const u1 = edges[e] - x;
    const v1 = edges[e + 1] - y;
    const u2 = edges[e + 2] - x;
    const v2 = edges[e + 3] - y;
    if (v1 === 0 && v2 === 0) {
      if ((u2 <= 0 && u1 >= 0) || (u1 <= 0 && u2 >= 0)) return 0;
    } else if ((v2 >= 0 && v1 <= 0) || (v2 <= 0 && v1 >= 0)) {
      const f = orient2d(u1, u2, v1, v2, 0, 0);
      if (f === 0) return 0;
      if ((f > 0 && v2 > 0 && v1 <= 0) || (f < 0 && v2 <= 0 && v1 > 0)) crossings++;
    }
  }
  return crossings % 2 === 0 ? -1 : 1;
}

/** Features with more vertices than this are banded before testing zones against them. */
const BANDED_VERTICES = 64;

/**
 * turf.booleanPointInPolygon for many points against one feature: the
 * feature is banded the first time, unless it is small or has a ring Turf
 * would reject, which Turf then tests.
 */
export function pointInFeature() {
  const banded = new Map<Feature, BandedPolygon[] | null>();
  return (point: Position, feature: Feature<Polygon | MultiPolygon>): boolean => {
    let polygons = banded.get(feature);
    if (polygons === undefined) {
      const all = polygonsOf(feature.geometry);
      const rings = all.flat();
      // Turf throws for a ring that isn't closed in either coordinate, and
      // a band can't be found for a coordinate that isn't a number.
      const valid = rings.every(
        (ring) =>
          ring.length > 0 &&
          (ring[0][0] === ring[ring.length - 1][0] || ring[0][1] === ring[ring.length - 1][1]) &&
          ring.every(([x, y]) => Number.isFinite(x) && Number.isFinite(y)),
      );
      const vertices = rings.reduce((sum, ring) => sum + ring.length, 0);
      polygons = valid && vertices > BANDED_VERTICES ? all.map(bandPolygon) : null;
      banded.set(feature, polygons);
    }
    if (!polygons) return turf.booleanPointInPolygon(point, feature);
    const box = feature.bbox;
    if (
      box &&
      !(box[0] <= point[0] && box[1] <= point[1] && box[2] >= point[0] && box[3] >= point[1])
    )
      return false;
    let inside = false;
    for (const polygon of polygons) {
      const result = bandedPointInPolygon(point, polygon);
      if (result === 0) return true;
      if (result > 0) inside = true;
    }
    return inside;
  };
}

// In degrees, about 0.01 mm: far above rounding errors, far below map detail.
const TOUCHING = 1e-10;

/** Whether a vertex of `rings` lies on an edge of `others`. */
function hasVertexOnEdge(rings: Position[][], others: Position[][]): boolean {
  for (const ring of rings) {
    for (const [x, y] of ring) {
      for (const other of others) {
        for (let i = 1; i < other.length; i++) {
          const [x1, y1] = other[i - 1];
          const dx = other[i][0] - x1;
          const dy = other[i][1] - y1;
          const length2 = dx * dx + dy * dy;
          const along = length2
            ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / length2))
            : 0;
          const offX = x - (x1 + along * dx);
          const offY = y - (y1 + along * dy);
          if (offX * offX + offY * offY < TOUCHING * TOUCHING) return true;
        }
      }
    }
  }
  return false;
}

export function calculateFilterZoneIndexes(
  circles: Feature<Polygon | MultiPolygon>[],
  regions: FeatureCollection<Polygon | MultiPolygon>[],
): number[] {
  if (!circles || !circles.length) return [];
  if (!regions || !regions.length) return circles.map((_, i) => i);

  // Empty region yields []
  for (const r of regions) {
    if (!r || !r.features || r.features.length === 0) {
      return [];
    }
    for (const f of r.features) {
      if (!f || !f.geometry) {
        throw new Error("unionRegion: feature has invalid or null geometry");
      }
    }
  }

  // Precompute region features and their bounding boxes without expensive union
  const preparedRegions = regions.map((r) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const features = r.features.map((f) => {
      const bbox = turf.bbox(f);
      minX = Math.min(minX, bbox[0]);
      minY = Math.min(minY, bbox[1]);
      maxX = Math.max(maxX, bbox[2]);
      maxY = Math.max(maxY, bbox[3]);
      return { feature: f, bbox };
    });
    return {
      bbox: [minX, minY, maxX, maxY] as BBox,
      features,
    };
  });

  // Precompute circle bounding boxes
  const circleBboxes: BBox[] = circles.map((c) => turf.bbox(c));
  const isInside = pointInFeature();
  const ringBox = ringBoxes();

  const surviving: number[] = [];
  for (let i = 0; i < circles.length; i++) {
    const circle = circles[i];
    if (!circle || !circle.geometry) continue;
    const cBbox = circleBboxes[i];
    // Turf tests the circle against every vertex of a feature, so test
    // only the part around the circle. The padding keeps the cut's own
    // edges off the circle, also off a zone of radius 0.
    const pad = Math.max(cBbox[2] - cBbox[0], cBbox[3] - cBbox[1]) * 0.05 || 1e-9;
    const around: BBox = [cBbox[0] - pad, cBbox[1] - pad, cBbox[2] + pad, cBbox[3] + pad];
    const onCircle = turf.coordAll(circle)[0];
    const circleRings = polygonsOf(circle.geometry).flat();
    let intersectsAll = true;

    for (const reg of preparedRegions) {
      // Bounding box pruning: disjoint region bbox cannot intersect
      if (
        cBbox[0] > reg.bbox[2] ||
        cBbox[2] < reg.bbox[0] ||
        cBbox[1] > reg.bbox[3] ||
        cBbox[3] < reg.bbox[1]
      ) {
        intersectsAll = false;
        break;
      }

      // Circle intersects region if it intersects at least one feature
      let intersectsAnyFeature = false;
      for (const { feature, bbox: fBbox } of reg.features) {
        if (
          cBbox[0] > fBbox[2] ||
          cBbox[2] < fBbox[0] ||
          cBbox[1] > fBbox[3] ||
          cBbox[3] < fBbox[1]
        ) {
          continue;
        }
        // Most zones lie well inside most regions.
        if (isInside(onCircle, feature)) {
          intersectsAnyFeature = true;
          break;
        }
        const nearby = partInBox(feature.geometry, around, ringBox);
        if (!nearby.length) continue;
        // Cutting moves an edge by a rounding error. That decides
        // the answer only where the zone touches the feature's edge,
        // so there the whole feature is tested.
        const nearbyRings = nearby.flat();
        const touching =
          hasVertexOnEdge(circleRings, nearbyRings) || hasVertexOnEdge(nearbyRings, circleRings);
        if (turf.booleanIntersects(circle, touching ? feature : turf.multiPolygon(nearby))) {
          intersectsAnyFeature = true;
          break;
        }
      }

      if (!intersectsAnyFeature) {
        intersectsAll = false;
        break;
      }
    }

    if (intersectsAll) {
      surviving.push(i);
    }
  }

  return surviving;
}
