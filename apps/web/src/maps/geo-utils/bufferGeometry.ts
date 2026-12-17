import type * as units from "@arcgis/core/core/units.js";
import * as geodesicBufferOperator from "@arcgis/core/geometry/operators/geodesicBufferOperator.js";
import * as geodeticDensifyOperator from "@arcgis/core/geometry/operators/geodeticDensifyOperator.js";
import * as geodeticDistanceOperator from "@arcgis/core/geometry/operators/geodeticDistanceOperator.js";
import * as projectOperator from "@arcgis/core/geometry/operators/projectOperator.js";
import Point from "@arcgis/core/geometry/Point.js";
import Polygon from "@arcgis/core/geometry/Polygon.js";
import SpatialReference from "@arcgis/core/geometry/SpatialReference.js";
import * as geometryJsonUtils from "@arcgis/core/geometry/support/jsonUtils.js";
import type * as unionTypes from "@arcgis/core/unionTypes.js";
import { geojsonToArcGIS } from "@terraformer/arcgis";
import * as turf from "@turf/turf";
import {
  EndType,
  FillRule,
  inflatePathsD,
  JoinType,
  type PathD,
  type PathsD,
  unionD,
} from "clipper2-ts";
import type { BBox, Feature, FeatureCollection, MultiPolygon } from "geojson";

import { bufferDeviation, featuresReaching } from "./bufferReach";
import { ringsToMultiPolygon } from "./polygonRings";

export type BufferRequest = {
  geometry: FeatureCollection;
} & (
  | {
      kind: "radius";
      distance: number;
      unit: units.LengthUnit & turf.Units;
      /** Defaults to 3 ft. */
      maxDeviation?: number;
      /**
       * Where to centre the projection, if not on the geometry. Buffers
       * that will be overlaid, such as neighbouring regions', should
       * share one, so their common edges come out the same in each.
       */
      origin?: [number, number];
    }
  | {
      kind: "nearest";
      lat: number;
      lng: number;
      /**
       * The result need only be exact inside this box: features that
       * cannot come within the seeker's distance of it are not buffered.
       */
      within?: BBox;
    }
);
export type DistanceRequest = {
  kind: "distance";
  geometry: FeatureCollection;
  lat: number;
  lng: number;
  unit: units.LengthUnit & turf.Units;
};

async function geodeticDistanceToPoint(
  geometries: unionTypes.GeometryUnion[],
  lat: number,
  lng: number,
  unit: units.LengthUnit & turf.Units,
): Promise<number> {
  await geodeticDistanceOperator.load();
  const point = new Point({ latitude: lat, longitude: lng });
  let nearest = Infinity;
  for (const geometry of geometries) {
    nearest = Math.min(nearest, geodeticDistanceOperator.execute(geometry, point, { unit }));
  }
  return nearest;
}

export async function calculateDistance(request: DistanceRequest): Promise<number> {
  const geometries = request.geometry.features.map((feature) =>
    geometryJsonUtils.fromJSON(geojsonToArcGIS(feature.geometry)),
  ) as unionTypes.GeometryUnion[];
  return geodeticDistanceToPoint(geometries, request.lat, request.lng, request.unit);
}

// The Earth's shortest radius of curvature in meters (north-south at the
// equator), where a projection's stretch grows fastest.
const MIN_EARTH_RADIUS = 6335439;
// Geodesic edges are split to this length before projecting, so each stays
// straight to within millimetres in the local projection.
const MAX_PROJECTED_SEGMENT = 5000;

/**
 * How far inside the distance a planar buffer's edges may dip between their
 * vertices, relative to the distance: that of a circle drawn from 97
 * vertices, as ArcGIS's buffers were, so a buffer keeps its accuracy and
 * its size.
 */
const PLANAR_SHORTFALL = 1 - Math.cos(Math.PI / 96);
// Projected coordinates are rounded to centimetres while buffering.
const PLANAR_PRECISION = 2;
// Lines are buffered in pieces of this many vertices, then put together. A
// long line buffered whole folds over itself at every bend once the
// distance is much longer than its segments, and untangling that costs far
// more than joining the pieces.
const PIECE_VERTICES = 24;
// Points are buffered this many at a time.
const POINT_BATCH = 64;

/** The rings' union, joined two by two so each join stays small. */
function unionAll(parts: PathsD[]): PathsD {
  let level = parts.filter((part) => part.length);
  while (level.length > 1) {
    const next: PathsD[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(
        i + 1 < level.length
          ? unionD(level[i], level[i + 1], FillRule.NonZero, PLANAR_PRECISION)
          : level[i],
      );
    }
    level = next;
  }
  return level[0] ?? [];
}

/**
 * The planar buffer of projected geometries: every point within `distance`
 * of them, its arcs within `tolerance` inside the distance.
 */
function planarBuffer(
  geometries: unionTypes.GeometryUnion[],
  distance: number,
  tolerance: number,
): PathsD {
  const toPath = (vertices: number[][]): PathD => vertices.map(([x, y]) => ({ x, y }));
  const offset = (paths: PathsD) =>
    inflatePathsD(paths, distance, JoinType.Round, EndType.Round, 2, PLANAR_PRECISION, tolerance);
  const parts: PathsD[] = [];
  let points: PathsD = [];
  const flushPoints = () => {
    if (points.length) parts.push(offset(points));
    points = [];
  };
  const addLine = (vertices: number[][]) => {
    if (vertices.length <= PIECE_VERTICES) {
      parts.push(offset([toPath(vertices)]));
      return;
    }
    // Consecutive pieces share a vertex, whose round ends make the join.
    for (let start = 0; start < vertices.length - 1; start += PIECE_VERTICES - 1) {
      parts.push(offset([toPath(vertices.slice(start, start + PIECE_VERTICES))]));
    }
  };
  for (const geometry of geometries) {
    if (geometry.type === "point") {
      points.push([{ x: geometry.x, y: geometry.y }]);
      if (points.length === POINT_BATCH) flushPoints();
    } else if (geometry.type === "multipoint") {
      for (const [x, y] of geometry.points) {
        points.push([{ x, y }]);
        if (points.length === POINT_BATCH) flushPoints();
      }
    } else if (geometry.type === "polyline") {
      for (const path of geometry.paths) addLine(path);
    } else if (geometry.type === "polygon") {
      // The area itself, then everything near its outline. ArcGIS runs
      // outer rings clockwise: reversed, they add up and holes cut out.
      parts.push(
        unionD(
          geometry.rings.map((ring) => toPath(ring).reverse()),
          FillRule.NonZero,
          PLANAR_PRECISION,
        ),
      );
      for (const ring of geometry.rings) addLine(ring);
    } else {
      throw new Error(`Can't buffer a ${geometry.type}`);
    }
  }
  flushPoints();
  return unionAll(parts);
}

/**
 * Buffers in an azimuthal equidistant projection on the WGS84 ellipsoid,
 * centred on `origin`, else on the geometry. A planar buffer there is
 * several times faster than a geodesic one, and as close to the true
 * distance: the projection keeps distances from its centre and stretches
 * others by no more than about ρ²/6R² at ρ from it. The planar buffer's own error is centred on the
 * distance by buffering half its shortfall farther. Returns undefined when
 * the two errors together could exceed `maxDeviation`, as when the geometry
 * spreads too far from the centre, to buffer geodesically instead.
 */
async function projectedBuffer(
  features: Feature[],
  geometries: unionTypes.GeometryUnion[],
  distance: number,
  maxDeviation: number,
  origin?: [number, number],
): Promise<unionTypes.GeometryUnion | undefined> {
  const [west, south, east, north] = turf.bbox(turf.featureCollection(features));
  if (east - west > 90) return undefined;
  const center = turf.point(origin ?? [(west + east) / 2, (south + north) / 2]);
  // Spherical distances, so with some slack, to the farthest point the
  // buffer can reach.
  const reach =
    Math.max(
      ...[
        [west, south],
        [west, north],
        [east, south],
        [east, north],
      ].map((corner) => turf.distance(center, corner, { units: "meters" })),
    ) *
      1.01 +
    distance;
  const stretch = (reach / MIN_EARTH_RADIUS) ** 2 / 6;
  const planarError = (distance * PLANAR_SHORTFALL) / 2;
  if (distance * stretch + planarError > maxDeviation) return undefined;

  await Promise.all([projectOperator.load(), geodeticDensifyOperator.load()]);
  const [longitude, latitude] = center.geometry.coordinates;
  const local = new SpatialReference({
    wkt:
      'PROJCS["Local_Azimuthal_Equidistant",GEOGCS["GCS_WGS_1984",' +
      'DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],' +
      'PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],' +
      'PROJECTION["Azimuthal_Equidistant"],PARAMETER["False_Easting",0.0],' +
      `PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",${longitude}],` +
      `PARAMETER["Latitude_Of_Origin",${latitude}],UNIT["Meter",1.0]]`,
  });
  const projected = projectOperator.executeMany(
    geometries.map((geometry) =>
      geometry.type === "point"
        ? geometry
        : (geodeticDensifyOperator.execute(geometry, MAX_PROJECTED_SEGMENT) ?? geometry),
    ),
    local,
  );
  const buffered = planarBuffer(projected, distance + planarError, 2 * planarError);
  // ArcGIS runs outer rings clockwise, Clipper counterclockwise.
  const rings = buffered.map((path) => {
    const ring = path.map(({ x, y }) => [x, y]);
    ring.push([...ring[0]]);
    return ring.reverse();
  });
  return projectOperator.execute(
    new Polygon({ rings, spatialReference: local }),
    SpatialReference.WGS84,
  );
}

async function geodesicBuffer(
  geometries: unionTypes.GeometryUnion[],
  distance: number,
  unit: units.LengthUnit,
  maxDeviation: number,
): Promise<unionTypes.GeometryUnion> {
  await geodesicBufferOperator.load();
  const [buffered] = geodesicBufferOperator.executeMany(
    geometries,
    Array(geometries.length).fill(distance),
    { union: true, unit, maxDeviation },
  );
  return buffered;
}

/** Pure geometry implementation: safe to import in a worker or a non-browser runtime. */
export async function calculateBuffer(request: BufferRequest): Promise<Feature<MultiPolygon>> {
  let features = request.geometry.features;
  let geometries = features.map((feature) =>
    geometryJsonUtils.fromJSON(geojsonToArcGIS(feature.geometry)),
  ) as unionTypes.GeometryUnion[];
  const unit = request.kind === "radius" ? request.unit : "miles";
  let distance: number;
  let maxDeviation: number;
  if (request.kind === "radius") {
    distance = request.distance;
    maxDeviation = request.maxDeviation ?? turf.convertLength(3, "feet", unit);
  } else {
    // Measured to every feature, so the seeker's distance stays exact.
    distance = await geodeticDistanceToPoint(geometries, request.lat, request.lng, unit);
    maxDeviation = bufferDeviation(distance, unit);
    if (request.within) {
      // Only features that come within the distance of the box can
      // add to the buffer inside it.
      const reaching = new Set(
        featuresReaching(
          features,
          request.within,
          turf.convertLength(distance, unit, "kilometers"),
        ),
      );
      geometries = geometries.filter((_, index) => reaching.has(index));
      features = features.filter((_, index) => reaching.has(index));
      if (!geometries.length) return turf.multiPolygon([]);
    }
  }
  const buffered =
    (await projectedBuffer(
      features,
      geometries,
      turf.convertLength(distance, unit, "meters"),
      turf.convertLength(maxDeviation, unit, "meters"),
      request.kind === "radius" ? request.origin : undefined,
    )) ?? (await geodesicBuffer(geometries, distance, unit, maxDeviation));
  if (buffered.type !== "polygon") {
    throw new Error("Buffer calculation did not return a polygon");
  }
  return turf.multiPolygon(ringsToMultiPolygon(buffered.rings));
}
