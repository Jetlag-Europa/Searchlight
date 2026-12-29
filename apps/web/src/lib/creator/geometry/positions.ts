import type { GeoJsonGeometry, Position } from "@searchlight/shared";
import type { AllGeoJSON } from "@turf/turf";
import * as turf from "@turf/turf";

export const METERS_PER_DEGREE = (6371008.8 * Math.PI) / 180;

/** Six decimals: about 10 cm. */
export const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function posEqual(a: Position, b: Position): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

/** Counts coordinate vertices in a GeoJSON geometry. */
export function countGeometryVertices(geom: GeoJsonGeometry): number {
  switch (geom.type) {
    case "Point":
      return 1;
    case "LineString":
      return geom.coordinates.length;
    case "MultiLineString":
      return geom.coordinates.reduce((sum, l) => sum + l.length, 0);
    case "Polygon":
      return geom.coordinates.reduce((sum, r) => sum + r.length, 0);
    case "MultiPolygon":
      return geom.coordinates.reduce(
        (sum, poly) => sum + poly.reduce((s, r) => s + r.length, 0),
        0,
      );
  }
}

/** With latitude and longitude switched. */
export const flipAxes = <T extends object>(shape: T): T => turf.flip(shape as AllGeoJSON) as T;
