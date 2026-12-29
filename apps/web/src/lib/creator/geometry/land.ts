import type { Bounds, Position } from "@searchlight/shared";

import { positionIds } from "@/lib/positionIds";
import { signedArea } from "@/maps/geo-utils/polygonOps";

/** What a coastline divides a box into: rings of land, and rings of sea within them. */
export interface Land {
  land: Position[][];
  sea: Position[][];
}

/** Ends this close belong together, in degrees: rounding, or a small mistake on the map. */
const LARGEST_GAP = 5e-4;

/** The pieces with small gaps closed: a start nothing leads to moves to the end nearby that leads nowhere. */
function withoutGaps(pieces: readonly Position[][]): Position[][] {
  const idOf = positionIds();
  const starts = new Set(pieces.map((path) => idOf(path[0])));
  const ends = new Set(pieces.map((path) => idOf(path[path.length - 1])));
  const loose = pieces.map((path) => path[path.length - 1]).filter((end) => !starts.has(idOf(end)));
  return pieces.map((path) => {
    const [[x, y], ...rest] = path;
    if (ends.has(idOf([x, y]))) return path;
    const end = loose.find((at) => Math.hypot(at[0] - x, at[1] - y) < LARGEST_GAP);
    return end ? [end, ...rest] : path;
  });
}

/** Joins the pieces of a coastline end to start, as they all have the land on their left. */
function joinPieces(pieces: readonly Position[][]): Position[][] {
  const idOf = positionIds();
  const byStart = new Map<number, number[]>();
  pieces.forEach((path, i) => {
    const id = idOf(path[0]);
    byStart.set(id, [...(byStart.get(id) ?? []), i]);
  });
  const ends = new Set(pieces.map((path) => idOf(path[path.length - 1])));
  const used = new Set<number>();
  const chains: Position[][] = [];
  const follow = (first: number) => {
    if (used.has(first)) return;
    const chain: Position[] = [pieces[first][0]];
    for (let i: number | undefined = first; i !== undefined; ) {
      used.add(i);
      chain.push(...pieces[i].slice(1));
      i = byStart.get(idOf(chain[chain.length - 1]))?.find((next) => !used.has(next));
    }
    chains.push(chain);
  };
  // Those nothing leads to come first, so that only closed ones are entered halfway.
  pieces.forEach((path, i) => !ends.has(idOf(path[0])) && follow(i));
  pieces.forEach((_, i) => follow(i));
  return chains;
}

const isClosed = (path: Position[]) => {
  const last = path[path.length - 1];
  return path.length >= 4 && path[0][0] === last[0] && path[0][1] === last[1];
};

/** The part of a segment inside the box, as shares of its length. */
function insideShare(a: Position, b: Position, [w, s, e, n]: Bounds): [number, number] | null {
  let from = 0;
  let to = 1;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  for (const [step, room] of [
    [-dx, a[0] - w],
    [dx, e - a[0]],
    [-dy, a[1] - s],
    [dy, n - a[1]],
  ]) {
    if (step === 0) {
      if (room < 0) return null;
    } else if (step < 0) from = Math.max(from, room / step);
    else to = Math.min(to, room / step);
  }
  return from < to ? [from, to] : null;
}

/** The pieces of a path inside the box, each from border to border; null when one ends inside. */
function cutToBox(path: Position[], box: Bounds): Position[][] | null {
  const pieces: Position[][] = [];
  let piece: Position[] | null = null;
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1], path[i]];
    const share = insideShare(a, b, box);
    if (!share) continue;
    const at = (t: number): Position => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    if (share[0] > 0) piece = [at(share[0])];
    if (!piece) return null;
    piece.push(share[1] < 1 ? at(share[1]) : b);
    if (share[1] < 1) {
      pieces.push(piece);
      piece = null;
    }
  }
  return piece ? null : pieces;
}

/** How far along the border of the box a point on it is, from 0 to 4, counterclockwise. */
function alongBorder([x, y]: Position, [w, s, e, n]: Bounds): number {
  const right = (x - w) / (e - w);
  const up = (y - s) / (n - s);
  const sides = [up, 1 - right, 1 - up, right];
  switch (sides.indexOf(Math.min(...sides))) {
    case 0:
      return right;
    case 1:
      return 1 + up;
    case 2:
      return 3 - right;
    default:
      return 4 - up;
  }
}

const MOST_BROKEN = 0.02;

/**
 * Makes areas of a coastline: where it leaves the box, the land goes on along the
 * border, counterclockwise, to where the next piece comes in. Null when there is no
 * coast, or when too much of it has gaps.
 */
export function landInBox(coastline: readonly Position[][], box: Bounds): Land | null {
  const [w, s, e, n] = box;
  const rings: Position[][] = [];
  const pieces: Position[][] = [];
  let broken = 0;
  const isOutside = ([x, y]: Position) => x < w || x > e || y < s || y > n;
  for (const chain of joinPieces(withoutGaps(coastline.filter((path) => path.length > 1)))) {
    if (!isClosed(chain)) {
      const cut = cutToBox(chain, box);
      if (cut) pieces.push(...cut);
      else broken += chain.length;
      continue;
    }
    const out = chain.findIndex(isOutside);
    if (out < 0) rings.push(chain);
    else pieces.push(...(cutToBox([...chain.slice(out), ...chain.slice(1, out + 1)], box) ?? []));
  }

  const total = coastline.reduce((sum, path) => sum + path.length, 0);
  if (broken > total * MOST_BROKEN) return null;

  const open = pieces
    .map((path) => ({
      path,
      from: alongBorder(path[0], box),
      to: alongBorder(path[path.length - 1], box),
    }))
    .sort((a, b) => a.from - b.from);
  const corners: Position[] = [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
  ];
  const land: Position[][] = [];
  const used = new Set<(typeof open)[number]>();
  for (const first of open) {
    if (used.has(first)) continue;
    const ring: Position[] = [];
    for (let piece = first; !used.has(piece); ) {
      used.add(piece);
      ring.push(...piece.path);
      const next = open.find((other) => other.from >= piece.to) ?? open[0];
      const end = next.from >= piece.to ? next.from : next.from + 4;
      for (let c = Math.ceil(piece.to); c <= end; c++) ring.push(corners[c % 4]);
      piece = next;
    }
    land.push([...ring, ring[0]]);
  }
  const isLand = (ring: Position[]) => signedArea(ring.map(([x, y]) => ({ x, y }))) > 0;
  const sea = rings.filter((ring) => !isLand(ring));
  // Bays all around and no coast crossing the border: the rest is land.
  if (open.length === 0 && sea.length > 0) land.push([...corners, corners[0]]);
  land.push(...rings.filter(isLand));
  return land.length > 0 ? { land, sea } : null;
}
