import type { Position } from "geojson";

// Copying a geometry to or from a worker, or into the browser's storage, takes
// far longer with an array per position than with a typed array per ring.

/** A list of nothing but [x, y] positions as one array, or undefined. */
function packPositions(list: unknown[]): Float64Array | undefined {
  const packed = new Float64Array(2 * list.length);
  for (let i = 0; i < list.length; i++) {
    const position = list[i];
    if (!Array.isArray(position) || position.length !== 2) return undefined;
    if (typeof position[0] !== "number" || typeof position[1] !== "number") return undefined;
    packed[2 * i] = position[0];
    packed[2 * i + 1] = position[1];
  }
  return packed;
}

function convert(value: unknown, change: (item: unknown) => unknown): unknown {
  if (Array.isArray(value)) return value.map(change);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, change(item)]));
  }
  return value;
}

/** The value with a Float64Array in place of each list of positions. */
export function pack(value: unknown): unknown {
  const positions = Array.isArray(value) && value.length ? packPositions(value) : undefined;
  return positions ?? convert(value, pack);
}

export function unpack(value: unknown): unknown {
  if (!(value instanceof Float64Array)) return convert(value, unpack);
  const positions: Position[] = [];
  for (let i = 0; i < value.length; i += 2) positions.push([value[i], value[i + 1]]);
  return positions;
}
