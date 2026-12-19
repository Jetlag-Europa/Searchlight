import "./arcgisNode";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as geodesicBufferOperator from "@arcgis/core/geometry/operators/geodesicBufferOperator.js";
import * as geodeticDistanceOperator from "@arcgis/core/geometry/operators/geodeticDistanceOperator.js";
import Point from "@arcgis/core/geometry/Point.js";
import * as geometryJsonUtils from "@arcgis/core/geometry/support/jsonUtils.js";
import type * as unionTypes from "@arcgis/core/unionTypes.js";
import { arcgisToGeoJSON, geojsonToArcGIS } from "@terraformer/arcgis";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon } from "geojson";
import { beforeAll, describe, expect, it } from "vitest";

import { calculateBuffer } from "@/maps/geo-utils/bufferGeometry";
import { bufferDeviation } from "@/maps/geo-utils/bufferReach";
import { densifyDrawn, distanceToGeometries } from "@/maps/geo-utils/geodesy";
import { calculateClip } from "@/maps/geo-utils/clipGeometry";
import { regionLines } from "@/maps/questions/operators/geometry";

const belgium = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/games/belgium-2026.game.json"), "utf8"),
);
const province = (name: string) =>
  belgium.features
    .find((layer: { name: string }) => layer.name === "Province")
    .data.features.find((feature: Feature) => feature.properties?.name === name) as Feature<
    Polygon | MultiPolygon
  >;

const toArcGIS = (fc: FeatureCollection) =>
  fc.features.map((feature) =>
    geometryJsonUtils.fromJSON(geojsonToArcGIS(feature.geometry)),
  ) as unionTypes.GeometryUnion[];

/** The farthest any point on the buffer's outline is from `meters`. */
function worstStray(
  buffer: Feature<Polygon | MultiPolygon>,
  targets: unionTypes.GeometryUnion[],
  meters: number,
): number {
  // Ring by ring: an edge only joins vertices of the same ring.
  const rings =
    buffer.geometry.type === "Polygon"
      ? buffer.geometry.coordinates
      : buffer.geometry.coordinates.flat();
  const edges = rings.flatMap((ring) => ring.slice(1).map((end, i) => [ring[i], end]));
  const step = Math.max(1, Math.floor(edges.length / 150));
  let worst = 0;
  for (let i = 0; i < edges.length; i += step) {
    const [start, end] = edges[i];
    // Vertices and the middles of edges, where chords fall short.
    for (const [lng, lat] of [start, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]]) {
      const point = new Point({ longitude: lng, latitude: lat });
      const distance = Math.min(
        ...targets.map((target) =>
          geodeticDistanceOperator.execute(target, point, {
            unit: "meters",
          }),
        ),
      );
      worst = Math.max(worst, Math.abs(distance - meters));
    }
  }
  return worst;
}

function geodesicBuffer(fc: FeatureCollection, miles: number) {
  const geometries = toArcGIS(fc);
  const [buffered] = geodesicBufferOperator.executeMany(
    geometries,
    geometries.map(() => miles),
    {
      union: true,
      unit: "miles",
      maxDeviation: bufferDeviation(miles, "miles"),
    },
  );
  return turf.feature(arcgisToGeoJSON(buffered as never)) as Feature<Polygon | MultiPolygon>;
}

describe("buffers below the centimetre grid's resolution", () => {
  const line = turf.lineString([
    [0, 0],
    [0.02, 0],
    [0.02, 0.02],
  ]);
  const geometry = turf.featureCollection([line]);

  it("leaves no area when the seeker stands on a bend", () => {
    const buffer = calculateBuffer({ kind: "nearest", geometry, lat: 0, lng: 0.02 });
    expect(buffer.geometry.coordinates).toEqual([]);
  });

  it("does not close an open line into a polygon for a 1 mm offset", () => {
    const buffer = calculateBuffer({ kind: "radius", geometry, distance: 1, unit: "millimeters" });
    expect(buffer.geometry.coordinates).toEqual([]);
  });

  it("keeps polygon interiors and holes without adding area from lines", () => {
    const area = turf.polygon([
      turf.bboxPolygon([1, 1, 2, 2]).geometry.coordinates[0],
      turf.bboxPolygon([1.25, 1.25, 1.75, 1.75]).geometry.coordinates[0],
    ]);
    const buffer = calculateBuffer({
      kind: "nearest",
      geometry: turf.featureCollection<Geometry>([line, area]),
      lat: 1.1,
      lng: 1.1,
    });
    expect(turf.booleanPointInPolygon([1.1, 1.1], buffer)).toBe(true);
    expect(turf.booleanPointInPolygon([1.5, 1.5], buffer)).toBe(false);
    expect(turf.bbox(buffer)).toEqual([1, 1, 2, 2]);
  });
});

describe("buffers on a world map", () => {
  const radius = (lng: number, lat: number, km: number) =>
    calculateBuffer({
      kind: "radius",
      geometry: turf.featureCollection([turf.point([lng, lat])]),
      distance: km,
      unit: "kilometers",
    });

  it.each([-1, 1])("clips on both sides of the date line (direction %i)", (sign) => {
    const buffer = radius(sign * 179.99, 0, 10);
    const board = turf.featureCollection([
      turf.bboxPolygon([-180, -1, -179, 1]),
      turf.bboxPolygon([179, -1, 180, 1]),
    ]);
    const kept = calculateClip({
      kind: "clip",
      mapData: board,
      modifications: buffer,
      within: true,
    })!;
    for (const lng of [-179.99, 179.99])
      expect(turf.booleanPointInPolygon([lng, 0], kept)).toBe(true);
    expect(turf.booleanPointInPolygon([0, 0], buffer)).toBe(false);
    expect(turf.bbox(buffer)).toMatchObject({ 0: -180, 2: 180 });
  });

  it.each([-1, 1])("includes its centre and the enclosed pole (direction %i)", (sign) => {
    const buffer = radius(8, sign * 47, 10000);
    expect(turf.booleanPointInPolygon([8, sign * 47], buffer)).toBe(true);
    for (const lng of [-179, 0, 179])
      expect(turf.booleanPointInPolygon([lng, sign * 89], buffer)).toBe(true);
    expect(turf.booleanPointInPolygon([8, -sign * 80], buffer)).toBe(false);
  });

  it("cuts a hole across the seam when buffering a drawn loop", () => {
    const loop = turf.lineString([
      [179.9, -0.1],
      [180.1, -0.1],
      [180.1, 0.1],
      [179.9, 0.1],
      [179.9, -0.1],
    ]);
    const buffer = calculateBuffer({
      kind: "radius",
      geometry: turf.featureCollection([loop]),
      distance: 1,
      unit: "kilometers",
    });
    for (const lng of [-179.99, 179.99]) {
      expect(turf.booleanPointInPolygon([lng, 0], buffer)).toBe(false);
      expect(turf.booleanPointInPolygon([lng, 0.1], buffer)).toBe(true);
    }
  });

  it("covers the world beyond the maximum geodesic distance", () => {
    const buffer = radius(8, 47, 21000);
    expect(turf.booleanPointInPolygon([-172, -47], buffer)).toBe(true);
    expect(turf.booleanPointInPolygon([8, 47], buffer)).toBe(true);
  });

  it("keeps the area outside the antipodal cap when both poles are enclosed", () => {
    const buffer = radius(0, 0, 12000);
    for (const lat of [-89, 0, 89]) expect(turf.booleanPointInPolygon([0, lat], buffer)).toBe(true);
    expect(turf.booleanPointInPolygon([179, 0], buffer)).toBe(false);
  });
});

describe("buffers built in a local projection", () => {
  beforeAll(async () => {
    await Promise.all([geodesicBufferOperator.load(), geodeticDistanceOperator.load()]);
  });

  const lines = regionLines(province("Hainaut"));
  const targets = toArcGIS(lines);

  it.each([0.5, 6, 20])(
    "stay within the buffer tolerance of the true distance, at %d miles",
    async (miles) => {
      const meters = turf.convertLength(miles, "miles", "meters");
      const deviation = turf.convertLength(bufferDeviation(miles, "miles"), "miles", "meters");
      const projected = await calculateBuffer({
        kind: "radius",
        geometry: lines,
        distance: miles,
        unit: "miles",
        maxDeviation: bufferDeviation(miles, "miles"),
      });
      const geodesic = geodesicBuffer(lines, miles);
      expect(worstStray(projected, targets, meters)).toBeLessThanOrEqual(deviation);
      // And they cover the same ground, to within that deviation
      // along the outline.
      const apart =
        turf.area(
          turf.difference(turf.featureCollection([projected, geodesic])) ?? turf.polygon([]),
        ) +
        turf.area(
          turf.difference(turf.featureCollection([geodesic, projected])) ?? turf.polygon([]),
        );
      const outline = turf.length(turf.polygonToLine(geodesic) as never, {
        units: "meters",
      });
      expect(apart / outline).toBeLessThan(deviation);
    },
    60_000,
  );

  it("buffers geometry spread over a continent geodesically", async () => {
    // Lisbon and Moscow: too far apart for one local projection.
    const points = turf.featureCollection([turf.point([-9.14, 38.72]), turf.point([37.62, 55.75])]);
    const buffer = await calculateBuffer({
      kind: "radius",
      geometry: points,
      distance: 10,
      unit: "kilometers",
    });
    const pieces = turf.flatten(buffer).features;
    expect(pieces).toHaveLength(2);
    for (const piece of pieces) {
      // A 10 km circle, as the geodesic buffer draws it.
      expect(turf.area(piece) / (Math.PI * 1e8)).toBeCloseTo(1, 2);
    }
    expect(worstStray(buffer, toArcGIS(points), 10_000)).toBeLessThan(1);
  }, 60_000);

  const LISBON = [-9.14, 38.72];
  const MOSCOW = [37.62, 55.75];
  const ROME = [12.5, 41.9];
  const PARIS = [2.35, 48.86];
  const BERLIN = [13.4, 52.52];

  // With a vertex every kilometre or two.
  it.each([
    ["a line", 6, turf.featureCollection([turf.lineString(densifyDrawn([LISBON, MOSCOW], 2000))])],
    [
      "a polygon",
      3,
      turf.featureCollection([turf.polygon([densifyDrawn([LISBON, MOSCOW, ROME, LISBON], 2000)])]),
    ],
    // Too far for any projection to hold a segment: circles around points along it
    ["a line", 200, turf.featureCollection([turf.lineString(densifyDrawn([PARIS, BERLIN], 1000))])],
  ])(
    "buffers %s spread over a continent in pieces, at %d miles",
    async (_, miles, geometry) => {
      const meters = turf.convertLength(miles, "miles", "meters");
      const deviation = turf.convertLength(bufferDeviation(miles, "miles"), "miles", "meters");
      const buffer = await calculateBuffer({
        kind: "radius",
        geometry,
        distance: miles,
        unit: "miles",
        maxDeviation: bufferDeviation(miles, "miles"),
      });
      expect(worstStray(buffer, toArcGIS(geometry), meters)).toBeLessThanOrEqual(deviation);
      const geodesic = geodesicBuffer(geometry, miles);
      const apart =
        turf.area(turf.difference(turf.featureCollection([buffer, geodesic])) ?? turf.polygon([])) +
        turf.area(turf.difference(turf.featureCollection([geodesic, buffer])) ?? turf.polygon([]));
      const outline = turf.length(turf.polygonToLine(geodesic) as never, { units: "meters" });
      expect(apart / outline).toBeLessThan(deviation);
    },
    120_000,
  );

  it("keeps a line too long a way off for any projection within 3 ft", () => {
    // It becomes points along it, here as far apart as they may be.
    const line = turf.lineString(densifyDrawn([PARIS, [2.75, 48.86]], 664));
    const meters = turf.convertLength(75, "miles", "meters");
    const buffer = calculateBuffer({
      kind: "radius",
      geometry: turf.featureCollection([line]),
      distance: 75,
      unit: "miles",
    });
    // The outline dips most where the points' circles meet, at its vertices.
    const strays = buffer.geometry.coordinates
      .flat(2)
      .map((position) => distanceToGeometries([line.geometry], position) - meters);
    expect(Math.min(...strays)).toBeGreaterThan(-0.3048 * 3);
  });

  it("draws a distance to points within 0.007% of it, so zones near the line fall right", async () => {
    // Paris's airports, measured from 17.4 km away (a real question's distance).
    const airports = turf.featureCollection([
      turf.point([2.3794, 48.7262]),
      turf.point([2.5479, 49.0097]),
    ]);
    const meters = 17356;
    const buffer = await calculateBuffer({
      kind: "radius",
      geometry: airports,
      distance: meters,
      unit: "meters",
      maxDeviation: bufferDeviation(meters, "meters"),
    });
    // ArcGIS's circles strayed up to 4.6 m at this distance.
    expect(worstStray(buffer, toArcGIS(airports), meters)).toBeLessThan(1.3);
  }, 60_000);

  it.each([5, 30, 80])("keeps a %d km radius within 3 ft", async (km) => {
    const center = turf.featureCollection([turf.point([11.4, 45.8])]);
    const buffer = await calculateBuffer({
      kind: "radius",
      geometry: center,
      distance: km,
      unit: "kilometers",
    });
    expect(worstStray(buffer, toArcGIS(center), km * 1000)).toBeLessThan(0.3048 * 3);
  });
});
