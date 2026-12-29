import type { GeoJsonGeometry, Position } from "@searchlight/shared";

import { countGeometryVertices } from "@/lib/creator/geometry/positions";

export type GeometryFamily = "points" | "lines" | "polygons";

export function familyOf({ type }: Pick<GeoJsonGeometry, "type">): GeometryFamily {
  if (type === "Point") return "points";
  return type === "LineString" || type === "MultiLineString" ? "lines" : "polygons";
}

export const sumFeatureVertices = (items: readonly { geometry: GeoJsonGeometry }[]): number =>
  items.reduce((sum, item) => sum + countGeometryVertices(item.geometry), 0);

/** A shape with an inside. */
export type Shape = Extract<GeoJsonGeometry, { type: "Polygon" | "MultiPolygon" }>;

export const isShape = (geometry: GeoJsonGeometry): geometry is Shape =>
  familyOf(geometry) === "polygons";

export const polygonsOf = (shape: Shape): Position[][][] =>
  shape.type === "Polygon" ? [shape.coordinates] : shape.coordinates;

/** The lines to draw it with; none for a point. */
export function linesOf(geometry: GeoJsonGeometry): Position[][] {
  if (isShape(geometry)) return polygonsOf(geometry).flat();
  if (geometry.type === "Point") return [];
  return geometry.type === "LineString" ? [geometry.coordinates] : geometry.coordinates;
}
