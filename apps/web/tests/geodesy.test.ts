import "./arcgisNode";

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as geodeticDensifyOperator from "@arcgis/core/geometry/operators/geodeticDensifyOperator.js";
import * as geodeticDistanceOperator from "@arcgis/core/geometry/operators/geodeticDistanceOperator.js";
import * as projectOperator from "@arcgis/core/geometry/operators/projectOperator.js";
import Point from "@arcgis/core/geometry/Point.js";
import SpatialReference from "@arcgis/core/geometry/SpatialReference.js";
import * as geometryJsonUtils from "@arcgis/core/geometry/support/jsonUtils.js";
import type * as unionTypes from "@arcgis/core/unionTypes.js";
import { geojsonToArcGIS } from "@terraformer/arcgis";
import * as turf from "@turf/turf";
import type { FeatureCollection, Geometry, Position } from "geojson";
import { beforeAll, describe, expect, it } from "vitest";

import {
  azimuthalEquidistant,
  densify,
  distanceToGeometries,
  geodesicCircle,
  geodesicDistance,
} from "@/maps/geo-utils/geodesy";

// ArcGIS's operators, which the geodesy replaced, are the reference.

const toArcGIS = (geometry: Geometry) =>
  geometryJsonUtils.fromJSON(geojsonToArcGIS(geometry)) as unionTypes.GeometryUnion;

function arcgisDistance(geometries: unionTypes.GeometryUnion[], [lng, lat]: Position): number {
  const point = new Point({ longitude: lng, latitude: lat });
  return Math.min(
    ...geometries.map((geometry) =>
      geodeticDistanceOperator.execute(geometry, point, { unit: "meters" }),
    ),
  );
}

/** The same numbers every run, so a failure can be repeated. */
function seeded(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

beforeAll(async () => {
  await Promise.all([
    geodeticDensifyOperator.load(),
    geodeticDistanceOperator.load(),
    projectOperator.load(),
  ]);
});

describe("distanceToGeometries", () => {
  const dir = resolve(__dirname, "fixtures/games");
  const games = readdirSync(dir).filter((file) => file.endsWith(".game.json"));

  it.each(games)(
    "measures every layer of %s as ArcGIS did, to a millimetre",
    (file) => {
      const game = JSON.parse(readFileSync(resolve(dir, file), "utf8"));
      const random = seeded(file.length * 7919);
      for (const layer of game.features as { name: string; data?: FeatureCollection }[]) {
        if (!layer.data?.features.length) continue;
        const geometries = layer.data.features.flatMap((feature) =>
          feature.geometry ? [feature.geometry] : [],
        );
        const arcgis = geometries.map(toArcGIS);
        const [west, south, east, north] = turf.bbox(layer.data);
        const pad = Math.max(0.05, (east - west) / 3);
        const vertices = turf.coordAll(layer.data);
        const seekers: Position[] = [];
        // Right by a vertex, where edges meet and inside meets outside,
        for (let i = 0; i < 2; i++) {
          const [lng, lat] = vertices[Math.floor(random() * vertices.length)];
          seekers.push([lng + (random() - 0.5) * 1e-4, lat + (random() - 0.5) * 1e-4]);
        }
        // and anywhere around the layer.
        for (let i = 0; i < 3; i++) {
          seekers.push([
            west - pad + random() * (east - west + 2 * pad),
            south - pad + random() * (north - south + 2 * pad),
          ]);
        }
        for (const seeker of seekers) {
          expect(
            Math.abs(distanceToGeometries(geometries, seeker) - arcgisDistance(arcgis, seeker)),
            `${layer.name} from ${seeker}`,
          ).toBeLessThan(0.001);
        }
      }
    },
    60_000,
  );

  it("measures long edges straight in latitude and longitude, as ArcGIS did", () => {
    // A long edge's geodesic bows towards the pole by kilometres, but
    // ArcGIS measured to the line drawn on the map.
    const shapes: Geometry[] = [
      turf.lineString([
        [0, 50],
        [8, 52],
      ]).geometry,
      turf.polygon([
        [
          [10, 50],
          [18, 50],
          [18, 52],
          [10, 52],
          [10, 50],
        ],
        [
          [13, 50.5],
          [13, 51.5],
          [15, 51.5],
          [15, 50.5],
          [13, 50.5],
        ],
      ]).geometry,
      turf.multiPoint([
        [-3, 40],
        [-2, 41],
      ]).geometry,
    ];
    const seekers: Position[] = [
      [4, 51.5],
      [4, 50.5],
      [2, 52],
      [9, 53],
      [-1, 49],
      [8, 52],
      // Inside the polygon, inside its hole, and just off its long edges
      [11, 51],
      [14, 51],
      [14, 52.01],
      [14, 49.99],
      [16, 50.02],
      [-2.5, 40.5],
    ];
    for (const shape of shapes) {
      const arcgis = [toArcGIS(shape)];
      for (const seeker of seekers) {
        expect(
          Math.abs(distanceToGeometries([shape], seeker) - arcgisDistance(arcgis, seeker)),
          `${shape.type} from ${seeker}`,
        ).toBeLessThan(0.001);
      }
    }
  });
});

describe("azimuthalEquidistant", () => {
  it.each([
    [4.35, 50.85],
    [18.07, 59.33],
    [-0.1, 0.2],
    [151.2, -33.9],
  ])("projects as ArcGIS's projection centred on %d, %d did, to a millimetre", (lng, lat) => {
    const local = new SpatialReference({
      wkt:
        'PROJCS["Local_Azimuthal_Equidistant",GEOGCS["GCS_WGS_1984",' +
        'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
        'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
        'PROJECTION["Azimuthal_Equidistant"],PARAMETER["False_Easting",0.0],' +
        `PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",${lng}],` +
        `PARAMETER["Latitude_Of_Origin",${lat}],UNIT["Meter",1.0]]`,
    });
    const projection = azimuthalEquidistant([lng, lat]);
    const random = seeded(Math.round(lng * 1000 + lat));
    for (let i = 0; i < 200; i++) {
      // Anywhere up to 1,000 km away
      const [lng2, lat2] = turf.destination([lng, lat], 1000 * random() ** 2, random() * 360 - 180)
        .geometry.coordinates;
      const arcgis = projectOperator.execute(
        new Point({ longitude: lng2, latitude: lat2 }),
        local,
      ) as __esri.Point;
      const [x, y] = projection.forward([lng2, lat2]);
      expect(Math.hypot(x - arcgis.x, y - arcgis.y)).toBeLessThan(0.001);
      const [backLng, backLat] = projection.reverse(x, y);
      expect(geodesicDistance([backLng, backLat], [lng2, lat2])).toBeLessThan(1e-6);
    }
  });
});

describe("densify", () => {
  it("splits long edges along their geodesics, as ArcGIS did", () => {
    const line: Position[] = [
      [4.35, 50.85],
      [4.36, 50.86],
      [18.07, 59.33],
      [18.1, 59.3],
      [-3.7, 40.42],
    ];
    const ours = densify(line, 5000);
    const arcgis = (
      geodeticDensifyOperator.execute(toArcGIS(turf.lineString(line).geometry), 5000, {
        unit: "meters",
      }) as __esri.Polyline
    ).paths[0];
    expect(ours).toHaveLength(arcgis.length);
    ours.forEach((position, i) => {
      expect(geodesicDistance(position, arcgis[i])).toBeLessThan(0.001);
    });
    for (let i = 1; i < ours.length; i++) {
      expect(geodesicDistance(ours[i - 1], ours[i])).toBeLessThanOrEqual(5000);
    }
  });
});

describe("geodesicCircle", () => {
  it("puts every vertex at the radius, counterclockwise", () => {
    const center = [4.35, 50.85];
    const ring = geodesicCircle(center, 12_345, 100);
    expect(ring).toHaveLength(101);
    expect(ring[100]).toEqual(ring[0]);
    for (const vertex of ring) {
      expect(Math.abs(geodesicDistance(center, vertex) - 12_345)).toBeLessThan(1e-6);
    }
    expect(turf.booleanClockwise(ring)).toBe(false);
  });
});
