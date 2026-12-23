import type { Position } from "geojson";

/**
 * A value whose coordinates are in one typed array: far quicker to post to a
 * worker or to store than as an array for each position, and transferable.
 */
export interface Packed {
  /** The value, with POSITIONS in place of each list of positions. */
  shape: unknown;
  xy: Float64Array;
  /** How many positions each list has, in the order they come up. */
  sizes: Uint32Array;
}

const POSITIONS = "\0positions";

export function pack(value: unknown): Packed {
  const sizes: number[] = [];
  let xy = new Float64Array(1024);
  let at = 0;
  /** Adds a list if it is all plain positions, and says whether it was. */
  const addPositions = (list: unknown[]) => {
    if (typeof (list[0] as unknown[] | null | undefined)?.[0] !== "number") return false;
    if (at + 2 * list.length > xy.length) {
      const larger = new Float64Array(2 * (at + 2 * list.length));
      larger.set(xy.subarray(0, at));
      xy = larger;
    }
    let next = at;
    for (let i = 0; i < list.length; i++) {
      const position = list[i];
      if (!Array.isArray(position) || position.length !== 2) return false;
      const x: unknown = position[0];
      const y: unknown = position[1];
      if (typeof x !== "number" || typeof y !== "number") return false;
      xy[next++] = x;
      xy[next++] = y;
    }
    at = next;
    sizes.push(list.length);
    return true;
  };
  const shapeOf = (part: unknown): unknown => {
    if (Array.isArray(part)) return addPositions(part) ? POSITIONS : part.map(shapeOf);
    if (part && typeof part === "object") {
      return Object.fromEntries(Object.entries(part).map(([key, item]) => [key, shapeOf(item)]));
    }
    return part;
  };
  const shape = shapeOf(value);
  return { shape, xy: xy.slice(0, at), sizes: Uint32Array.from(sizes) };
}

export function unpack({ shape, xy, sizes }: Packed): unknown {
  let at = 0;
  let list = 0;
  const valueOf = (part: unknown): unknown => {
    if (part === POSITIONS) {
      const positions: Position[] = new Array(sizes[list++]);
      for (let i = 0; i < positions.length; i++, at += 2) positions[i] = [xy[at], xy[at + 1]];
      return positions;
    }
    if (Array.isArray(part)) return part.map(valueOf);
    if (part && typeof part === "object") {
      return Object.fromEntries(Object.entries(part).map(([key, item]) => [key, valueOf(item)]));
    }
    return part;
  };
  return valueOf(shape);
}
