import type { GeoJsonGeometry } from "@searchlight/shared";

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
