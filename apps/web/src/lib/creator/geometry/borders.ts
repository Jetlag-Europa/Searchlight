import type { Position } from "@searchlight/shared";

import { posEqual, round6 } from "@/lib/creator/geometry/positions";
import { positionIds } from "@/lib/positionIds";

export function comparePos(a: Position, b: Position): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  return a[1] - b[1];
}

export function canonicalArcDirection(arc: Position[]): {
  canonical: Position[];
  reversed: boolean;
} {
  const n = arc.length;
  if (n < 2) return { canonical: arc, reversed: false };
  let cmp = comparePos(arc[0], arc[n - 1]);
  if (cmp === 0) {
    for (let i = 1; i < Math.floor(n / 2); i++) {
      cmp = comparePos(arc[i], arc[n - 1 - i]);
      if (cmp !== 0) break;
    }
  }
  if (cmp > 0) {
    return { canonical: [...arc].reverse(), reversed: true };
  }
  return { canonical: arc, reversed: false };
}

export function cleanUniqueRingVertices(ring: readonly Position[]): Position[] {
  const out: Position[] = [];
  for (const raw of ring) {
    const p: Position = [round6(raw[0]), round6(raw[1])];
    const last = out[out.length - 1];
    if (!last || !posEqual(last, p)) {
      out.push(p);
    }
  }
  if (out.length > 1 && posEqual(out[0], out[out.length - 1])) {
    out.pop();
  }
  return out;
}

/** A layer's vertices by number, and where its borders or lines meet. */
export function vertexGraph() {
  const idOf = positionIds();
  const neighbors: Set<number>[] = [];
  const connect = (a: number, b: number) => {
    if (a === b) return;
    (neighbors[a] ??= new Set()).add(b);
    (neighbors[b] ??= new Set()).add(a);
  };
  /** Whether it has two neighbours, as every vertex along a border or a line has. */
  const isPassedThrough = (id: number) => neighbors[id]?.size === 2;
  return { idOf, connect, isPassedThrough };
}
