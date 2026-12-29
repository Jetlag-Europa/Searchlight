import type { Position } from "@searchlight/shared";

import { canonicalArcDirection, vertexGraph } from "@/lib/creator/geometry/borders";
import { countGeometryVertices, posEqual, round6 } from "@/lib/creator/geometry/positions";
import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import type { CreatorGeoFeatureItem } from "@/lib/creator/sources/types";

/**
 * Topology-preserving simplification for LineString / MultiLineString layers.
 * Pins endpoints and shared network junctions (vertices with degree != 2) so
 * connected line networks stay joined after simplification.
 */
export function simplifyLineLayerTopology(
  items: readonly CreatorGeoFeatureItem[],
  toleranceMeters: number,
): { items: CreatorGeoFeatureItem[]; vertexCount: number } {
  if (toleranceMeters <= 0) {
    return {
      items: [...items],
      vertexCount: items.reduce((sum, i) => sum + countGeometryVertices(i.geometry), 0),
    };
  }

  const { idOf, connect, isPassedThrough } = vertexGraph();
  const forcedJunctions = new Set<number>();
  const allLines: Position[][] = [];

  const registerLine = (raw: readonly Position[]): number => {
    const cleaned: Position[] = [];
    for (const p of raw) {
      const rounded: Position = [round6(p[0]), round6(p[1])];
      const last = cleaned[cleaned.length - 1];
      if (!last || !posEqual(last, rounded)) cleaned.push(rounded);
    }
    const idx = allLines.length;
    allLines.push(cleaned);
    if (cleaned.length >= 2) {
      const ids = cleaned.map(idOf);
      forcedJunctions.add(ids[0]);
      forcedJunctions.add(ids[ids.length - 1]);
      const seen = new Set<number>();
      ids.forEach((id, i) => {
        if (seen.has(id)) forcedJunctions.add(id);
        seen.add(id);
        if (i > 0) connect(ids[i - 1], id);
      });
    }
    return idx;
  };

  type LineRef =
    | { kind: "other"; item: CreatorGeoFeatureItem }
    | { kind: "LineString"; item: CreatorGeoFeatureItem; lineIdx: number }
    | {
        kind: "MultiLineString";
        item: CreatorGeoFeatureItem;
        lineIndices: number[];
      };

  const refs: LineRef[] = items.map((item) => {
    if (item.geometry.type === "LineString") {
      return {
        kind: "LineString",
        item,
        lineIdx: registerLine(item.geometry.coordinates),
      };
    }
    if (item.geometry.type === "MultiLineString") {
      return {
        kind: "MultiLineString",
        item,
        lineIndices: item.geometry.coordinates.map(registerLine),
      };
    }
    return { kind: "other", item };
  });

  const simplifiedArcs = new Map<string, Position[]>();
  const simplifyLine = (coords: Position[]): Position[] => {
    if (coords.length <= 2) return coords;
    const junctions: number[] = [0];
    for (let i = 1; i < coords.length - 1; i++) {
      const id = idOf(coords[i]);
      if (forcedJunctions.has(id) || !isPassedThrough(id)) {
        junctions.push(i);
      }
    }
    junctions.push(coords.length - 1);

    const out: Position[] = [];
    for (let t = 0; t < junctions.length - 1; t++) {
      const seg = coords.slice(junctions[t], junctions[t + 1] + 1);
      const { canonical, reversed } = canonicalArcDirection(seg);
      const sig = canonical.map(idOf).join();
      let simp = simplifiedArcs.get(sig);
      if (!simp) {
        simp = simplifyPathMeters(canonical, toleranceMeters);
        simplifiedArcs.set(sig, simp);
      }
      const oriented = reversed ? [...simp].reverse() : simp;
      if (out.length === 0) out.push(...oriented);
      else out.push(...oriented.slice(1));
    }
    return out.length >= 2 ? out : coords;
  };

  const finalLines = allLines.map(simplifyLine);
  const nextItems: CreatorGeoFeatureItem[] = refs.map((ref) => {
    if (ref.kind === "other") return ref.item;
    if (ref.kind === "LineString") {
      return {
        ...ref.item,
        geometry: {
          type: "LineString",
          coordinates: finalLines[ref.lineIdx],
        },
      };
    }
    return {
      ...ref.item,
      geometry: {
        type: "MultiLineString",
        coordinates: ref.lineIndices.map((idx) => finalLines[idx]),
      },
    };
  });

  const vertexCount = nextItems.reduce((sum, i) => sum + countGeometryVertices(i.geometry), 0);
  return { items: nextItems, vertexCount };
}
