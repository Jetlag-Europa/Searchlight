import type { Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import {
  canonicalArcDirection,
  cleanUniqueRingVertices,
  comparePos,
  vertexGraph,
} from "@/lib/creator/geometry/borders";
import { countGeometryVertices, posEqual } from "@/lib/creator/geometry/positions";
import { simplifyPathMeters } from "@/lib/creator/geometry/simplifyPath";
import type { CreatorGeoFeatureItem } from "@/lib/creator/sources/types";

/** Drops islands and holes smaller than this, as long as something is left. */
function withoutCrumbs(item: CreatorGeoFeatureItem, squareMeters: number): CreatorGeoFeatureItem {
  const { geometry } = item;
  if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") return item;
  const isLarge = (ring: Position[]) =>
    turf.area({ type: "Polygon", coordinates: [ring] }) >= squareMeters;
  const polygons = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.coordinates;
  const large = polygons.filter(([shell]) => isLarge(shell));
  const kept = (large.length > 0 ? large : polygons).map(([shell, ...holes]) => [
    shell,
    ...holes.filter(isLarge),
  ]);
  return {
    ...item,
    geometry:
      kept.length === 1
        ? { type: "Polygon", coordinates: kept[0] }
        : { type: "MultiPolygon", coordinates: kept },
  };
}

export interface SimplifiedRegions {
  items: CreatorGeoFeatureItem[];
  vertexCount: number;
}

export interface SimplifyRegionsRequest {
  kind: "simplifyRegions";
  items: readonly CreatorGeoFeatureItem[];
  toleranceMeters: number;
}

/**
 * Topology-preserving simplification for Polygon / MultiPolygon layers.
 * Splits every ring at shared topological junctions (vertices where 3+ borders
 * meet or where a ring touches itself), simplifies each unique border arc once
 * in a canonical direction with pinned endpoints, and reassembles rings.
 * Neighbouring polygons keep bit-identical shared borders with zero gaps or
 * overlaps introduced.
 */
export function simplifyPolygonLayerTopology(
  detailed: readonly CreatorGeoFeatureItem[],
  toleranceMeters: number,
): SimplifiedRegions {
  if (toleranceMeters <= 0) {
    return {
      items: [...detailed],
      vertexCount: detailed.reduce((sum, i) => sum + countGeometryVertices(i.geometry), 0),
    };
  }

  const items = detailed.map((item) => withoutCrumbs(item, (toleranceMeters / 2) ** 2));

  // 1. Collect cleaned cyclic rings and build global vertex adjacency graph.
  const { idOf, connect, isPassedThrough } = vertexGraph();
  const selfRepeated = new Set<number>();

  const allRings: Position[][] = [];
  const allRingIds: number[][] = [];
  const rawRings: Position[][] = [];
  type ItemRef =
    | { kind: "other"; item: CreatorGeoFeatureItem }
    | { kind: "Polygon"; item: CreatorGeoFeatureItem; ringIndices: number[] }
    | {
        kind: "MultiPolygon";
        item: CreatorGeoFeatureItem;
        polyRingIndices: number[][];
      };

  const registerRing = (rawRing: readonly Position[]): number => {
    const unique = cleanUniqueRingVertices(rawRing);
    const idx = allRings.length;
    allRings.push(unique);
    rawRings.push(rawRing.map((p) => [p[0], p[1]] as Position));
    const seenInRing = new Set<number>();
    const ids = unique.map(idOf);
    allRingIds.push(ids);
    ids.forEach((id, i) => {
      if (seenInRing.has(id)) selfRepeated.add(id);
      seenInRing.add(id);
      connect(id, ids[(i + 1) % ids.length]);
    });
    return idx;
  };

  const itemRefs: ItemRef[] = items.map((item) => {
    if (item.geometry.type === "Polygon") {
      return {
        kind: "Polygon",
        item,
        ringIndices: item.geometry.coordinates.map(registerRing),
      };
    }
    if (item.geometry.type === "MultiPolygon") {
      return {
        kind: "MultiPolygon",
        item,
        polyRingIndices: item.geometry.coordinates.map((poly) => poly.map(registerRing)),
      };
    }
    return { kind: "other", item };
  });

  // 2. Decompose every ring into canonical shared arcs and simplify each once.
  const originalArcs = new Map<string, Position[]>();
  const simplifiedArcs = new Map<string, Position[]>();
  /** The tolerance each arc is simplified by, less where that made a shape invalid. */
  const tolerances = new Map<string, number>();
  const simplifyArc = (sig: string, tolerance: number) => {
    tolerances.set(sig, tolerance);
    simplifiedArcs.set(sig, simplifyPathMeters(originalArcs.get(sig)!, tolerance));
  };

  const registerArc = (arc: Position[]): { sig: string; reversed: boolean } => {
    const { canonical, reversed } = canonicalArcDirection(arc);
    const sig = canonical.map(idOf).join();
    if (!originalArcs.has(sig)) {
      originalArcs.set(sig, canonical);
      simplifyArc(sig, toleranceMeters);
    }
    return { sig, reversed };
  };

  const ringArcPlans: Array<
    | { mode: "raw"; coords: Position[] }
    | { mode: "arcs"; arcs: Array<{ sig: string; reversed: boolean }> }
  > = allRings.map((unique, ringIdx) => {
    const m = unique.length;
    if (m < 3) {
      return {
        mode: "raw",
        coords: rawRings[ringIdx],
      };
    }

    const junctions: number[] = [];
    allRingIds[ringIdx].forEach((id, i) => {
      if (!isPassedThrough(id) || selfRepeated.has(id)) junctions.push(i);
    });

    // Isolated ring with no degree != 2 junctions (e.g. island / enclave):
    // rotate to canonical start & winding so identical outer/hole rings match.
    if (junctions.length === 0) {
      let minIdx = 0;
      for (let i = 1; i < m; i++) {
        if (comparePos(unique[i], unique[minIdx]) < 0) minIdx = i;
      }
      const rotated = [...unique.slice(minIdx), ...unique.slice(0, minIdx)];
      const reversed = comparePos(rotated[1], rotated[m - 1]) > 0;
      const canonical = reversed
        ? [rotated[0], ...rotated.slice(1).reverse(), rotated[0]]
        : [...rotated, rotated[0]];
      const sig = canonical.map(idOf).join();
      if (!originalArcs.has(sig)) {
        originalArcs.set(sig, canonical);
        simplifyArc(sig, toleranceMeters);
      }
      return { mode: "arcs", arcs: [{ sig, reversed }] };
    }

    const arcs: Array<{ sig: string; reversed: boolean }> = [];
    if (junctions.length === 1) {
      const j = junctions[0];
      const loop = [...unique.slice(j), ...unique.slice(0, j), unique[j]];
      arcs.push(registerArc(loop));
    } else {
      for (let t = 0; t < junctions.length; t++) {
        const start = junctions[t];
        const end = junctions[(t + 1) % junctions.length];
        const seg =
          start < end
            ? unique.slice(start, end + 1)
            : [...unique.slice(start), ...unique.slice(0, end + 1)];
        arcs.push(registerArc(seg));
      }
    }
    return { mode: "arcs", arcs };
  });

  // 3. Reconstruct rings; if any simplified ring/polygon becomes degenerate,
  // self-intersecting, or moves/crosses a hole outside its shell, simplify its
  // arcs less, everywhere so that neighbouring polygons stay aligned.
  const buildRing = (plan: (typeof ringArcPlans)[number]): Position[] => {
    if (plan.mode === "raw") return plan.coords;
    const out: Position[] = [];
    for (const { sig, reversed } of plan.arcs) {
      const pts = simplifiedArcs.get(sig)!;
      const start = out.length === 0 ? 0 : 1;
      if (reversed) {
        for (let i = pts.length - 1 - start; i >= 0; i--) {
          out.push(pts[i]);
        }
      } else {
        for (let i = start; i < pts.length; i++) {
          out.push(pts[i]);
        }
      }
    }
    return out;
  };

  const isRingValid = (ring: Position[]): boolean => {
    if (ring.length < 4 || !posEqual(ring[0], ring[ring.length - 1])) {
      return false;
    }
    try {
      const poly = turf.polygon([ring]);
      if (turf.area(poly) <= 0) return false;
      if (ring.length <= 2000 && turf.kinks(poly).features.length > 0) {
        return false;
      }
      return true;
    } catch {
      return false;
    }
  };

  const polygonRingGroups: number[][] = [];
  for (const ref of itemRefs) {
    if (ref.kind === "Polygon") polygonRingGroups.push(ref.ringIndices);
    else if (ref.kind === "MultiPolygon") {
      polygonRingGroups.push(...ref.polyRingIndices);
    }
  }

  // Map each arc signature to the polygon groups that use it so restoring an
  // arc only re-validates affected polygons instead of rescanning the whole layer.
  const arcToGroups = new Map<string, Set<number>>();
  for (let gIdx = 0; gIdx < polygonRingGroups.length; gIdx++) {
    for (const rIdx of polygonRingGroups[gIdx]) {
      const plan = ringArcPlans[rIdx];
      if (!plan || plan.mode !== "arcs") continue;
      for (const { sig } of plan.arcs) {
        let set = arcToGroups.get(sig);
        if (!set) {
          set = new Set();
          arcToGroups.set(sig, set);
        }
        set.add(gIdx);
      }
    }
  }

  const dirtyGroups = new Set<number>();
  for (let gIdx = 0; gIdx < polygonRingGroups.length; gIdx++) {
    dirtyGroups.add(gIdx);
  }

  while (dirtyGroups.size > 0) {
    const nextIter = dirtyGroups.values().next();
    if (nextIter.done) break;
    const gIdx = nextIter.value;
    dirtyGroups.delete(gIdx);

    const ringGroup = polygonRingGroups[gIdx];
    if (ringGroup.length === 0) continue;
    const rebuiltGroup = ringGroup.map((idx) => buildRing(ringArcPlans[idx]));
    let groupInvalid = rebuiltGroup.some((r) => !isRingValid(r));
    if (!groupInvalid && rebuiltGroup.length > 1) {
      try {
        const outerPoly = turf.polygon([rebuiltGroup[0]]);
        const outerLine = turf.lineString(rebuiltGroup[0]);
        for (let h = 1; h < rebuiltGroup.length; h++) {
          const holePoly = turf.polygon([rebuiltGroup[h]]);
          if (
            !turf.booleanWithin(holePoly, outerPoly) ||
            turf.lineIntersect(outerLine, turf.lineString(rebuiltGroup[h])).features.length > 0
          ) {
            groupInvalid = true;
            break;
          }
        }
      } catch {
        groupInvalid = true;
      }
    }
    if (groupInvalid) {
      for (const rIdx of ringGroup) {
        const plan = ringArcPlans[rIdx];
        if (!plan || plan.mode !== "arcs") continue;
        for (const { sig } of plan.arcs) {
          const tolerance = tolerances.get(sig)!;
          if (tolerance > 0) {
            simplifyArc(sig, tolerance > toleranceMeters / 10 ? tolerance / 3 : 0);
            const affected = arcToGroups.get(sig);
            if (affected) {
              for (const aIdx of affected) dirtyGroups.add(aIdx);
            }
          }
        }
      }
    }
  }

  const finalRings = ringArcPlans.map(buildRing);

  const nextItems: CreatorGeoFeatureItem[] = itemRefs.map((ref) => {
    if (ref.kind === "other") return ref.item;
    if (ref.kind === "Polygon") {
      return {
        ...ref.item,
        geometry: {
          type: "Polygon",
          coordinates: ref.ringIndices.map((idx) => finalRings[idx]),
        },
      };
    }
    return {
      ...ref.item,
      geometry: {
        type: "MultiPolygon",
        coordinates: ref.polyRingIndices.map((poly) => poly.map((idx) => finalRings[idx])),
      },
    };
  });

  const vertexCount = nextItems.reduce((sum, i) => sum + countGeometryVertices(i.geometry), 0);
  return { items: nextItems, vertexCount };
}
