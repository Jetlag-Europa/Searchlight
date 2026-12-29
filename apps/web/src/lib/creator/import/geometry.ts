import type { GeoJsonGeometry, Position } from "@searchlight/shared";

import { posEqual, round6 } from "@/lib/creator/geometry/positions";

/** A position in degrees, or null when it isn't one. */
export function validPosition(raw: unknown): Position | null {
  if (!Array.isArray(raw)) return null;
  const [lng, lat] = raw as unknown[];
  if (typeof lng !== "number" || typeof lat !== "number") return null;
  // Also false for NaN.
  return Math.abs(lng) <= 180 && Math.abs(lat) <= 90 ? [round6(lng), round6(lat)] : null;
}

/** The usable positions, without repeating one right away. Corners at 0, 0 are never meant. */
function cleanPath(coords: unknown): Position[] {
  if (!Array.isArray(coords)) return [];
  const path: Position[] = [];
  for (const raw of coords) {
    const at = validPosition(raw);
    if (at && !posEqual(at, [0, 0]) && !(path.length && posEqual(at, path[path.length - 1])))
      path.push(at);
  }
  return path;
}

function cleanRing(coords: unknown): Position[] | null {
  const ring = cleanPath(coords);
  if (ring.length >= 3 && !posEqual(ring[0], ring[ring.length - 1])) ring.push([...ring[0]]);
  return ring.length >= 4 ? ring : null;
}

function cleanPolygon(rings: unknown): Position[][] | null {
  if (!Array.isArray(rings) || rings.length === 0) return null;
  const outer = cleanRing(rings[0]);
  if (!outer) return null;
  const holes = rings
    .slice(1)
    .map(cleanRing)
    .filter((r): r is Position[] => r !== null);
  return [outer, ...holes];
}

export function normalizeAnyGeometry(raw: unknown): GeoJsonGeometry[] {
  if (!raw || typeof raw !== "object") return [];
  const g = raw as {
    type?: string;
    coordinates?: unknown;
    geometries?: unknown[];
  };
  switch (g.type) {
    case "Point": {
      const p = validPosition(g.coordinates);
      return p ? [{ type: "Point", coordinates: p }] : [];
    }
    case "MultiPoint":
      return Array.isArray(g.coordinates)
        ? g.coordinates.flatMap((c) => {
            const p = validPosition(c);
            return p ? [{ type: "Point" as const, coordinates: p }] : [];
          })
        : [];
    case "LineString": {
      const line = cleanPath(g.coordinates);
      return line.length >= 2 ? [{ type: "LineString", coordinates: line }] : [];
    }
    case "MultiLineString": {
      if (!Array.isArray(g.coordinates)) return [];
      const lines = g.coordinates.map(cleanPath).filter((l) => l.length >= 2);
      if (lines.length === 0) return [];
      return lines.length === 1
        ? [{ type: "LineString", coordinates: lines[0] }]
        : [{ type: "MultiLineString", coordinates: lines }];
    }
    case "Polygon": {
      const poly = cleanPolygon(g.coordinates);
      return poly ? [{ type: "Polygon", coordinates: poly }] : [];
    }
    case "MultiPolygon": {
      if (!Array.isArray(g.coordinates)) return [];
      const polys = g.coordinates.map(cleanPolygon).filter((p): p is Position[][] => p !== null);
      if (polys.length === 0) return [];
      return polys.length === 1
        ? [{ type: "Polygon", coordinates: polys[0] }]
        : [{ type: "MultiPolygon", coordinates: polys }];
    }
    case "GeometryCollection": {
      if (!Array.isArray(g.geometries)) return [];
      const parts = g.geometries.flatMap(normalizeAnyGeometry);
      const points = parts.filter((p) => p.type === "Point");
      const lineCoords = parts.flatMap((p) =>
        p.type === "LineString"
          ? [p.coordinates]
          : p.type === "MultiLineString"
            ? p.coordinates
            : [],
      );
      const polyCoords = parts.flatMap((p) =>
        p.type === "Polygon" ? [p.coordinates] : p.type === "MultiPolygon" ? p.coordinates : [],
      );
      const merged: GeoJsonGeometry[] = [...points];
      if (lineCoords.length === 1) {
        merged.push({ type: "LineString", coordinates: lineCoords[0] });
      } else if (lineCoords.length > 1) {
        merged.push({
          type: "MultiLineString",
          coordinates: lineCoords,
        });
      }
      if (polyCoords.length === 1) {
        merged.push({ type: "Polygon", coordinates: polyCoords[0] });
      } else if (polyCoords.length > 1) {
        merged.push({
          type: "MultiPolygon",
          coordinates: polyCoords,
        });
      }
      return merged;
    }
    default:
      return [];
  }
}
