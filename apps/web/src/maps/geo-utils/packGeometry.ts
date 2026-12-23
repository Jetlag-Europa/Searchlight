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

const isPositions = (value: unknown[]): value is Position[] =>
  value.length > 0 &&
  value.every(
    (position) =>
      Array.isArray(position) &&
      position.length === 2 &&
      typeof position[0] === "number" &&
      typeof position[1] === "number",
  );

export function pack(value: unknown): Packed {
  const lists: Position[][] = [];
  const shapeOf = (part: unknown): unknown => {
    if (Array.isArray(part)) {
      if (!isPositions(part)) return part.map(shapeOf);
      lists.push(part);
      return POSITIONS;
    }
    if (part && typeof part === "object") {
      return Object.fromEntries(Object.entries(part).map(([key, item]) => [key, shapeOf(item)]));
    }
    return part;
  };
  const shape = shapeOf(value);
  const sizes = Uint32Array.from(lists, (list) => list.length);
  const xy = new Float64Array(2 * sizes.reduce((sum, size) => sum + size, 0));
  let at = 0;
  for (const list of lists) {
    for (let i = 0; i < list.length; i++) {
      xy[at++] = list[i][0];
      xy[at++] = list[i][1];
    }
  }
  return { shape, xy, sizes };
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
