import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { MultiPolygon, Polygon } from "geojson";

import { buildPlayAreaMask, rememberPerArea } from "@/lib/creator/geometry/mask";
import { expandBoundsKm, playAreaBounds } from "@/lib/creator/playArea";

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
export const areaWkt = rememberPerArea((area, grow): string => {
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
});

/** Takes in all that is near the edge; what lies outside is dropped afterwards. */
export const FOR_PLACES = 0.004;
/** Leaves out neighbours that only share the border. */
export const FOR_REGIONS = -0.005;

/** The play area's box, `marginKm` larger on every side. */
export const areaBox = (area: PlayAreaFeatureCollection, marginKm = 0): Bounds =>
  expandBoundsKm(playAreaBounds(area), marginKm);

/** Whole regions: QLever only returns what lies in the area, but takes a few seconds for it. */
export const isWide = (area: PlayAreaFeatureCollection): boolean => sideOf(area) > 100_000;

/** Enough detail for the size of the area, in meters: 5 in a city, 100 in a country. */
export const defaultTolerance = (area: PlayAreaFeatureCollection): number =>
  toleranceFor(sideOf(area));

export const toleranceFor = (side: number): number =>
  Math.round(Math.min(100, Math.max(5, side / 2000)));

/** An area as each service takes it. */
export interface AreaQuery {
  box: Bounds;
  wkt: string;
}

export const areaQuery = (area: PlayAreaFeatureCollection, grow: number): AreaQuery => ({
  box: areaBox(area),
  wkt: areaWkt(area, grow),
});

/** A box, asked for a little larger, as services round it differently. */
export const boxQuery = ([west, south, east, north]: Bounds): AreaQuery => {
  const box: Bounds = [west - 0.001, south - 0.001, east + 0.001, north + 0.001];
  return { box, wkt: toWkt(turf.bboxPolygon(box).geometry as Shape) };
};
