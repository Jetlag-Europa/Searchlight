import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import { buildPlayAreaMask } from "@/lib/creator/osmGeometry";
import { playAreaBounds } from "@/lib/creator/playArea";

type Shape = PlayAreaFeatureCollection["features"][number]["geometry"];

const METERS_PER_DEGREE = 111_320;

/** Side of a square as large as the area, in meters. */
export const sideOf = (area: PlayAreaFeatureCollection): number =>
  Math.sqrt(turf.area(buildPlayAreaMask(area) as Parameters<typeof turf.area>[0]));

const toWkt = (shape: Shape): string => {
  const polygon = (rings: number[][][]) =>
    `(${rings.map((ring) => `(${ring.map(([x, y]) => `${+x.toFixed(4)} ${+y.toFixed(4)}`).join()})`).join()})`;
  return shape.type === "Polygon"
    ? `POLYGON${polygon(shape.coordinates)}`
    : `MULTIPOLYGON(${shape.coordinates.map(polygon).join()})`;
};

/**
 * The play area for a query, simplified and `grow` times its width larger or
 * smaller, so that the server returns what is inside rather than in its box.
 */
export function areaWkt(area: PlayAreaFeatureCollection, grow: number): string {
  const side = sideOf(area);
  const mask = buildPlayAreaMask(area);
  const shapes = mask.features.map((f) => {
    const simple = turf.simplify(turf.feature(f.geometry as Polygon | MultiPolygon), {
      tolerance: side / METERS_PER_DEGREE / 400,
    });
    const grown = turf.buffer(simple, side * grow, { units: "meters", steps: 2 });
    return (grown?.geometry ?? f.geometry) as Shape;
  });
  return toWkt(
    shapes.length === 1
      ? shapes[0]
      : {
          type: "MultiPolygon",
          coordinates: shapes.flatMap((s) =>
            s.type === "Polygon" ? [s.coordinates] : s.coordinates,
          ),
        },
  );
}

/** Takes in all that is near the edge; what lies outside is dropped afterwards. */
export const FOR_PLACES = 0.004;
/** Leaves out neighbours that only share the border. */
export const FOR_REGIONS = -0.005;

/** The play area's box, or that of the area `marginKm` around it. */
export const areaBox = (area: PlayAreaFeatureCollection, marginKm = 0): Bounds =>
  playAreaBounds(buildPlayAreaMask(area, marginKm));

/** Whole regions: QLever only returns what lies in the area, but takes a few seconds for it. */
export const isWide = (area: PlayAreaFeatureCollection): boolean => sideOf(area) > 100_000;

/** Enough detail for the size of the area, in meters: 5 in a city, 100 in a country. */
export const defaultTolerance = (area: PlayAreaFeatureCollection): number =>
  Math.round(Math.min(100, Math.max(5, sideOf(area) / 2000)));
