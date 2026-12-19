// Shared geometry and fixture helpers for web tests.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import type { GameDefinition, Position } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, LineString, MultiPolygon, Point, Polygon } from "geojson";

import { polygonDifference } from "@/maps/geo-utils/polygonOps";

/** Positions written as "lng,lat lng,lat ..." (as in KML). */
export const pts = (text: string): Position[] =>
  text
    .trim()
    .split(/\s+/)
    .map((p) => p.split(",").map(Number) as Position);

/** [x, y] pairs from flat numbers: xy(0, 1, 2, 3) -> [[0, 1], [2, 3]]. */
export const xy = (...n: number[]): Position[] =>
  Array.from({ length: n.length / 2 }, (_, i) => [n[2 * i], n[2 * i + 1]]);

/** A game definition from tests/fixtures/games, parsed afresh. */
export const fixture = (name: string): GameDefinition =>
  JSON.parse(readFileSync(resolve(__dirname, `../fixtures/games/${name}.game.json`), "utf8"));

/** Minimal game definition builder; no hiding zones unless supplied. */
export const game = (definition: { id: string } & Record<string, unknown>) =>
  ({
    name: definition.id,
    serverId: "home-games",
    hidingZones: { radius: 400, unit: "meters", features: turf.featureCollection([]) },
    ...definition,
  }) as unknown as GameDefinition;

/** Spherical distance from a point to the nearest point/line feature in `features`. */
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

type Area = Feature<Polygon | MultiPolygon>;

/** Symmetric-difference area between two polygons, per metre of `b`'s outline (Clipper2-backed). */
export const apartPerMetre = (a: Area, b: Area) => {
  const onlyA = polygonDifference([a, b]);
  const onlyB = polygonDifference([b, a]);
  const apart = (onlyA ? turf.area(onlyA) : 0) + (onlyB ? turf.area(onlyB) : 0);
  const outline = turf.length(turf.polygonToLine(b) as never, { units: "meters" });
  return apart / outline;
};
