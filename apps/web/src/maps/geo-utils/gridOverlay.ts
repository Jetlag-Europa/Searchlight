import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon, Position } from "geojson";

type Area = Polygon | MultiPolygon;
type Operation = "union" | "intersection";

/**
 * `turf.union` and `turf.intersect` for areas whose coordinates have at most 6
 * decimals, as the Creator's have: the same polygons, starting at the same
 * corners, many times faster. Turf's arithmetic is in arbitrary precision; on
 * a grid of millionths of a degree plain numbers are just as exact. Whatever
 * the grid can't settle for certain is left to Turf.
 */
export function unionAreas(areas: readonly Area[]): Area | null {
  return overlay("union", areas);
}

export function intersectAreas(a: Area, b: Area): Area | null {
  return overlay("intersection", [a, b]);
}

/** As `intersectAreas`, but undefined where that would leave it to Turf. */
export function intersectOnGrid(a: Area, b: Area): Area | null | undefined {
  const polygons = gridOverlay("intersection", [a, b]);
  return polygons && toArea(polygons);
}

function overlay(operation: Operation, areas: readonly Area[]): Area | null {
  const polygons = gridOverlay(operation, areas);
  if (!polygons) {
    const features = turf.featureCollection(areas.map((area) => turf.feature(area)));
    return (
      (operation === "union" ? turf.union(features) : turf.intersect(features))?.geometry ?? null
    );
  }
  return toArea(polygons);
}

function toArea(polygons: Position[][][]): Area | null {
  if (!polygons.length) return null;
  return polygons.length === 1
    ? { type: "Polygon", coordinates: polygons[0] }
    : { type: "MultiPolygon", coordinates: polygons };
}

const GRID = 1e6;
// Cross products of differences up to this many grid steps are exact.
const MAX_EXTENT = 6e7;
// Vertices fit in one number: x * 2^26 + y.
const KEY = 2 ** 26;
// Grid steps two points on an edge must be apart for their order to be certain.
const CERTAIN = 1e-7;

const polygonsOf = (area: Area): Position[][][] =>
  area.type === "Polygon" ? [area.coordinates] : area.coordinates;

/** `dividend / divisor` grid steps in degrees, as exact as a number gets. */
function quotient(dividend: bigint, divisor: bigint): number {
  if (divisor < 0n) return quotient(-dividend, -divisor);
  const half = dividend < 0n ? -divisor : divisor;
  return Number(`${(dividend * 200_000_000_000_000n + half) / (divisor * 2n)}e-20`);
}

/** Calls `meet` for at least every two edges that may touch. */
function forEachNearbyPair(
  from: number[],
  to: number[],
  xs: number[],
  ys: number[],
  meet: (e: number, f: number) => void,
): void {
  let width = 0;
  let height = 0;
  let extent = 0;
  for (let e = 0; e < from.length; e++) {
    width = Math.max(width, xs[to[e]]);
    height = Math.max(height, ys[from[e]], ys[to[e]]);
    extent += Math.max(xs[to[e]] - xs[from[e]], Math.abs(ys[to[e]] - ys[from[e]]));
  }
  // Cells about as wide as an edge is long, but no more than a few per edge.
  const cell = Math.max(
    extent / from.length,
    Math.sqrt((width * height) / (4 * from.length)),
    Math.max(width, height) / (4 * from.length),
    1,
  );
  const columns = Math.floor(width / cell) + 1;
  const cells: number[][] = [];
  for (let e = 0; e < from.length; e++) {
    const x1 = xs[from[e]];
    const y1 = ys[from[e]];
    const x2 = xs[to[e]];
    const y2 = ys[to[e]];
    const lastRow = Math.floor(Math.max(y1, y2) / cell);
    for (let row = Math.floor(Math.min(y1, y2) / cell); row <= lastRow; row++) {
      let left = x1;
      let right = x2;
      if (y1 !== y2) {
        // The part of the edge in this row, a little widened against rounding.
        const a = x1 + ((row * cell - y1) / (y2 - y1)) * (x2 - x1);
        const b = x1 + (((row + 1) * cell - y1) / (y2 - y1)) * (x2 - x1);
        left = Math.max(left, Math.min(a, b) - 1);
        right = Math.min(right, Math.max(a, b) + 1);
      }
      for (let x = Math.floor(left / cell); x <= Math.floor(right / cell); x++) {
        const edges = (cells[row * columns + x] ??= []);
        for (const f of edges) meet(f, e);
        edges.push(e);
      }
    }
  }
}

/** What lies on one side of an edge: how often each ring winds around it. */
interface Side {
  rings: number[];
  windings: number[];
  inside: boolean;
}

/** Undefined when the grid can't settle it. */
function gridOverlay(operation: Operation, areas: readonly Area[]): Position[][][] | undefined {
  // ── Vertices, on the grid ────────────────────────────────────────────────
  const xs: number[] = [];
  const ys: number[] = [];
  // Of a point where two edges cross: those edges. Its x and y are rounded.
  const crossings = new Map<number, [number, number]>();
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  const boxes = areas.map((area) => {
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const rings of polygonsOf(area)) {
      for (const [x, y] of rings.flat()) {
        if (x < box[0]) box[0] = x;
        if (y < box[1]) box[1] = y;
        if (x > box[2]) box[2] = x;
        if (y > box[3]) box[3] = y;
      }
    }
    west = Math.min(west, box[0]);
    south = Math.min(south, box[1]);
    east = Math.max(east, box[2]);
    north = Math.max(north, box[3]);
    return box;
  });
  const originX = Math.round(west * GRID);
  const originY = Math.round(south * GRID);
  if (!((east - west) * GRID < MAX_EXTENT && (north - south) * GRID < MAX_EXTENT)) return undefined;
  // An intersection lies where the areas' boxes overlap.
  let [left, bottom, right, top] = [-Infinity, -Infinity, Infinity, Infinity];
  if (operation === "intersection") {
    left = Math.max(...boxes.map((box) => box[0]));
    bottom = Math.max(...boxes.map((box) => box[1]));
    right = Math.min(...boxes.map((box) => box[2]));
    top = Math.min(...boxes.map((box) => box[3]));
    if (left > right || bottom > top) return [];
  }
  /** The sides of that box a position is beyond, as bits. */
  const beyond = ([x, y]: Position) =>
    (x < left ? 1 : 0) | (x > right ? 2 : 0) | (y < bottom ? 4 : 0) | (y > top ? 8 : 0);

  const vertexIds = new Map<number, number>();
  const vertexAt = (lng: number, lat: number): number => {
    const x = Math.round(lng * GRID);
    const y = Math.round(lat * GRID);
    if (x / GRID !== lng || y / GRID !== lat) return -1;
    const key = (x - originX) * KEY + (y - originY);
    let id = vertexIds.get(key);
    if (id === undefined) {
      id = xs.length;
      vertexIds.set(key, id);
      xs.push(x - originX);
      ys.push(y - originY);
    }
    return id;
  };
  const before = (a: number, b: number) => xs[a] - xs[b] || ys[a] - ys[b];

  // ── Edges, from their left end (or lower, if vertical), each once ─────────
  const from: number[] = [];
  const to: number[] = [];
  // The rings an edge is part of, as neighbours share theirs, and which way.
  const edgeRings: number[][] = [];
  const edgeWindings: number[][] = [];
  const edgeIds = new Map<number, number>();
  const ringPolygon: number[] = [];
  const ringIsHole: boolean[] = [];
  const polygonArea: number[] = [];
  for (let area = 0; area < areas.length; area++) {
    for (const rings of polygonsOf(areas[area])) {
      const polygon = polygonArea.push(area) - 1;
      for (let r = 0; r < rings.length; r++) {
        const ring = rings[r];
        const id = ringPolygon.push(polygon) - 1;
        ringIsHole.push(r > 0);
        if (ring.length < 4) return undefined;
        const last = ring.length - 1;
        if (ring[0][0] !== ring[last][0] || ring[0][1] !== ring[last][1]) return undefined;
        for (let i = 0; i < last; ) {
          // Edges beyond one side of the box in a row can be a single one: a
          // ring winds around a point in the box as often either way.
          let next = i + 1;
          let side = beyond(ring[i]) & beyond(ring[next]);
          while (side && next < last && (side &= beyond(ring[next + 1]))) next++;
          const a = vertexAt(ring[i][0], ring[i][1]);
          const b = vertexAt(ring[next][0], ring[next][1]);
          i = next;
          if (a < 0 || b < 0) return undefined;
          if (a === b) continue;
          const forward = before(a, b) < 0;
          const key = forward ? a * KEY + b : b * KEY + a;
          const known = edgeIds.get(key);
          if (known !== undefined) {
            edgeRings[known].push(id);
            edgeWindings[known].push(forward ? 1 : -1);
            continue;
          }
          edgeIds.set(key, from.length);
          from.push(forward ? a : b);
          to.push(forward ? b : a);
          edgeRings.push([id]);
          edgeWindings.push([forward ? 1 : -1]);
        }
      }
    }
  }
  // Twice the area of the triangle; positive when `p` lies above edge `e`.
  const above = (e: number, p: number) =>
    (xs[to[e]] - xs[from[e]]) * (ys[p] - ys[from[e]]) -
    (ys[to[e]] - ys[from[e]]) * (xs[p] - xs[from[e]]);
  /** Positive when edge `f` points further up than `e`. */
  const turn = (e: number, f: number) =>
    (xs[to[e]] - xs[from[e]]) * (ys[to[f]] - ys[from[f]]) -
    (ys[to[e]] - ys[from[e]]) * (xs[to[f]] - xs[from[f]]);

  const isUpright = (e: number) => xs[from[e]] === xs[to[e]];

  // ── Where edges meet other than at shared ends ───────────────────────────
  const splits = new Map<number, number[]>();
  const split = (e: number, vertex: number) => {
    const known = splits.get(e);
    if (!known) splits.set(e, [vertex]);
    else if (!known.includes(vertex)) known.push(vertex);
  };
  const crossed = new Set<number>();
  const meet = (e: number, f: number) => {
    const e1 = from[e];
    const e2 = to[e];
    const f1 = from[f];
    const f2 = to[f];
    if (xs[e2] < xs[f1] || xs[f2] < xs[e1]) return;
    if (Math.max(ys[e1], ys[e2]) < Math.min(ys[f1], ys[f2])) return;
    if (Math.max(ys[f1], ys[f2]) < Math.min(ys[e1], ys[e2])) return;
    const a = above(e, f1);
    const b = above(e, f2);
    const c = above(f, e1);
    const d = above(f, e2);
    if (((a > 0 && b < 0) || (a < 0 && b > 0)) && ((c > 0 && d < 0) || (c < 0 && d > 0))) {
      const pair = e * from.length + f;
      if (crossed.has(pair)) return;
      crossed.add(pair);
      const t = c / (c - d);
      const vertex = xs.length;
      // Exact on an edge straight up or across.
      xs.push(isUpright(f) ? xs[f1] : xs[e1] + t * (xs[e2] - xs[e1]));
      ys.push(ys[f1] === ys[f2] ? ys[f1] : ys[e1] + t * (ys[e2] - ys[e1]));
      crossings.set(vertex, [e, f]);
      split(e, vertex);
      split(f, vertex);
      return;
    }
    if (a === 0 && before(e1, f1) < 0 && before(f1, e2) < 0) split(e, f1);
    if (b === 0 && before(e1, f2) < 0 && before(f2, e2) < 0) split(e, f2);
    if (c === 0 && before(f1, e1) < 0 && before(e1, f2) < 0) split(f, e1);
    if (d === 0 && before(f1, e2) < 0 && before(e2, f2) < 0) split(f, e2);
  };
  forEachNearbyPair(from, to, xs, ys, meet);

  // ── Pieces of edges between those points, each drawn once ────────────────
  const start: number[] = [];
  const end: number[] = [];
  // The edges a piece is part of: one, or several along the same line.
  const drawn: number[][] = [];
  const pieceIds = new Map<number, number>();
  for (let e = 0; e < from.length; e++) {
    const a = from[e];
    const along = (v: number) =>
      (xs[v] - xs[a]) * (xs[to[e]] - xs[a]) + (ys[v] - ys[a]) * (ys[to[e]] - ys[a]);
    const between = splits.get(e)?.sort((v, w) => along(v) - along(w)) ?? [];
    const stops = [a, ...between, to[e]];
    for (let i = 1; i < stops.length; i++) {
      const left = stops[i - 1];
      const right = stops[i];
      if (Math.abs(xs[left] - xs[right]) < CERTAIN && Math.abs(ys[left] - ys[right]) < CERTAIN) {
        return undefined;
      }
      if (before(left, right) >= 0) return undefined;
      const key = left * xs.length + right;
      const known = pieceIds.get(key);
      if (known === undefined) {
        pieceIds.set(key, start.length);
        start.push(left);
        end.push(right);
        drawn.push([e]);
      } else {
        drawn[known].push(e);
      }
    }
  }

  // ── Left to right, what lies below and above every piece ─────────────────
  const starting: number[][] = Array.from(xs, () => []);
  const ending: number[] = Array.from(xs, () => 0);
  for (let p = 0; p < start.length; p++) {
    starting[start[p]].push(p);
    ending[end[p]]++;
  }
  const order = Array.from(xs, (_, v) => v).sort(before);
  const hasExactX = (v: number) => crossings.get(v)?.some(isUpright) ?? true;
  const sides: Side[] = [];
  const nothing: Side = { rings: [], windings: [], inside: false };
  // The pieces at the current x, bottom to top.
  const active: number[] = [];
  // The boundary of the result, in the order it is met, and per vertex.
  const result: number[] = [];
  const inResult: boolean[] = [];
  // Per piece, the nearest one below it that is in the result.
  const resultBelow: (number | undefined)[] = [];
  const atVertex = new Map<number, number[]>();
  for (let i = 0; i < order.length; i++) {
    const v = order[i];
    if (i > 0) {
      const last = order[i - 1];
      if (
        (crossings.has(v) || crossings.has(last)) &&
        xs[v] - xs[last] < CERTAIN &&
        (xs[v] !== xs[last] ||
          !hasExactX(v) ||
          !hasExactX(last) ||
          Math.abs(ys[v] - ys[last]) < CERTAIN)
      ) {
        return undefined;
      }
    }
    let at: number;
    if (ending[v]) {
      at = active.findIndex((p) => end[p] === v);
      const ended = active.splice(at, ending[v]);
      if (ended.length !== ending[v] || ended.some((p) => end[p] !== v)) return undefined;
    } else {
      let high = active.length;
      at = 0;
      while (at < high) {
        const middle = (at + high) >> 1;
        const side = above(drawn[active[middle]][0], v);
        if (side === 0) return undefined;
        if (side > 0) at = middle + 1;
        else high = middle;
      }
    }
    const pieces = starting[v];
    if (!pieces.length) continue;
    if (pieces.length > 1) pieces.sort((p, q) => -turn(drawn[p][0], drawn[q][0]));
    let below = at > 0 ? sides[active[at - 1]] : nothing;
    for (let k = 0; k < pieces.length; k++) {
      const p = pieces[k];
      if (k > 0 && turn(drawn[pieces[k - 1]][0], drawn[p][0]) === 0) return undefined;
      const rings = below.rings.slice();
      const windings = below.windings.slice();
      for (const e of drawn[p]) {
        for (let r = 0; r < edgeRings[e].length; r++) {
          const known = rings.indexOf(edgeRings[e][r]);
          if (known < 0) {
            rings.push(edgeRings[e][r]);
            windings.push(edgeWindings[e][r]);
          } else if ((windings[known] += edgeWindings[e][r]) === 0) {
            rings.splice(known, 1);
            windings.splice(known, 1);
          }
        }
      }
      // A polygon covers what its outline winds around and none of its holes do.
      const holed = rings.filter((ring) => ringIsHole[ring]).map((ring) => ringPolygon[ring]);
      const covering = new Set<number>();
      for (const ring of rings) {
        if (!ringIsHole[ring] && !holed.includes(ringPolygon[ring])) {
          covering.add(polygonArea[ringPolygon[ring]]);
        }
      }
      const inside = operation === "union" ? covering.size > 0 : covering.size === areas.length;
      sides[p] = { rings, windings, inside };
      const beneath = k > 0 ? pieces[k - 1] : active[at - 1];
      if (beneath !== undefined) {
        resultBelow[p] = inResult[beneath] ? beneath : resultBelow[beneath];
      }
      if (inside !== below.inside) {
        inResult[p] = true;
        result.push(p);
        for (const vertex of [start[p], end[p]]) {
          const met = atVertex.get(vertex);
          if (met) met.push(p);
          else atVertex.set(vertex, [p]);
        }
      }
      below = sides[p];
    }
    active.splice(at, 0, ...pieces);
  }
  // ── Outlines ─────────────────────────────────────────────────────────────
  const positionOf = (v: number): Position => {
    const crossing = crossings.get(v);
    if (!crossing) return [(xs[v] + originX) / GRID, (ys[v] + originY) / GRID];
    const [e, f] = crossing;
    const c = BigInt(above(f, from[e]));
    const span = c - BigInt(above(f, to[e]));
    const along = (values: number[], origin: number) =>
      quotient(
        BigInt(values[from[e]] + origin) * span + c * BigInt(values[to[e]] - values[from[e]]),
        span,
      );
    return [along(xs, originX), along(ys, originY)];
  };
  /** Of `onward`, the piece turning left most sharply when coming along `last` to `v`. */
  const sharpestLeft = (v: number, last: number, onward: number[]): number | undefined => {
    const direction = (p: number) => {
      const e = drawn[p][0];
      const sign = start[p] === v ? 1 : -1;
      const x = sign * (xs[to[e]] - xs[from[e]]);
      const y = sign * (ys[to[e]] - ys[from[e]]);
      return [x / Math.hypot(x, y), y / Math.hypot(x, y)];
    };
    const [baseX, baseY] = direction(last);
    // Falls from 2 to -2 as the angle to the left opens.
    const ranked = onward
      .map((p) => {
        const [x, y] = direction(p);
        const cosine = x * baseX + y * baseY;
        const onLeft = turn(drawn[last][0], drawn[p][0]) === 0 || x * baseY - y * baseX > 0;
        return { p, rank: onLeft ? 1 + cosine : -1 - cosine };
      })
      .sort((p, q) => q.rank - p.rank);
    return ranked[0].rank - ranked[1].rank > 1e-9 ? ranked[0].p : undefined;
  };
  // Each piece's outline. An outline's piece i leads from its vertex i to the next.
  const outlineOf = new Map<number, number>();
  const outlines: { vertices: number[]; pieces: number[] }[] = [];
  const addOutline = (vertices: number[], pieces: number[]) => {
    for (const p of pieces) outlineOf.set(p, outlines.length);
    outlines.push({ vertices, pieces });
  };
  for (const first of result) {
    if (outlineOf.has(first)) continue;
    const vertices = [start[first]];
    const pieces = [first];
    // Where the way on was a choice, as the result touches itself there.
    const choices: number[] = [];
    for (let v = end[first]; v !== vertices[0]; ) {
      const last = pieces[pieces.length - 1];
      const visited = choices.findIndex((at) => vertices[at] === v);
      if (visited >= 0) {
        // Back at one: what lies between is an outline of its own.
        const at = choices[visited];
        choices.length = visited;
        addOutline([v, ...vertices.splice(at + 1).reverse()], pieces.splice(at).reverse());
        vertices.length = at;
      }
      const onward = atVertex.get(v)!.filter((p) => p !== last && !outlineOf.has(p));
      let next = onward[0];
      if (onward.length !== 1) {
        if (!onward.length || crossings.has(v)) return undefined;
        choices.push(vertices.length);
        const chosen = sharpestLeft(v, last, onward);
        if (chosen === undefined || pieces.includes(chosen)) return undefined;
        next = chosen;
      }
      vertices.push(v);
      pieces.push(next);
      v = start[next] === v ? end[next] : start[next];
    }
    addOutline(vertices, pieces);
  }

  const polygons: Position[][][] = [];
  const polygonOf: number[] = [];
  /** The polygon an outline bounds, added when it is first needed. */
  const shell = (outline: number, ring: Position[]) => {
    polygonOf[outline] ??= polygons.push([ring]) - 1;
  };
  const lowest = outlines.map(({ vertices, pieces }) => {
    // Of the pieces at its leftmost vertex, the lower one.
    let v = vertices[0];
    for (const w of vertices) if (before(w, v) < 0) v = w;
    return pieces
      .filter((p) => start[p] === v)
      .reduce((p, q) => (turn(drawn[p][0], drawn[q][0]) < 0 ? q : p));
  });
  const rings: Position[][] = [];
  for (const { vertices, pieces } of outlines) {
    // Corners only: drop vertices on a straight line.
    const kept: number[] = [];
    let previous = vertices[0];
    for (let i = 1; i <= vertices.length; i++) {
      const v = vertices[i % vertices.length];
      const next = vertices[(i + 1) % vertices.length];
      if (turn(drawn[pieces[i - 1]][0], drawn[pieces[i % pieces.length]][0]) === 0) {
        // Rounding decides whether Turf keeps one beside a crossing.
        if (crossings.has(previous) || crossings.has(v) || crossings.has(next)) return undefined;
        continue;
      }
      kept.push(v);
      previous = v;
    }
    if (kept.length < 3) return undefined;
    // From the first corner met: the last one here is the vertex it began at.
    if (kept[kept.length - 1] === vertices[0]) kept.unshift(kept.pop()!);
    kept.push(kept[0]);
    if (!sides[lowest[rings.length]].inside) kept.reverse();
    rings.push(kept.map(positionOf));
  }
  for (let outline = 0; outline < outlines.length; outline++) {
    if (sides[lowest[outline]].inside) {
      shell(outline, rings[outline]);
      continue;
    }
    // A hole, in the polygon whose border comes next below it.
    let around = outline;
    do {
      const beneath = resultBelow[lowest[around]];
      if (beneath === undefined) return undefined;
      around = outlineOf.get(beneath)!;
    } while (!sides[lowest[around]].inside);
    shell(around, rings[around]);
    polygons[polygonOf[around]].push(rings[outline]);
  }
  return polygons;
}
