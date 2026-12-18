import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Point, Polygon } from "geojson";
import { expect } from "vitest";

/**
 * The question oracles: each scenario's mask is checked against a verdict for
 * each sample point worked out a second, simpler way. Points on a decision
 * boundary (radius edge, Voronoi edge), where the polygon drawing and the
 * oracle can legitimately differ by a sliver, are `ambiguous` and skipped.
 */
export type OracleVerdict = "survives" | "eliminated" | "ambiguous";
type Area = Feature<Polygon | MultiPolygon>;

/** A rectangular game boundary from [minLng, minLat, maxLng, maxLat]. */
export const boundary = (minLng: number, minLat: number, maxLng: number, maxLat: number) =>
  turf.bboxPolygon([minLng, minLat, maxLng, maxLat]) as Feature<Polygon>;

/** A regular grid of (steps + 1)² sample points over a feature's bounding box. */
export function sampleGrid(area: Area, steps: number): Feature<Point>[] {
  const [minX, minY, maxX, maxY] = turf.bbox(area);
  const pts: Feature<Point>[] = [];
  for (let i = 0; i <= steps; i++)
    for (let j = 0; j <= steps; j++)
      pts.push(
        turf.point([minX + ((maxX - minX) * i) / steps, minY + ((maxY - minY) * j) / steps]),
      );
  return pts;
}

/** Counts of each verdict, plus every point the mask gets wrong. */
export function gridAgreement(
  mask: Area | null,
  points: Feature<Point>[],
  verdict: (pt: Feature<Point>) => OracleVerdict,
) {
  const result = { survives: 0, eliminated: 0, ambiguous: 0, failures: [] as string[] };
  for (const pt of points) {
    const v = verdict(pt);
    result[v]++;
    const inMask = mask !== null && turf.booleanPointInPolygon(pt, mask);
    if (v === "survives" && !inMask)
      result.failures.push(`expected SURVIVE but masked out: ${pt.geometry.coordinates}`);
    if (v === "eliminated" && inMask)
      result.failures.push(`expected ELIMINATE but kept: ${pt.geometry.coordinates}`);
  }
  return result;
}

/**
 * Asserts the mask agrees with the oracle on every clear grid point, has no
 * more area than the base, and that the scenario had over `min` points of each
 * outcome (else a no-op passes). On failure, draws base, mask, sites and the
 * wrong points (red: wrongly masked out, blue: wrongly kept) to
 * `apps/web/test-results/<name>.svg`.
 */
export function expectOracle(
  name: string,
  mask: Area | null,
  base: Area,
  steps: number,
  verdict: (pt: Feature<Point>) => OracleVerdict,
  sites: Feature<Point>[] = [],
  min = 10,
) {
  const r = gridAgreement(mask, sampleGrid(base, steps), verdict);
  if (r.failures.length) {
    const [minX, minY, maxX, maxY] = turf.bbox(base);
    const sx = (x: number) => (((x - minX) / (maxX - minX)) * 800).toFixed(1);
    const sy = (y: number) => (((maxY - y) / (maxY - minY)) * 800).toFixed(1);
    const path = (f: Area) =>
      turf
        .flatten(f)
        .features.flatMap((p) => p.geometry.coordinates)
        .map((ring) => `M${ring.map(([x, y]) => `${sx(x)},${sy(y)}`).join("L")}Z`)
        .join("");
    const dot = ([x, y]: number[], fill: string) =>
      `<circle cx="${sx(x)}" cy="${sy(y)}" r="3" fill="${fill}"/>`;
    const bad = r.failures.map((f) =>
      dot(f.split(": ")[1].split(",").map(Number), f.includes("masked") ? "red" : "blue"),
    );
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="800">`,
      `<path d="${path(base)}" fill="#eee" stroke="#999"/>`,
      mask ? `<path d="${path(mask)}" fill="#3a7bd5" fill-opacity="0.35"/>` : "",
      ...sites.map((s) => dot(s.geometry.coordinates, "#222")),
      ...bad,
      "</svg>",
    ].join("\n");
    const dir = resolve(__dirname, "../../test-results");
    mkdirSync(dir, { recursive: true });
    writeFileSync(resolve(dir, `${name}.svg`), svg);
  }
  expect(r.failures).toEqual([]);
  expect(r.survives).toBeGreaterThan(min);
  expect(r.eliminated).toBeGreaterThan(min);
  if (mask) expect(turf.area(mask)).toBeLessThanOrEqual(turf.area(base));
}
