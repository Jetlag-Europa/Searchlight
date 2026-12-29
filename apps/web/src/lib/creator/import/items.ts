import type { GeoJsonGeometry } from "@searchlight/shared";

import type { ImportedRawFeature } from "@/lib/creator/import/parsed";
import type { Place } from "@/lib/creator/state/doc";

type Part = Pick<ImportedRawFeature, "name" | "geometry">;

/** Several lines, or several shapes, as one. */
function joined(parts: readonly GeoJsonGeometry[]): GeoJsonGeometry {
  if (parts.length === 1) return parts[0];
  const lines = parts.flatMap((g) =>
    g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [],
  );
  if (lines.length) return { type: "MultiLineString", coordinates: lines };
  const shapes = parts.flatMap((g) =>
    g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [],
  );
  return { type: "MultiPolygon", coordinates: shapes };
}

/**
 * A file's features as places of a question. Lines and shapes with the same name
 * are parts of one, unless `areSeparate`; pins never are.
 */
export function placesFrom(features: readonly Part[], areSeparate = false): Place[] {
  const parts = new Map<string, GeoJsonGeometry[]>();
  features.forEach(({ name, geometry }, i) => {
    const key = areSeparate || geometry.type === "Point" ? String(i) : name.trim();
    parts.set(key, [...(parts.get(key) ?? []), geometry]);
  });
  const names = areSeparate || features[0]?.geometry.type === "Point" ? features : null;
  return [...parts].map(([key, geometries], i) => ({
    uid: crypto.randomUUID(),
    name: names ? names[i].name : key,
    geometry: joined(geometries),
    enabled: true,
  }));
}
