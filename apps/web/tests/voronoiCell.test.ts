import * as turf from "@turf/turf";
import type { BBox } from "geojson";
import { describe, expect, it } from "vitest";

import { cellOfSite, geoSpatialVoronoiSafe } from "@/maps/geo-utils/voronoi";
import { calculateVoronoiCell } from "@/maps/geo-utils/voronoiCell";

describe("voronoi cells drawn on demand", () => {
  it("are the cells geoSpatialVoronoiSafe draws, with the site's index", () => {
    const domain: BBox = [4, 50, 5, 51];
    // A grid with a duplicate, which has no cell of its own.
    const points = Array.from({ length: 30 }, (_, i) =>
      turf.point([4.1 + 0.15 * (i % 6) + 0.01 * Math.sin(i), 50.1 + 0.18 * Math.floor(i / 6)]),
    );
    points.push(turf.point(points[7].geometry.coordinates));
    const cells = geoSpatialVoronoiSafe(turf.featureCollection(points), domain).features;
    for (const point of points) {
      const position = point.geometry.coordinates;
      const expected = cellOfSite(cells, position)!;
      const cell = calculateVoronoiCell({
        kind: "voronoiCell",
        key: "grid",
        points,
        domain,
        position,
      });
      expect(cell).toEqual({
        ...expected,
        properties: { site: points.indexOf(expected.properties!.site) },
      });
    }
    // Nowhere near a site: no cell.
    expect(
      calculateVoronoiCell({
        kind: "voronoiCell",
        key: "grid",
        points,
        domain,
        position: [4.5, 50.5],
      }),
    ).toBeNull();
  });
});
