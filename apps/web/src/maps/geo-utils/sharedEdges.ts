import type { Path64, Paths64 } from "clipper2-ts";

/**
 * The same paths without the edges that two of them follow in opposite
 * directions, such as the border between neighbours. What each place is
 * inside of stays the same, so clipping these gives the same area, with only
 * the outer borders left to go through.
 */
export function withoutSharedEdges(paths: Paths64): Paths64 {
  let count = 0;
  for (const path of paths) count += path.length;
  // Every distinct point, in a hash table with room to spare.
  const size = 2 ** Math.ceil(Math.log2(2 * count + 2));
  const table = new Int32Array(size).fill(-1);
  const points: Path64 = [];
  const pointId = (point: { x: number; y: number }) => {
    let slot = (Math.imul(point.x | 0, 0x9e3779b1) ^ Math.imul(point.y | 0, 0x85ebca6b)) >>> 0;
    slot = (slot ^ (slot >>> 15)) & (size - 1);
    for (; ; slot = (slot + 1) & (size - 1)) {
      const id = table[slot];
      if (id < 0) return (table[slot] = points.push(point) - 1);
      if (points[id].x === point.x && points[id].y === point.y) return id;
    }
  };
  // For each point, the edges that leave it, as a linked list.
  const to = new Int32Array(count);
  const next = new Int32Array(count);
  const leaving = new Int32Array(count).fill(-1);
  let edges = 0;
  let shared = false;
  /** Takes an edge out, and returns whether there was one. */
  const remove = (from: number, end: number) => {
    let previous = -1;
    for (let edge = leaving[from]; edge >= 0; edge = next[edge]) {
      if (to[edge] === end) {
        if (previous < 0) leaving[from] = next[edge];
        else next[previous] = next[edge];
        return true;
      }
      previous = edge;
    }
    return false;
  };
  for (const path of paths) {
    let from = pointId(path[path.length - 1]);
    for (const point of path) {
      const end = pointId(point);
      if (end !== from) {
        if (remove(end, from)) shared = true;
        else {
          to[edges] = end;
          next[edges] = leaving[from];
          leaving[from] = edges++;
        }
      }
      from = end;
    }
  }
  if (!shared) return paths;
  // As many edges reach a point as leave it, so following them comes back round.
  const rings: Paths64 = [];
  for (let start = 0; start < points.length; start++) {
    while (leaving[start] >= 0) {
      const ring: Path64 = [];
      let at = start;
      do {
        ring.push(points[at]);
        const edge = leaving[at];
        leaving[at] = next[edge];
        at = to[edge];
      } while (at !== start);
      rings.push(ring);
    }
  }
  return rings;
}
