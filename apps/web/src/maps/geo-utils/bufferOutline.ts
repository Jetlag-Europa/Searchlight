import type { Path64 } from "clipper2-ts";

import { signedArea } from "./polygonOps";
import { Coverage, distance2, INSIDE, SEGMENT, type Segments } from "./segmentCoverage";

/**
 * The outline of everything within `radius` of the lines, traced directly: the
 * edges parallel to each segment and the arcs round each corner, minus what is
 * nearer than the radius to another segment, joined where they cross. Clipping
 * every segment's own buffer together gives the same outline (it rounds the
 * same corners at the same angles), but spends most of its time on edges that
 * end up inside. Coordinates are whole centimetres.
 */

/**
 * Edges of the outline before trimming, with everything inside on their left:
 * those between vertices `from` and `to` of `Edges`.
 */
interface Chain {
  from: number;
  to: number;
  closed: boolean;
  crossings: Crossing[];
}

interface Edges {
  xs: number[];
  ys: number[];
  /** What the edge from each vertex is part of: a segment, or ~ a point for the arc round it. */
  owners: number[];
  chains: Chain[];
}

/** One chain's side of a place where two chains cross. */
interface Crossing {
  chain: Chain;
  /** The vertex before it, plus how far along the edge from there. */
  at: number;
  /** Whether the chain goes inside the other's area here. */
  enters: boolean;
  x: number;
  y: number;
  other: Crossing;
  /** Set where a stretch of outline starts: where that stretch ends. */
  end?: Crossing;
}

/** How many steps of an arc to look at together. */
const SKIP = 8;

const round = (value: number) => (value < 0 ? -Math.round(-value) : Math.round(value));

/**
 * Neighbours' borders can follow the same straight line with points in
 * different places. Splits such a line where the shorter one ends, so that
 * they share the rest: edges on top of each other can't be told apart later.
 */
function splitOverlaps(
  neighbours: number[][],
  px: number[],
  py: number[],
  connect: (a: number, b: number) => void,
): void {
  const queue = neighbours.flatMap((others, p) => (others.length > 1 ? [p] : []));
  for (let p = queue.pop(); p !== undefined; p = queue.pop()) {
    for (const [near, far] of overlapsAt(neighbours[p], p, px, py)) {
      if (!neighbours[p].includes(near) || !neighbours[p].includes(far)) continue;
      neighbours[p] = neighbours[p].filter((other) => other !== far);
      neighbours[far] = neighbours[far].filter((other) => other !== p);
      connect(near, far);
      queue.push(p, near, far);
    }
  }
}

/** The pairs of a point's neighbours where the way to the second passes the first. */
function overlapsAt(others: number[], p: number, px: number[], py: number[]): [number, number][] {
  const found: [number, number][] = [];
  for (const near of others) {
    const x = px[near] - px[p];
    const y = py[near] - py[p];
    for (const far of others) {
      const fx = px[far] - px[p];
      const fy = py[far] - py[p];
      const length2 = fx * fx + fy * fy;
      if (near === far || x * x + y * y >= length2 || x * fx + y * fy <= 0) continue;
      // Within the rounding to whole centimetres.
      if ((x * fy - y * fx) ** 2 <= 2 * length2) found.push([near, far]);
    }
  }
  return found;
}

/**
 * Each outer ring with its holes. `dip` is how far the straight pieces an arc
 * is drawn with may run inside it. Undefined when the traced edges don't join
 * up, which rounding can cause; moving the points by more `jitter` helps.
 */
export function traceBuffer(
  lines: Path64[],
  radius: number,
  dip: number,
  jitter = 0.0002,
): Path64[][] | undefined {
  // Every distinct point and segment once: lines meet, and neighbours share borders.
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const { x, y } = line[i];
      if (x < west) west = x;
      if (x > east) east = x;
      if (y < south) south = y;
      if (y > north) north = y;
    }
  }
  const rows = north - south + 1;
  if (!((east - west + 1) * rows < Number.MAX_SAFE_INTEGER)) return undefined;
  const ids = new Map<number, number>();
  const px: number[] = [];
  const py: number[] = [];
  const pointId = ({ x, y }: { x: number; y: number }) => {
    const key = (x - west) * rows + (y - south);
    let id = ids.get(key);
    if (id === undefined) {
      id = px.length;
      ids.set(key, id);
      // A few micrometres at most, so that no two edges run exactly along each other.
      px.push(x + (((id + 1) * 0.6180339887498949) % 1) * jitter);
      py.push(y + (((id + 1) * 0.7548776662466927) % 1) * jitter);
    }
    return id;
  };
  const numbered = lines.map((line) => line.map(pointId));
  const points = px.length;
  const neighbours: number[][] = px.map(() => []);
  const connect = (a: number, b: number) => {
    if (a === b || neighbours[a].includes(b)) return;
    neighbours[a].push(b);
    neighbours[b].push(a);
  };
  for (const line of numbered) {
    for (let i = 1; i < line.length; i++) connect(line[i - 1], line[i]);
  }
  splitOverlaps(neighbours, px, py, connect);
  // Half edges 2s and 2s + 1 run along segment s and back.
  const to: number[] = [];
  neighbours.forEach((others, a) => {
    for (const b of others) if (a < b) to.push(b, a);
  });
  const halves = to.length;
  const drawn = halves / 2;
  const loners: number[] = [];
  for (let p = 0; p < points; p++) if (!neighbours[p].length) loners.push(p);
  const count = drawn + loners.length;
  const segments: Segments = new Float64Array(count * SEGMENT);
  const lengths = new Float64Array(drawn);
  // Unit normals to the right of each half edge.
  const nx = new Float64Array(halves);
  const ny = new Float64Array(halves);
  for (let s = 0; s < drawn; s++) {
    const a = to[2 * s + 1];
    const b = to[2 * s];
    const dx = px[b] - px[a];
    const dy = py[b] - py[a];
    const length2 = dx * dx + dy * dy;
    const o = s * SEGMENT;
    segments[o] = px[a];
    segments[o + 1] = py[a];
    segments[o + 2] = dx;
    segments[o + 3] = dy;
    segments[o + 4] = 1 / length2;
    lengths[s] = Math.sqrt(length2);
    const f = 1 / lengths[s];
    nx[2 * s] = dy * f;
    ny[2 * s] = -dx * f;
    nx[2 * s + 1] = -nx[2 * s];
    ny[2 * s + 1] = -ny[2 * s];
  }
  loners.forEach((p, i) => segments.set([px[p], py[p], 0, 0, 0], (drawn + i) * SEGMENT));

  // As Clipper divides its arcs.
  const steps = Math.min(Math.PI / Math.acos(1 - Math.min(radius, dip) / radius), radius * Math.PI);
  const sin = Math.sin((2 * Math.PI) / steps);
  const cos = Math.cos((2 * Math.PI) / steps);
  // An edge whose ends are nearer than this, by half its length more, can't come out in between.
  const sound = radius - dip - 2;
  const limit = sound - radius * Math.sin(Math.min(1.5, Math.PI / steps)) - 1;
  if (!(limit > 0)) return undefined;
  const skipCos = Math.cos((SKIP * Math.PI) / steps);
  const skipSin = Math.sin((SKIP * Math.PI) / steps);
  const skipped = 2 * radius * Math.sin((SKIP * Math.PI) / steps / 2);
  const coverage = new Coverage(
    segments,
    count,
    radius,
    limit,
    west,
    south,
    Math.max(east - west, north - south),
  );
  const { members } = coverage;
  const nearest = (x: number, y: number) => {
    const leaf = coverage.leafAt(x, y);
    if (leaf === INSIDE) return limit;
    let least = Infinity;
    for (let i = coverage.start(leaf), end = coverage.end(leaf); i < end; i++) {
      const d2 = distance2(segments, members[i], x, y);
      if (d2 < least) least = d2;
    }
    return Math.sqrt(least);
  };

  // The half edge the outline goes on along at the end of each: the next anticlockwise.
  const next = new Int32Array(halves);
  {
    // The half edges that leave each point, as a linked list.
    const leaving = new Int32Array(points).fill(-1);
    const more = new Int32Array(halves);
    for (let h = halves - 1; h >= 0; h--) {
      const p = to[h ^ 1];
      more[h] = leaving[p];
      leaving[p] = h;
    }
    for (let p = 0; p < points; p++) {
      const spokes: number[] = [];
      for (let h = leaving[p]; h >= 0; h = more[h]) spokes.push(h);
      if (spokes.length > 2) {
        const angle = new Map(spokes.map((h) => [h, Math.atan2(nx[h], -ny[h])]));
        spokes.sort((a, b) => angle.get(a)! - angle.get(b)!);
      }
      for (let i = 0; i < spokes.length; i++) next[spokes[i] ^ 1] = spokes[(i + 1) % spokes.length];
    }
  }
  const turn = (h: number) => {
    const n = next[h];
    if (n === (h ^ 1)) return Math.PI;
    return Math.atan2(nx[h] * ny[n] - ny[h] * nx[n], nx[h] * nx[n] + ny[h] * ny[n]);
  };
  const turns = new Float64Array(halves);
  /** How far past a gentle inward corner its two edges end, side by side with each other. */
  const past = new Float64Array(halves);
  for (let h = 0; h < halves; h++) {
    turns[h] = turn(h);
    past[h] = turns[h] < 0 ? 2 * radius * Math.tan(-turns[h] / 2) : 0;
  }
  const before = new Int32Array(halves);
  for (let h = 0; h < halves; h++) before[next[h]] = h;
  // Whether what is cut off at both ends of the next strips is within this one.
  const fits = (h: number) => past[before[h]] + past[h] <= lengths[h >> 1];

  /** A sharp inward corner: the edges end inside, and so do the ends of the strips along them. */
  const opens = (h: number) => turns[h] < 0 && !(fits(h) && fits(next[h]));
  // What is left of the ends of strips by an open corner: further in, others cover them.
  const deep = Math.max(0, radius - 3 * dip - 4);

  const edges: Edges = { xs: [], ys: [], owners: [], chains: [] };
  const { xs, ys, owners, chains } = edges;
  let from = 0;
  let lastX = 0;
  let lastY = 0;
  let lastNearest = 0;
  const finish = () => {
    if (xs.length > from) chains.push({ from, to: xs.length - 1, closed: false, crossings: [] });
    from = xs.length;
  };
  const start = (x: number, y: number) => {
    finish();
    lastX = x;
    lastY = y;
    lastNearest = nearest(x, y);
  };
  const add = (x: number, y: number, owner: number) => {
    if (x === lastX && y === lastY) return;
    const near = nearest(x, y);
    const half = Math.sqrt((x - lastX) ** 2 + (y - lastY) ** 2) / 2;
    if ((near > lastNearest ? near : lastNearest) + half < sound) finish();
    else {
      if (xs.length === from) {
        xs.push(lastX);
        ys.push(lastY);
        owners.push(owner);
      }
      owners[owners.length - 1] = owner;
      xs.push(x);
      ys.push(y);
      owners.push(owner);
    }
    lastX = x;
    lastY = y;
    lastNearest = near;
  };
  /** An arc in `pieces` steps round a point, from the offset (vx, vy) to (toX, toY). */
  const addArc = (p: number, vx: number, vy: number, pieces: number, toX: number, toY: number) => {
    for (let i = 1; i < pieces; ) {
      // Most of an arc is usually well inside: skip that several steps at a time.
      if (i + SKIP < pieces) {
        const near = nearest(
          px[p] + vx * skipCos - skipSin * vy,
          py[p] + vx * skipSin + vy * skipCos,
        );
        if (near + skipped < sound) {
          finish();
          for (let k = 0; k < SKIP; k++, i++) {
            const turned = vx * cos - sin * vy;
            vy = vx * sin + vy * cos;
            vx = turned;
          }
          lastX = px[p] + vx;
          lastY = py[p] + vy;
          lastNearest = near + skipped;
          continue;
        }
      }
      const turned = vx * cos - sin * vy;
      vy = vx * sin + vy * cos;
      vx = turned;
      add(px[p] + vx, py[p] + vy, ~p);
      i++;
    }
    add(px[p] + toX, py[p] + toY, ~p);
  };
  /** Joins the end of a loop, which began with the chain `first`, to its start. */
  const closeLoop = (first: number) => {
    finish();
    const head = chains[first];
    const tail = chains.at(-1);
    if (!head || !tail || xs[tail.to] !== xs[head.from] || ys[tail.to] !== ys[head.from]) return;
    if (tail.to !== xs.length - 1 || lastX !== xs[tail.to] || lastY !== ys[tail.to]) return;
    if (head === tail) {
      head.closed = true;
      return;
    }
    // The loop started part way along a chain.
    owners[tail.to] = owners[head.from];
    for (let v = head.from + 1; v <= head.to; v++) {
      xs.push(xs[v]);
      ys.push(ys[v]);
      owners.push(owners[v]);
    }
    from = xs.length;
    tail.to = from - 1;
    head.to = head.from;
  };
  /** Where an edge meets the next at a gentle inward corner. */
  const crossingAfter = (h: number): [number, number] => {
    const n = next[h];
    const q = radius / (1 + nx[h] * nx[n] + ny[h] * ny[n]);
    return [px[to[h]] + (nx[h] + nx[n]) * q, py[to[h]] + (ny[h] + ny[n]) * q];
  };
  /** Walks edges and corners from `first` until an inward corner, or all the way round. */
  const walk = (first: number, done: Uint8Array): void => {
    const firstChain = chains.length;
    let h = first;
    do {
      done[h] = 1;
      const tail = to[h ^ 1];
      const at = to[h];
      const x = nx[h] * radius;
      const y = ny[h] * radius;
      if (h === first) {
        if (opens(before[h])) {
          start(px[tail] + nx[h] * deep, py[tail] + ny[h] * deep);
          add(px[tail] + x, py[tail] + y, h >> 1);
        } else if (turns[before[h]] < 0) start(...crossingAfter(before[h]));
        else start(px[tail] + x, py[tail] + y);
      }
      const n = next[h];
      const angle = turns[h];
      if (angle < 0) {
        if (!opens(h)) {
          const [cx, cy] = crossingAfter(h);
          add(cx, cy, h >> 1);
        } else {
          add(px[at] + x, py[at] + y, h >> 1);
          add(px[at] + nx[h] * deep, py[at] + ny[h] * deep, h >> 1);
          finish();
          return;
        }
      } else {
        add(px[at] + x, py[at] + y, h >> 1);
        const pieces = Math.ceil((steps / (2 * Math.PI)) * angle);
        addArc(at, x, y, pieces, nx[n] * radius, ny[n] * radius);
      }
      h = n;
    } while (h !== first);
    closeLoop(firstChain);
  };
  const done = new Uint8Array(halves);
  // From the edges after inward corners first; then the loops without any.
  for (const loops of [false, true]) {
    for (let h = 0; h < halves; h++) {
      if (done[h]) continue;
      if (loops || opens(before[h])) walk(h, done);
    }
  }
  const around = Math.max(8, Math.ceil(Math.PI / Math.acos(1 - dip / radius)));
  for (const p of loners) {
    const firstChain = chains.length;
    start(px[p] + radius, py[p]);
    for (let i = 1; i <= around; i++) {
      const angle = ((i % around) * 2 * Math.PI) / around;
      add(px[p] + radius * Math.cos(angle), py[p] + radius * Math.sin(angle), ~p);
    }
    closeLoop(firstChain);
  }

  /** The half edge that ends at each point with an arc round it. */
  const arcFrom = new Int32Array(points).fill(-1);
  for (let h = 0; h < halves; h++) if (turns[h] > 0) arcFrom[to[h]] = h;
  /** Whether a place is in the area round a point, up to the straight pieces its arc is drawn with. */
  const inArc = (p: number, x: number, y: number) => {
    const h = arcFrom[p];
    if (h < 0 && neighbours[p].length) return false;
    const ex = x - px[p];
    const ey = y - py[p];
    const d2 = ex * ex + ey * ey;
    if (d2 >= radius * radius) return false;
    // A point on its own has a whole circle, from due east.
    const sx = h < 0 ? 1 : nx[h];
    const sy = h < 0 ? 0 : ny[h];
    const full = h < 0 ? 2 * Math.PI : turns[h];
    const step = (2 * Math.PI) / (h < 0 ? around : steps);
    let angle = Math.atan2(sx * ey - sy * ex, sx * ex + sy * ey);
    if (angle < 0) angle += 2 * Math.PI;
    if (angle > full) return false;
    const piece = Math.floor(angle / step) * step;
    const half = Math.min(step, full - piece) / 2;
    return Math.sqrt(d2) * Math.cos(angle - piece - half) < radius * Math.cos(half);
  };
  /** Whether a place on the edge of `owner`'s area is inside another's. */
  const isCovered = (x: number, y: number, owner: number) => {
    const leaf = coverage.leafAt(x, y);
    if (leaf === INSIDE) return true;
    for (let i = coverage.start(leaf), end = coverage.end(leaf); i < end; i++) {
      const s = members[i];
      if (s >= drawn) {
        const p = loners[s - drawn];
        if (owner !== ~p && inArc(p, x, y)) return true;
        continue;
      }
      if (owner !== s) {
        const o = s * SEGMENT;
        const ex = x - segments[o];
        const ey = y - segments[o + 1];
        const along = (ex * segments[o + 2] + ey * segments[o + 3]) * segments[o + 4];
        const across = Math.abs(ex * nx[2 * s] + ey * ny[2 * s]);
        if (along > 0 && along < 1 && across < radius) return true;
      }
      const a = to[2 * s + 1];
      const b = to[2 * s];
      if ((owner !== ~a && inArc(a, x, y)) || (owner !== ~b && inArc(b, x, y))) return true;
    }
    return false;
  };
  return joinChains(edges, isCovered);
}

function joinChains(
  { xs, ys, owners, chains }: Edges,
  isCovered: (x: number, y: number, owner: number) => boolean,
): Path64[][] | undefined {
  findCrossings(xs, ys, chains);
  const starts: Crossing[] = [];
  const rings: Path64[] = [];
  const copy = (ring: Path64, from: number, to: number) => {
    for (let v = from; v <= to; v++) ring.push({ x: round(xs[v]), y: round(ys[v]) });
  };
  for (const { from: head, to: tail, closed, crossings } of chains) {
    if (!crossings.length) {
      if (!closed) continue;
      if (isCovered((xs[head] + xs[head + 1]) / 2, (ys[head] + ys[head + 1]) / 2, owners[head]))
        continue;
      const ring: Path64 = [];
      copy(ring, head + 1, tail);
      rings.push(ring);
      continue;
    }
    crossings.sort((a, b) => a.at - b.at);
    // The outline runs from where a chain comes out of another to where it goes into one.
    for (let i = closed ? 0 : 1; i < crossings.length; i++) {
      const start = crossings[i === 0 ? crossings.length - 1 : i - 1];
      const end = crossings[i];
      if (start.enters || !end.enters) continue;
      // The middle of the stretch's middle edge, or of what the stretch has of it.
      const count = tail - head;
      const first = Math.floor(start.at);
      const last = Math.floor(end.at) + (i === 0 ? count : 0);
      const middle = (first + last + 1) >> 1;
      const v = middle >= tail ? middle - count : middle;
      const x1 = middle === first ? start.x : xs[v];
      const y1 = middle === first ? start.y : ys[v];
      const x2 = middle === last ? end.x : xs[v + 1];
      const y2 = middle === last ? end.y : ys[v + 1];
      if (isCovered((x1 + x2) / 2, (y1 + y2) / 2, owners[v])) continue;
      start.end = end;
      starts.push(start);
    }
  }
  const used = new Set<Crossing>();
  for (const first of starts) {
    if (used.has(first)) continue;
    const ring: Path64 = [];
    let start = first;
    do {
      const { end, chain } = start;
      if (!end || used.has(start)) return undefined;
      used.add(start);
      ring.push({ x: round(start.x), y: round(start.y) });
      if (end.at < start.at) {
        copy(ring, Math.floor(start.at) + 1, chain.to);
        copy(ring, chain.from + 1, Math.floor(end.at));
      } else copy(ring, Math.floor(start.at) + 1, Math.floor(end.at));
      start = end.other;
    } while (start !== first);
    rings.push(ring);
  }
  return nest(rings);
}

/** How many edges share a box when looking for crossings. */
const RUN = 8;

function findCrossings(xs: number[], ys: number[], chains: Chain[]): void {
  // Runs of edges with their boxes, looked up by the squares of a grid they are in.
  const owner: Chain[] = [];
  const first: number[] = [];
  const boxes: number[] = [];
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  let sizes = 0;
  for (const chain of chains) {
    for (let from = chain.from; from < chain.to; from += RUN) {
      let w = xs[from];
      let e = w;
      let s = ys[from];
      let n = s;
      for (let v = from + 1; v <= Math.min(from + RUN, chain.to); v++) {
        const x = xs[v];
        const y = ys[v];
        if (x < w) w = x;
        else if (x > e) e = x;
        if (y < s) s = y;
        else if (y > n) n = y;
      }
      owner.push(chain);
      first.push(from);
      boxes.push(w, s, e, n);
      sizes += e - w + n - s;
      if (w < west) west = w;
      if (s < south) south = s;
      if (e > east) east = e;
      if (n > north) north = n;
    }
  }
  const runs = owner.length;
  if (!runs) return;
  const size = Math.max(sizes / runs, Math.sqrt(((east - west) * (north - south)) / runs / 4), 1);
  const columns = Math.floor((east - west) / size) + 1;
  const squares = new Map<number, number[]>();
  for (let b = 0; b < runs; b++) {
    const w = boxes[4 * b];
    const s = boxes[4 * b + 1];
    const e = boxes[4 * b + 2];
    const n = boxes[4 * b + 3];
    const left = Math.floor((w - west) / size);
    const bottom = Math.floor((s - south) / size);
    const right = Math.floor((e - west) / size);
    const top = Math.floor((n - south) / size);
    for (let row = bottom; row <= top; row++) {
      for (let column = left; column <= right; column++) {
        const key = row * columns + column;
        const square = squares.get(key);
        if (!square) {
          squares.set(key, [b]);
          continue;
        }
        for (const a of square) {
          const aw = boxes[4 * a];
          const as = boxes[4 * a + 1];
          if (aw > e || boxes[4 * a + 2] < w || as > n || boxes[4 * a + 3] < s) continue;
          // Runs that share several squares: only in the first one.
          if (Math.max(left, Math.floor((aw - west) / size)) !== column) continue;
          if (Math.max(bottom, Math.floor((as - south) / size)) !== row) continue;
          crossRuns(xs, ys, owner[a], first[a], owner[b], first[b]);
        }
        square.push(b);
      }
    }
    crossRuns(xs, ys, owner[b], first[b], owner[b], first[b]);
  }
}

function crossRuns(
  xs: number[],
  ys: number[],
  a: Chain,
  fromA: number,
  b: Chain,
  fromB: number,
): void {
  const endA = Math.min(fromA + RUN, a.to);
  const endB = Math.min(fromB + RUN, b.to);
  for (let i = fromA; i < endA; i++) {
    const ax = xs[i];
    const ay = ys[i];
    const adx = xs[i + 1] - ax;
    const ady = ys[i + 1] - ay;
    const minX = adx < 0 ? ax + adx : ax;
    const maxX = adx < 0 ? ax : ax + adx;
    const minY = ady < 0 ? ay + ady : ay;
    const maxY = ady < 0 ? ay : ay + ady;
    // Edges that follow each other only meet.
    const after = a.closed && i === a.to - 1 ? a.from : i + 1;
    for (let j = fromA === fromB ? i + 2 : fromB; j < endB; j++) {
      if (j === after || i === j + 1 || (i === a.from && a.closed && j === a.to - 1)) continue;
      const bx = xs[j];
      const by = ys[j];
      const bx2 = xs[j + 1];
      const by2 = ys[j + 1];
      if (bx < minX && bx2 < minX) continue;
      if (bx > maxX && bx2 > maxX) continue;
      if (by < minY && by2 < minY) continue;
      if (by > maxY && by2 > maxY) continue;
      // A point on a line counts as left of it, for both edges that meet there.
      const b1 = adx * (by - ay) - ady * (bx - ax);
      const b2 = adx * (by2 - ay) - ady * (bx2 - ax);
      if (b1 >= 0 === b2 >= 0) continue;
      const bdx = bx2 - bx;
      const bdy = by2 - by;
      const a1 = bdx * (ay - by) - bdy * (ax - bx);
      const a2 = bdx * (ay + ady - by) - bdy * (ax + adx - bx);
      if (a1 >= 0 === a2 >= 0) continue;
      const t = Math.min(a1 / (a1 - a2), ALMOST);
      const u = Math.min(b1 / (b1 - b2), ALMOST);
      const x = ax + t * adx;
      const y = ay + t * ady;
      const one = { chain: a, at: i + t, enters: a2 >= 0, x, y } as Crossing;
      const two: Crossing = { chain: b, at: j + u, enters: b2 >= 0, x, y, other: one };
      one.other = two;
      a.crossings.push(one);
      b.crossings.push(two);
    }
  }
}

/** Keeps a crossing at an edge's end from counting as on the next edge. */
const ALMOST = 1 - 1e-9;

/** Each outer ring with the holes in it, or undefined if a hole is in none. */
function nest(rings: Path64[]): Path64[][] | undefined {
  const polygons: { rings: Path64[]; area: number }[] = [];
  const holes: Path64[] = [];
  for (const ring of rings) {
    const area = signedArea(ring);
    if (area > 0) polygons.push({ rings: [ring], area });
    else if (area < 0) holes.push(ring);
  }
  polygons.sort((a, b) => a.area - b.area);
  for (const hole of holes) {
    const around = polygons.find(({ rings }) => surrounds(rings[0], hole[0]));
    if (!around) return undefined;
    around.rings.push(hole);
  }
  return polygons.map(({ rings }) => rings);
}

function surrounds(ring: Path64, { x, y }: { x: number; y: number }): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
