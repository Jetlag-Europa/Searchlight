import type { Position } from "geojson";

// Copying a geometry to or from a worker, or into the browser's storage, takes
// far longer with an array per position than with a typed array per ring.

const isPosition = (value: unknown): value is [number, number] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "number" &&
  typeof value[1] === "number";

function packPositions(positions: [number, number][]): Float64Array {
  const packed = new Float64Array(2 * positions.length);
  // Twice as fast as packed.set().
  positions.forEach(([x, y], i) => {
    packed[2 * i] = x;
    packed[2 * i + 1] = y;
  });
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
  if (Array.isArray(value) && value.length && value.every(isPosition)) return packPositions(value);
  return convert(value, pack);
}

export function unpack(value: unknown): unknown {
  if (!(value instanceof Float64Array)) return convert(value, unpack);
  const positions: Position[] = [];
  for (let i = 0; i < value.length; i += 2) positions.push([value[i], value[i + 1]]);
  return positions;
}
