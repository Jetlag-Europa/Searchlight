import { describe, expect, it } from "vitest";

import { simplifyStrokeCoordinates } from "@/annotations/utils/geoMath";

describe("simplifyStrokeCoordinates", () => {
  it("removes redundant collinear points and rounds coordinates to 6 decimals", () => {
    // 100 points along a straight line ~1 km long with full float precision
    const straight: [number, number][] = Array.from({ length: 100 }, (_, i) => [
      -0.127654321987 + i * 0.0001,
      51.507212345678,
    ]);
    const simplified = simplifyStrokeCoordinates(straight, 1);
    expect(simplified).toHaveLength(2);
    expect(simplified[0]).toEqual([-0.127654, 51.507212]);
    expect(simplified[1]).toEqual([-0.117754, 51.507212]);
  });

  it("preserves sharp corners that deviate beyond tolerance", () => {
    const corner: [number, number][] = [
      [0, 0],
      [0.005, 0],
      [0.01, 0],
      [0.01, 0.005],
      [0.01, 0.01],
    ];
    const simplified = simplifyStrokeCoordinates(corner, 5);
    expect(simplified).toEqual([
      [0, 0],
      [0.01, 0],
      [0.01, 0.01],
    ]);
  });

  it("preserves single-point tap dots", () => {
    expect(simplifyStrokeCoordinates([[8.540123456789, 47.377987654321]], 5)).toEqual([
      [8.540123, 47.377988],
    ]);
  });
});
