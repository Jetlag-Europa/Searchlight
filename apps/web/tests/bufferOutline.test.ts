import {
  areaPaths,
  difference,
  EndType,
  FillRule,
  inflatePaths,
  JoinType,
  type Path64,
} from "clipper2-ts";
import { describe, expect, it } from "vitest";

import { traceBuffer } from "@/maps/geo-utils/bufferOutline";

const RADIUS = 10_000;
const DIP = 1.3;

function random(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

/** How far the traced outline is from Clipper's, on average along it, in centimetres. */
function strays(lines: Path64[], radius = RADIUS) {
  const traced = traceBuffer(lines, radius, DIP);
  expect(traced).toBeDefined();
  const rings = traced!.flat();
  // One line at a time: Clipper cancels overlapping lines offset together.
  const expected = lines.flatMap((line) =>
    inflatePaths([line], radius, JoinType.Round, EndType.Round, 2, DIP),
  );
  const apart =
    Math.abs(areaPaths(difference(rings, expected, FillRule.NonZero))) +
    Math.abs(areaPaths(difference(expected, rings, FillRule.NonZero)));
  let length = 0;
  for (const ring of rings) {
    ring.forEach(({ x, y }, i) => {
      const next = ring[(i + 1) % ring.length];
      length += Math.hypot(next.x - x, next.y - y);
    });
  }
  return apart / length;
}

const at = (x: number, y: number) => ({ x, y });

describe("traceBuffer", () => {
  it.each(Array.from({ length: 12 }, (_, seed) => seed))(
    "gives Clipper's outline for wandering lines and points (seed %i)",
    (seed) => {
      const next = random(seed);
      // From steps much shorter than the radius to much longer ones.
      const step = RADIUS * 10 ** (next() * 3 - 2);
      const lines = Array.from({ length: 12 }, () => {
        let x = Math.round(next() * 12 * RADIUS);
        let y = Math.round(next() * 12 * RADIUS);
        return Array.from({ length: next() < 0.3 ? 1 : 40 }, () =>
          at((x += Math.round((next() - 0.5) * step)), (y += Math.round((next() - 0.5) * step))),
        );
      });
      expect(strays(lines)).toBeLessThan(DIP);
    },
  );

  it("keeps the hole inside a loop, and an island's outline inside that", () => {
    const square = (size: number) => [
      at(-size, -size),
      at(size, -size),
      at(size, size),
      at(-size, size),
      at(-size, -size),
    ];
    const outline = traceBuffer([square(80_000), square(5_000)], RADIUS, DIP)!;
    expect(outline.map((rings) => rings.length).sort()).toEqual([1, 2]);
    expect(strays([square(80_000), square(5_000)])).toBeLessThan(DIP);
  });

  it("joins lines that share a stretch, with points in different places", () => {
    const lines = [
      [at(0, 0), at(90_000, 30_000)],
      [at(0, 0), at(30_000, 10_000), at(60_000, 20_000), at(60_000, 80_000)],
      [at(90_000, 30_000), at(60_000, 20_000)],
    ];
    expect(traceBuffer(lines, RADIUS, DIP)).toHaveLength(1);
    expect(strays(lines)).toBeLessThan(DIP);
  });

  it("draws whole circles round points, repeated ones once", () => {
    const outline = traceBuffer([[at(0, 0)], [at(0, 0)], [at(50_000, 0)]], RADIUS, DIP)!;
    expect(outline).toHaveLength(2);
    for (const [ring] of outline) {
      const area = Math.abs(areaPaths([ring]));
      expect(area / (Math.PI * RADIUS ** 2)).toBeCloseTo(1, 3);
    }
  });
});
