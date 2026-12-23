import { areaPaths } from "clipper2-ts";
import { expect, it } from "vitest";

import { withoutSharedEdges } from "@/maps/geo-utils/sharedEdges";

const square = (x: number, y: number, size = 10) => [
  { x, y },
  { x: x + size, y },
  { x: x + size, y: y + size },
  { x, y: y + size },
];

it("leaves only the outer border of neighbours, and the hole they surround", () => {
  const block = [0, 10, 20].flatMap((x) => [0, 10, 20].map((y) => square(x, y)));
  const whole = withoutSharedEdges(block);
  expect(whole).toHaveLength(1);
  expect(whole[0]).toHaveLength(12);
  expect(areaPaths(whole)).toBe(900);

  const ring = withoutSharedEdges(block.filter((_, i) => i !== 4));
  expect(ring).toHaveLength(2);
  expect(areaPaths(ring)).toBe(800);
});

it("leaves paths alone that share no border, or follow one the same way", () => {
  const apart = [square(0, 0), square(30, 0), square(5, 5)];
  expect(withoutSharedEdges(apart)).toBe(apart);
  const twice = [square(0, 0), square(0, 0)];
  expect(withoutSharedEdges(twice)).toBe(twice);
});
