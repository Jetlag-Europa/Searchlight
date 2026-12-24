import * as turf from "@turf/turf";
import { expect, it } from "vitest";

import { pack, unpack } from "@/maps/geo-utils/packGeometry";

it("gives back what it was given, with every plain position in one array", () => {
  const circle = turf.circle([8, 47], 3, { properties: { name: "Zürich", tags: ["a", null] } });
  const value = {
    kind: "clip",
    regions: [
      [circle, turf.multiPolygon([])],
      turf.lineString([
        [1, 2],
        [3, 4],
      ]),
    ],
    // Left as they are: heights, single positions, boxes and broken positions.
    others: [[[1, 2, 3]], [1, 2], [1, 2, 3, 4], [[1, null]], [[]], [], null, false, undefined],
  };
  const packed = pack(value);
  expect(packed.xy).toHaveLength(2 * (circle.geometry.coordinates[0].length + 2));
  expect(unpack(structuredClone(packed))).toEqual(value);
  for (const plain of [null, 3, "text", [4, 5], [[1, 2]]])
    expect(unpack(pack(plain))).toEqual(plain);
});
