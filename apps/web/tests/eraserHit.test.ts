import type * as L from "leaflet";
import { expect, it } from "vitest";

import type { StrokeFeature } from "@/annotations/types";
import { strokeIntersectsErasePoint } from "@/annotations/utils/eraserHit";

// Web Mercator at zoom 11, on whole pixels as Leaflet rounds them.
const WORLD = 256 * 2 ** 11;
const mercator = (lat: number) =>
  Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / (2 * Math.PI);
const LEFT = Math.round((8.4 / 360 + 0.5) * WORLD);
const TOP = Math.round((0.5 - mercator(47.45)) * WORLD);
const map = {
  latLngToContainerPoint: ([lat, lng]: [number, number]) => ({
    x: Math.round((lng / 360 + 0.5) * WORLD) - LEFT,
    y: Math.round((0.5 - mercator(lat)) * WORLD) - TOP,
  }),
  containerPointToLatLng: ([x, y]: [number, number]) => ({
    lng: ((x + LEFT) / WORLD - 0.5) * 360,
    lat: (Math.atan(Math.exp((0.5 - (y + TOP) / WORLD) * 2 * Math.PI)) * 360) / Math.PI - 90,
  }),
} as unknown as L.Map;

const stroke = (coordinates: [number, number][]) =>
  ({ type: "Feature", geometry: { type: "LineString", coordinates } }) as unknown as StrokeFeature;
const strokes = [
  stroke([
    [8.5, 47.3],
    [8.52, 47.31],
    [8.55, 47.3],
    [8.56, 47.35],
  ]),
  stroke([[8.45, 47.4]]),
  stroke([
    [8.61, 47.41],
    [8.6, 47.4],
  ]),
];

it("erases the strokes touched within the radius, and no others", () => {
  const touched = (index: number, dx: number, dy: number) => {
    const [lng, lat] = strokes[index].geometry.coordinates[0];
    const { x, y } = map.latLngToContainerPoint([lat, lng]);
    return strokes.map((each) =>
      strokeIntersectsErasePoint(each, map, { x: x + dx, y: y + dy }, 10),
    );
  };
  expect(touched(1, 0, 0)).toEqual([false, true, false]);
  expect(touched(1, 10, 0)).toEqual([false, true, false]);
  expect(touched(1, 0, -11)).toEqual([false, false, false]);
  expect(touched(0, -9, 0)).toEqual([true, false, false]);
  expect(touched(2, 3, 3)).toEqual([false, false, true]);
});
