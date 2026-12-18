import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, LineString, MultiPolygon, Point, Polygon } from "geojson";
import { vi } from "vitest";

import type * as GeoUtils from "@/maps/geo-utils";

/** Distance from a point to the nearest feature (points and lines). */
export function nearestDistance(
  features: FeatureCollection,
  lat: number,
  lng: number,
  units: turf.Units = "miles",
) {
  const origin = turf.point([lng, lat]);
  let nearest = Infinity;
  turf.flattenEach(features, (feature) => {
    const distance =
      feature.geometry.type === "Point"
        ? turf.distance(origin, feature as Feature<Point>, { units })
        : turf.pointToLineDistance(origin, feature as Feature<LineString>, { units });
    nearest = Math.min(nearest, distance);
  });
  return nearest;
}

/** Segments per quarter circle of the buffers below. */
export const bufferSteps = { perQuarter: 8 };

/**
 * ArcGIS's geodesic buffers and distances need browser WASM; these Turf ones
 * agree with each other, and keep the rest of `@/maps/geo-utils` under test:
 * `vi.mock("@/maps/geo-utils", async (a) => (await import("../helpers/W4-turfGeo")).turfGeo(a))`.
 */
export async function turfGeo(importActual: () => Promise<unknown>) {
  const actual = (await importActual()) as typeof GeoUtils;
  const buffer = (fc: FeatureCollection, distance: number, units: turf.Units) =>
    actual.safeUnion(turf.buffer(fc, distance, { units, steps: bufferSteps.perQuarter })!);
  return {
    ...actual,
    arcBuffer: vi.fn(async (fc: FeatureCollection, distance: number, unit = "miles") =>
      buffer(fc, distance, unit as turf.Units),
    ),
    arcDistanceToPoint: vi.fn(
      async (fc: FeatureCollection, lat: number, lng: number, unit: turf.Units = "miles") =>
        nearestDistance(fc, lat, lng, unit),
    ),
    arcBufferToPoint: vi.fn(async (fc: FeatureCollection, lat: number, lng: number) =>
      buffer(fc, nearestDistance(fc, lat, lng, "kilometers"), "kilometers"),
    ),
  };
}

/** [x, y] pairs from flat coordinates: xy(0, 1, 2, 3) is [[0, 1], [2, 3]]. */
export const xy = (...n: number[]) =>
  Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]);

/** A game definition from tests/fixtures/games, parsed afresh. */
export const fixture = (name: string) =>
  JSON.parse(readFileSync(resolve(__dirname, `../fixtures/games/${name}.game.json`), "utf8"));

/** A test game: `id` names it; no hiding zones unless given. */
export const game = (definition: { id: string } & Record<string, unknown>) =>
  ({
    name: definition.id,
    serverId: "home-games",
    hidingZones: { radius: 400, unit: "meters", features: turf.featureCollection([]) },
    ...definition,
  }) as unknown as GameDefinition;

type Area = Feature<Polygon | MultiPolygon>;
/** The area two shapes don't share, per metre of the second's outline. */
export const apartPerMetre = (a: Area, b: Area) =>
  (turf.area(turf.difference(turf.featureCollection([a, b])) ?? turf.polygon([])) +
    turf.area(turf.difference(turf.featureCollection([b, a])) ?? turf.polygon([]))) /
  turf.length(turf.polygonToLine(b) as never, { units: "meters" });
