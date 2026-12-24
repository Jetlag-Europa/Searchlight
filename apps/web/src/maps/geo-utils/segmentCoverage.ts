/** Five numbers for each segment: its start, how far it goes east and north, and 1 / length². */
export type Segments = Float64Array;
export const SEGMENT = 5;

/** Squared distance from a point to segment `s`. */
export function distance2(segments: Segments, s: number, x: number, y: number): number {
  const o = s * SEGMENT;
  const dx = segments[o + 2];
  const dy = segments[o + 3];
  const px = x - segments[o];
  const py = y - segments[o + 1];
  let t = (px * dx + py * dy) * segments[o + 4];
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - t * dx;
  const ey = py - t * dy;
  return ex * ex + ey * ey;
}

/** A part of the plane nearer than the limit throughout. */
export const INSIDE = -1;

/**
 * Which segments a place may be within `radius` of, unless it is within
 * `limit` of one anyway: a quadtree. Its nodes are numbers: INSIDE, the index
 * of its first quarter in `quarters`, or -2 and below for a leaf.
 */
export class Coverage {
  /** The segments of every leaf, each leaf's from `start` to `end`. */
  readonly members: number[] = [];
  private readonly ends: number[] = [];
  private readonly starts: number[] = [];
  private readonly quarters: number[] = [];
  private readonly root: number;
  private readonly size: number;

  constructor(
    segments: Segments,
    count: number,
    radius: number,
    limit: number,
    private readonly west: number,
    private readonly south: number,
    extent: number,
  ) {
    this.west -= radius + 2;
    this.south -= radius + 2;
    this.size = extent + 2 * radius + 4;
    const smallest = radius / 32;
    const { members, starts, ends, quarters } = this;
    const lists: Int32Array[] = [];
    const build = (x: number, y: number, width: number, length: number, depth: number): number => {
      const list = lists[depth];
      const near = (lists[depth + 1] ??= new Int32Array(count));
      const half = width / 2;
      const midX = x + half;
      const midY = y + half;
      const reach = half * Math.SQRT2;
      const inner = limit - reach;
      const inner2 = inner > 0 ? inner * inner : -1;
      const outer2 = (radius + 2 + reach) ** 2;
      let kept = 0;
      for (let i = 0; i < length; i++) {
        const d2 = distance2(segments, list[i], midX, midY);
        if (d2 <= inner2) return INSIDE;
        if (d2 <= outer2) near[kept++] = list[i];
      }
      if (width <= smallest || kept <= 12) {
        starts.push(members.length);
        for (let i = 0; i < kept; i++) members.push(near[i]);
        ends.push(members.length);
        return -1 - starts.length;
      }
      const node = quarters.length;
      quarters.push(INSIDE, INSIDE, INSIDE, INSIDE);
      let inside = true;
      for (let q = 0; q < 4; q++) {
        const quarter = build(q & 1 ? midX : x, q & 2 ? midY : y, half, kept, depth + 1);
        quarters[node + q] = quarter;
        inside &&= quarter === INSIDE;
      }
      return inside ? INSIDE : node;
    };
    lists[0] = Int32Array.from({ length: count }, (_, i) => i);
    this.root = build(this.west, this.south, this.size, count, 0);
  }

  /** The leaf a place is in, or INSIDE. */
  leafAt(px: number, py: number): number {
    let node = this.root;
    let x = this.west;
    let y = this.south;
    let width = this.size;
    while (node >= 0) {
      width /= 2;
      if (px >= x + width) {
        node++;
        x += width;
      }
      if (py >= y + width) {
        node += 2;
        y += width;
      }
      node = this.quarters[node];
    }
    return node;
  }

  start(leaf: number): number {
    return this.starts[-2 - leaf];
  }

  end(leaf: number): number {
    return this.ends[-2 - leaf];
  }
}
