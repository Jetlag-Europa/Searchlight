import type { PlayAreaFeature, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import { orient2d } from "robust-predicates";

type PointTest = (lng: number, lat: number) => boolean;

/**
 * A polygon's edges filed under the bands of latitude they reach into. A test
 * is turf.booleanPointInPolygon's, over the edges in the point's band instead
 * of every edge: those outside it never count there.
 */
function polygonTest(rings: Position[][]): PointTest {
  const edges: number[] = [];
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [lng, lat] = ring[i];
      if (lng < west) west = lng;
      if (lng > east) east = lng;
      if (lat < south) south = lat;
      if (lat > north) north = lat;
      if (i > 0) edges.push(ring[i - 1][0], ring[i - 1][1], lng, lat);
    }
  }
  const count = Math.max(1, Math.ceil(edges.length / 16));
  const height = (north - south) / count || 1;
  const bandOf = (lat: number) => Math.min(count - 1, Math.floor((lat - south) / height));
  const bands: number[][] = Array.from({ length: count }, () => []);
  for (let e = 0; e < edges.length; e += 4) {
    const a = bandOf(edges[e + 1]);
    const b = bandOf(edges[e + 3]);
    for (let band = Math.min(a, b); band <= Math.max(a, b); band++) bands[band].push(e);
  }

  return (lng, lat) => {
    if (!(lng >= west && lng <= east && lat >= south && lat <= north)) return false;
    let inside = false;
    for (const e of bands[bandOf(lat)]) {
      const u1 = edges[e] - lng;
      const v1 = edges[e + 1] - lat;
      const u2 = edges[e + 2] - lng;
      const v2 = edges[e + 3] - lat;
      if (v1 === 0 && v2 === 0) {
        // On an edge counts as inside.
        if ((u2 <= 0 && u1 >= 0) || (u1 <= 0 && u2 >= 0)) return true;
      } else if ((v2 >= 0 && v1 <= 0) || (v2 <= 0 && v1 >= 0)) {
        const side = orient2d(u1, u2, v1, v2, 0, 0);
        if (side === 0) return true;
        if ((side > 0 && v2 > 0 && v1 <= 0) || (side < 0 && v2 <= 0 && v1 > 0)) inside = !inside;
      }
    }
    return inside;
  };
}

const tests = new WeakMap<object, PointTest>();

/** Whether a point lies in an area or on its border, for asking about many points. */
export function pointInArea(area: PlayAreaFeature, lng: number, lat: number): boolean {
  const { geometry } = area;
  let test = tests.get(geometry);
  if (!test) {
    const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
    const closed = polygons.every((rings) =>
      rings.every((ring) => {
        const last = ring[ring.length - 1];
        return ring.length > 0 && ring[0][0] === last[0] && ring[0][1] === last[1];
      }),
    );
    if (closed && !("bbox" in geometry)) {
      const parts = polygons.map(polygonTest);
      test = (x, y) => parts.some((part) => part(x, y));
    } else {
      // Turf has its own answers for these.
      test = (x, y) => turf.booleanPointInPolygon([x, y], geometry);
    }
    tests.set(geometry, test);
  }
  return test(lng, lat);
}
