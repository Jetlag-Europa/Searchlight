import * as turf from "@turf/turf";
import type { BBox, Feature, FeatureCollection, MultiPolygon, Polygon, Position } from "geojson";

export type FilterZoneRequest = {
  kind: "filterZone";
  circles: Feature<Polygon | MultiPolygon>[];
  regions: FeatureCollection<Polygon | MultiPolygon>[];
};

interface PreparedRing {
  ring: Position[];
  bbox: BBox;
  /** The box of every RUN edges: west, south, east, north. */
  runs: Float64Array;
}

const RUN = 32;

interface PreparedPolygon {
  outer: PreparedRing;
  holes: PreparedRing[];
}

interface PreparedFeature {
  feature: Feature<Polygon | MultiPolygon>;
  bbox: BBox;
  polygons: PreparedPolygon[];
}

const polygonsOf = (geometry: Polygon | MultiPolygon): Position[][][] =>
  geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;

function ringBbox(ring: Position[]): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < ring.length; i++) {
    const x = ring[i][0];
    const y = ring[i][1];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return [minX, minY, maxX, maxY];
}

function boxesDisjoint(a: BBox, b: BBox): boolean {
  return a[0] > b[2] || a[2] < b[0] || a[1] > b[3] || a[3] < b[1];
}

function pointInBox([x, y]: Position, box: BBox): boolean {
  return x >= box[0] && x <= box[2] && y >= box[1] && y <= box[3];
}

function pointInRing([x, y]: Position, { ring, runs }: PreparedRing): boolean {
  let inside = false;
  for (let run = 0, first = 0; run < runs.length; run += 4, first += RUN) {
    // Only edges level with the point and east of it matter.
    if (y < runs[run + 1] || y > runs[run + 3] || x > runs[run + 2]) continue;
    const last = Math.min(first + RUN, ring.length);
    for (let i = first; i < last; i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[i ? i - 1 : ring.length - 1];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
  }
  return inside;
}

/** Whether any edge may come into the box; if none does, the box is all inside or all outside. */
function edgesNear(polygons: PreparedPolygon[], box: BBox): boolean {
  const near = ({ bbox, runs }: PreparedRing) => {
    if (boxesDisjoint(bbox, box)) return false;
    for (let run = 0; run < runs.length; run += 4) {
      if (
        runs[run] <= box[2] &&
        runs[run + 2] >= box[0] &&
        runs[run + 1] <= box[3] &&
        runs[run + 3] >= box[1]
      ) {
        return true;
      }
    }
    return false;
  };
  return polygons.some(({ outer, holes }) => near(outer) || holes.some(near));
}

function pointInsidePrepared(point: Position, polygons: PreparedPolygon[]): boolean {
  for (const { outer, holes } of polygons) {
    if (!pointInBox(point, outer.bbox) || !pointInRing(point, outer)) continue;
    let inHole = false;
    for (const hole of holes) {
      if (pointInBox(point, hole.bbox) && pointInRing(point, hole)) {
        inHole = true;
        break;
      }
    }
    if (!inHole) return true;
  }
  return false;
}

function clipRingToBox(ring: Position[], box: BBox): Position[] | undefined {
  return turf.bboxClip({ type: "Polygon", coordinates: [ring] }, box).geometry.coordinates[0] as
    | Position[]
    | undefined;
}

function partInBox(polygons: PreparedPolygon[], box: BBox): Position[][][] {
  const part: Position[][][] = [];
  for (const { outer, holes } of polygons) {
    if (boxesDisjoint(outer.bbox, box)) continue;
    const cutOuter = clipRingToBox(outer.ring, box);
    if (!cutOuter) continue;
    const rings: Position[][] = [cutOuter];
    for (const hole of holes) {
      if (boxesDisjoint(hole.bbox, box)) continue;
      const cutHole = clipRingToBox(hole.ring, box);
      if (cutHole) rings.push(cutHole);
    }
    part.push(rings);
  }
  return part;
}

const TOUCHING_SQ = 1e-10 * 1e-10;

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
          if (offX * offX + offY * offY < TOUCHING_SQ) return true;
        }
      }
    }
  }
  return false;
}

function prepareRing(ring: Position[]): PreparedRing {
  const runs = new Float64Array(4 * Math.ceil(ring.length / RUN));
  for (let run = 0, first = 0; run < runs.length; run += 4, first += RUN) {
    // Edge i runs from the point before to point i.
    const points = ring.slice(Math.max(0, first - 1), first + RUN);
    if (first === 0) points.push(ring[ring.length - 1]);
    runs.set(ringBbox(points), run);
  }
  return { ring, bbox: ringBbox(ring), runs };
}

function prepareFeature(feature: Feature<Polygon | MultiPolygon>): PreparedFeature {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const polygons: PreparedPolygon[] = [];
  for (const [outerRing, ...holeRings] of polygonsOf(feature.geometry)) {
    if (!outerRing?.length) continue;
    const outer = prepareRing(outerRing);
    const oBox = outer.bbox;
    if (oBox[0] < minX) minX = oBox[0];
    if (oBox[1] < minY) minY = oBox[1];
    if (oBox[2] > maxX) maxX = oBox[2];
    if (oBox[3] > maxY) maxY = oBox[3];
    polygons.push({ outer, holes: holeRings.filter((ring) => ring?.length).map(prepareRing) });
  }
  return { feature, bbox: [minX, minY, maxX, maxY], polygons };
}

function geometryBbox(geometry: Polygon | MultiPolygon): BBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [outer] of polygonsOf(geometry)) {
    if (!outer) continue;
    const b = ringBbox(outer);
    if (b[0] < minX) minX = b[0];
    if (b[1] < minY) minY = b[1];
    if (b[2] > maxX) maxX = b[2];
    if (b[3] > maxY) maxY = b[3];
  }
  return [minX, minY, maxX, maxY];
}

export function calculateFilterZoneIndexes(
  circles: Feature<Polygon | MultiPolygon>[],
  regions: FeatureCollection<Polygon | MultiPolygon>[],
): number[] {
  if (!circles || !circles.length) return [];
  if (!regions || !regions.length) return circles.map((_, i) => i);

  for (const r of regions) {
    if (!r || !r.features || r.features.length === 0) return [];
    for (const f of r.features) {
      if (!f || !f.geometry) {
        throw new Error("unionRegion: feature has invalid or null geometry");
      }
    }
  }

  const preparedRegions = regions
    .map((r) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      const features = r.features.map((f) => {
        const pf = prepareFeature(f);
        if (pf.bbox[0] < minX) minX = pf.bbox[0];
        if (pf.bbox[1] < minY) minY = pf.bbox[1];
        if (pf.bbox[2] > maxX) maxX = pf.bbox[2];
        if (pf.bbox[3] > maxY) maxY = pf.bbox[3];
        return pf;
      });
      const area = (maxX - minX) * (maxY - minY);
      return { bbox: [minX, minY, maxX, maxY] as BBox, area, features };
    })
    .sort((a, b) => a.area - b.area);

  const surviving: number[] = [];
  for (let i = 0; i < circles.length; i++) {
    const circle = circles[i];
    if (!circle || !circle.geometry) continue;
    const cBbox = geometryBbox(circle.geometry);
    const pad = Math.max(cBbox[2] - cBbox[0], cBbox[3] - cBbox[1]) * 0.05 || 1e-9;
    const around: BBox = [cBbox[0] - pad, cBbox[1] - pad, cBbox[2] + pad, cBbox[3] + pad];
    const circleRings = polygonsOf(circle.geometry).flat();
    const onCircle = circleRings[0]?.[0];
    let intersectsAll = true;

    for (const reg of preparedRegions) {
      if (boxesDisjoint(cBbox, reg.bbox)) {
        intersectsAll = false;
        break;
      }

      let intersectsAnyFeature = false;
      for (const { feature, bbox: fBbox, polygons } of reg.features) {
        if (boxesDisjoint(cBbox, fBbox)) continue;
        if (onCircle && pointInsidePrepared(onCircle, polygons)) {
          intersectsAnyFeature = true;
          break;
        }
        if (!edgesNear(polygons, around)) continue;
        const nearby = partInBox(polygons, around);
        if (!nearby.length) continue;
        // Clipping can shift an edge by rounding error; fall back to full feature when touching.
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

    if (intersectsAll) surviving.push(i);
  }

  return surviving;
}
