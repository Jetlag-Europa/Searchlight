import * as turf from "@turf/turf";
import type { Polygon, Position } from "geojson";
import { expect, it } from "vitest";

import { intersectAreas, intersectOnGrid, unionAreas } from "@/maps/geo-utils/gridOverlay";

const area = (...rings: Position[][]): Polygon => ({ type: "Polygon", coordinates: rings });
const box = (w: number, s: number, e: number, n: number): Position[] => [
  [w, s],
  [e, s],
  [e, n],
  [w, n],
  [w, s],
];
const both = (areas: Polygon[]) => turf.featureCollection(areas.map((a) => turf.feature(a)));

const slanted = area([
  [8.5, 47.3],
  [8.53, 47.311],
  [8.517, 47.34],
  [8.5, 47.3],
]);
const pairs: [string, Polygon, Polygon][] = [
  ["crossing at slanted edges", slanted, area(box(8.505, 47.295, 8.521, 47.33))],
  ["sharing part of a border", area(box(8.5, 47.3, 8.6, 47.4)), area(box(8.6, 47.33, 8.7, 47.5))],
  ["one in the other's hole", area(box(8, 47, 9, 48), box(8.2, 47.2, 8.8, 47.8)), slanted],
  [
    "a hole cut open",
    area(box(8, 47, 9, 48), box(8.2, 47.2, 8.8, 47.8)),
    area(box(8.1, 47.5, 8.4, 47.9)),
  ],
  // The left edges of the first lie beyond the box of the second, below its rest.
  [
    "reaching in from beyond the overlap",
    area([
      [8, 47],
      [8.9, 47.1],
      [8.9, 47.9],
      [8.1, 47.5],
      [8.05, 47.8],
      [8, 47],
    ]),
    area(box(8.4, 47, 8.8, 47.7)),
  ],
];

it.each(pairs)("gives turf's polygons, corner for corner: %s", (_, a, b) => {
  expect(intersectOnGrid(a, b)).not.toBeUndefined();
  expect(intersectAreas(a, b)).toEqual(turf.intersect(both([a, b]))?.geometry ?? null);
  expect(unionAreas([a, b])).toEqual(turf.union(both([a, b]))?.geometry);
});

it("follows outlines that touch themselves, and leaves finer coordinates to turf", () => {
  // Four boxes around a gap, and two of them meeting only at a corner of it.
  const ringed = [
    area(box(0, 0, 3, 1)),
    area(box(0, 1, 1, 3)),
    area(box(1, 2, 3, 3)),
    area(box(2, 1, 3, 1.5)),
  ];
  expect(unionAreas(ringed)).toEqual(turf.union(both(ringed))?.geometry);
  const corners = [area(box(0, 0, 1, 1)), area(box(1, 1, 2, 2)), area(box(1, 0, 2, 0.5))];
  expect(unionAreas(corners)).toEqual(turf.union(both(corners))?.geometry);

  const fine = area(box(8.1234567, 47.1, 8.6, 47.4));
  expect(intersectOnGrid(fine, slanted)).toBeUndefined();
  expect(intersectAreas(fine, slanted)).toEqual(turf.intersect(both([fine, slanted]))?.geometry);
});
