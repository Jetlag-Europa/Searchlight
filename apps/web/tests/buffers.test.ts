import "./arcgisNode";

import * as geodesicBufferOperator from "@arcgis/core/geometry/operators/geodesicBufferOperator.js";
import * as geodeticDistanceOperator from "@arcgis/core/geometry/operators/geodeticDistanceOperator.js";
import Point from "@arcgis/core/geometry/Point.js";
import * as geometryJsonUtils from "@arcgis/core/geometry/support/jsonUtils.js";
import type * as unionTypes from "@arcgis/core/unionTypes.js";
import { arcgisToGeoJSON, geojsonToArcGIS } from "@terraformer/arcgis";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, Geometry, MultiPolygon, Polygon } from "geojson";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  compiledGameAtom,
  filterSupportedQuestions,
  setActiveGameDefinition,
} from "@/game-definition/store";
import { hiderMode, polyGeoJSON } from "@/lib/context";
import { computePerQuestionRegions, determinePlanningPolygon, hiderifyQuestion } from "@/maps";
import type * as GeoUtils from "@/maps/geo-utils";
import { calculateBuffer } from "@/maps/geo-utils/bufferGeometry";
import { bufferDeviation } from "@/maps/geo-utils/bufferReach";
import { calculateClip } from "@/maps/geo-utils/clipGeometry";
import { densifyDrawn, distanceToGeometries } from "@/maps/geo-utils/geodesy";
import { regionLines } from "@/maps/questions/operators/geometry";

import { apartPerMetre, fixture } from "./helpers/geoFixtures";

const FAILS_ONCE_RADIUS = 8;
const SUPERSEDED_RADIUS = 7;
const WORKER_FAILS_RADIUS = 9;
const GATED_RADIUS = 6;
let failOnce = false;
let gate: Promise<void> | undefined;
const buffered: unknown[] = [];
vi.mock("@/maps/geo-utils", async (importActual) => {
  const actual = await importActual<typeof GeoUtils>();
  return {
    ...actual,
    arcBuffer: async (...args: Parameters<typeof actual.arcBuffer>) => {
      buffered.push(args[1]);
      if (args[1] === GATED_RADIUS) await gate;
      if (args[1] === SUPERSEDED_RADIUS) throw new actual.SupersededError();
      if (args[1] === WORKER_FAILS_RADIUS) throw new actual.GeometryWorkerError();
      if (args[1] === FAILS_ONCE_RADIUS && failOnce) {
        failOnce = false;
        throw new Error("Geometry failed");
      }
      return actual.arcBuffer(...args);
    },
  };
});
const { GeometryWorkerError, SupersededError } = await import("@/maps/geo-utils");

type Region = Feature<Polygon | MultiPolygon>;
const belgium = fixture("belgium-2026");
const provinces = belgium.features!.find((layer) => layer.name === "Province")!.data
  .features as Region[];
const province = (name: string) => provinces.find((p) => p.properties?.name === name)!;
const GRAND_PLACE = turf.point([4.3525, 50.8467]);

afterEach(() => {
  setActiveGameDefinition(null);
  hiderMode.set(false);
});

describe("buffers below the centimetre grid's resolution", () => {
  const line = turf.lineString([
    [0, 0],
    [0.02, 0],
    [0.02, 0.02],
  ]);
  const geometry = turf.featureCollection([line]);

  it("leaves no area when the seeker stands on a bend, or for a 1 mm offset", () => {
    expect(
      calculateBuffer({ kind: "nearest", geometry, lat: 0, lng: 0.02 }).geometry.coordinates,
    ).toEqual([]);
    expect(
      calculateBuffer({ kind: "radius", geometry, distance: 1, unit: "millimeters" }).geometry
        .coordinates,
    ).toEqual([]);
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

  it("covers the world beyond the maximum geodesic distance, and keeps outside antipodal cap", () => {
    const world = radius(8, 47, 21000);
    expect(turf.booleanPointInPolygon([-172, -47], world)).toBe(true);
    expect(turf.booleanPointInPolygon([8, 47], world)).toBe(true);
    const cap = radius(0, 0, 12000);
    for (const lat of [-89, 0, 89]) expect(turf.booleanPointInPolygon([0, lat], cap)).toBe(true);
    expect(turf.booleanPointInPolygon([179, 0], cap)).toBe(false);
  });
});

describe("buffers built in a local projection", () => {
  const toArcGIS = (fc: FeatureCollection) =>
    fc.features.map((f) =>
      geometryJsonUtils.fromJSON(geojsonToArcGIS(f.geometry)),
    ) as unionTypes.GeometryUnion[];

  /**
   * Ring-by-ring worst distance stray from `meters` (vertices and edge midpoints).
   * Scans every sampled point with `distanceToGeometries` (verified against ArcGIS
   * to < 1 mm in `geodesy.test.ts`), then cross-checks the worst point with ArcGIS.
   */
  const worstStray = (buffer: Region, fc: FeatureCollection, meters: number) => {
    const rings =
      buffer.geometry.type === "Polygon"
        ? buffer.geometry.coordinates
        : buffer.geometry.coordinates.flat();
    const edges = rings.flatMap((ring) => ring.slice(1).map((end, i) => [ring[i], end]));
    const step = Math.max(1, Math.floor(edges.length / 150));
    const geoms = fc.features.map((f) => f.geometry);
    let worst = 0;
    let worstPt: [number, number] | undefined;
    for (let i = 0; i < edges.length; i += step) {
      const [start, end] = edges[i];
      for (const [lng, lat] of [start, [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2]]) {
        const stray = Math.abs(distanceToGeometries(geoms, [lng, lat]) - meters);
        if (stray > worst) {
          worst = stray;
          worstPt = [lng, lat];
        }
      }
    }
    if (worstPt) {
      const point = new Point({ longitude: worstPt[0], latitude: worstPt[1] });
      const arcDist = Math.min(
        ...toArcGIS(fc).map((t) => geodeticDistanceOperator.execute(t, point, { unit: "meters" })),
      );
      worst = Math.max(worst, Math.abs(arcDist - meters));
    }
    return worst;
  };

  const geodesicBuffer = (fc: FeatureCollection, miles: number) => {
    const geometries = toArcGIS(fc);
    const [buffered] = geodesicBufferOperator.executeMany(
      geometries,
      geometries.map(() => miles),
      { union: true, unit: "miles", maxDeviation: bufferDeviation(miles, "miles") },
    );
    return turf.feature(arcgisToGeoJSON(buffered as never)) as Region;
  };

  beforeAll(() => Promise.all([geodesicBufferOperator.load(), geodeticDistanceOperator.load()]));

  const lines = regionLines(province("Hainaut"));

  it.each([0.5, 6, 20])(
    "stay within the buffer tolerance of the true distance, at %d miles",
    (miles) => {
      const maxDeviation = bufferDeviation(miles, "miles");
      const meters = turf.convertLength(miles, "miles", "meters");
      const deviation = turf.convertLength(maxDeviation, "miles", "meters");
      const projected = calculateBuffer({
        kind: "radius",
        geometry: lines,
        distance: miles,
        unit: "miles",
        maxDeviation,
      });
      expect(worstStray(projected, lines, meters)).toBeLessThanOrEqual(deviation);
      expect(apartPerMetre(projected, geodesicBuffer(lines, miles))).toBeLessThan(deviation);
    },
    60_000,
  );

  it("buffers geometry spread over a continent geodesically", () => {
    const points = turf.featureCollection([turf.point([-9.14, 38.72]), turf.point([37.62, 55.75])]);
    const buffer = calculateBuffer({
      kind: "radius",
      geometry: points,
      distance: 10,
      unit: "kilometers",
    });
    const pieces = turf.flatten(buffer).features;
    expect(pieces).toHaveLength(2);
    for (const piece of pieces) expect(turf.area(piece) / (Math.PI * 1e8)).toBeCloseTo(1, 2);
    expect(worstStray(buffer, points, 10_000)).toBeLessThan(1);
  });

  const LISBON = [-9.14, 38.72];
  const MOSCOW = [37.62, 55.75];
  const ROME = [12.5, 41.9];
  const PARIS = [2.35, 48.86];
  const BERLIN = [13.4, 52.52];

  it.each([
    ["a line", 6, turf.featureCollection([turf.lineString(densifyDrawn([LISBON, MOSCOW], 2000))])],
    [
      "a polygon",
      3,
      turf.featureCollection([turf.polygon([densifyDrawn([LISBON, MOSCOW, ROME, LISBON], 2000)])]),
    ],
    ["a line", 200, turf.featureCollection([turf.lineString(densifyDrawn([PARIS, BERLIN], 1000))])],
  ])(
    "buffers %s spread over a continent in pieces, at %d miles",
    (_, miles, geometry) => {
      const maxDeviation = bufferDeviation(miles, "miles");
      const meters = turf.convertLength(miles, "miles", "meters");
      const deviation = turf.convertLength(maxDeviation, "miles", "meters");
      const buffer = calculateBuffer({
        kind: "radius",
        geometry,
        distance: miles,
        unit: "miles",
        maxDeviation,
      });
      expect(worstStray(buffer, geometry, meters)).toBeLessThanOrEqual(deviation);
      expect(apartPerMetre(buffer, geodesicBuffer(geometry, miles))).toBeLessThan(deviation);
    },
    120_000,
  );

  it("keeps a line too long a way off for any projection within 3 ft", () => {
    const line = turf.lineString(densifyDrawn([PARIS, [2.75, 48.86]], 664));
    const meters = turf.convertLength(75, "miles", "meters");
    const buffer = calculateBuffer({
      kind: "radius",
      geometry: turf.featureCollection([line]),
      distance: 75,
      unit: "miles",
    });
    const strays = buffer.geometry.coordinates
      .flat(2)
      .map((position) => distanceToGeometries([line.geometry], position) - meters);
    expect(Math.min(...strays)).toBeGreaterThan(-0.3048 * 3);
  });

  it("draws a distance to points within 0.007% of it, and keeps 5/30/80 km radii within 3 ft", () => {
    const airports = turf.featureCollection([
      turf.point([2.3794, 48.7262]),
      turf.point([2.5479, 49.0097]),
    ]);
    const meters = 17356;
    const buffer = calculateBuffer({
      kind: "radius",
      geometry: airports,
      distance: meters,
      unit: "meters",
      maxDeviation: bufferDeviation(meters, "meters"),
    });
    expect(worstStray(buffer, airports, meters)).toBeLessThan(1.3);

    const center = turf.featureCollection([turf.point([11.4, 45.8])]);
    for (const km of [5, 30, 80]) {
      const circle = calculateBuffer({
        kind: "radius",
        geometry: center,
        distance: km,
        unit: "kilometers",
      });
      expect(worstStray(circle, center, km * 1000)).toBeLessThan(0.3048 * 3);
    }
  });

  it("leaves an enclave's middle out", () => {
    const flemishBrabant = province("Vlaams-Brabant");
    const buffer = calculateBuffer({
      kind: "radius",
      geometry: regionLines(flemishBrabant),
      distance: 1,
      unit: "kilometers",
      maxDeviation: 1,
    });
    expect(turf.booleanPointInPolygon(GRAND_PLACE, buffer)).toBe(false);
    const [corner] = (flemishBrabant.geometry as Polygon).coordinates[1];
    const nearEdge = turf.destination(corner, 0.5, turf.bearing(corner, GRAND_PLACE));
    expect(turf.booleanPointInPolygon(nearEdge, buffer)).toBe(true);
  });
});

describe("a radar whose geometry is bad, and concurrent regions", () => {
  const stockholm = fixture("stockholm-2026");
  const load = () => {
    setActiveGameDefinition(structuredClone(stockholm));
    const { playArea } = compiledGameAtom.get()!;
    polyGeoJSON.set(playArea);
    return playArea;
  };
  const asked = {
    lat: 59.33,
    lng: 18.06,
    radius: 5,
    unit: "kilometers",
    within: true,
    drag: false,
  };
  const radar = (key: number, data = {}): any => ({
    id: "radius",
    key,
    data: { ...asked, ...data },
  });
  const area = turf.area;

  it.each([0, -1, null])(
    "(radius %s) eliminates nothing, as hider too, and has no outline",
    async (radius) => {
      const base = load();
      for (const hider of [false, { latitude: 59.33, longitude: 18.06 }] as const) {
        hiderMode.set(hider);
        const questions = filterSupportedQuestions(
          [radar(1), radar(2, { radius })],
          compiledGameAtom.get()!,
        ) as any[];
        expect(questions).toHaveLength(2);
        for (const question of questions) await hiderifyQuestion(question);
        const [other, bad] = await computePerQuestionRegions(questions, base, false);
        expect(area(other.region)).toBeLessThan(area(base) / 2);
        expect(area(bad.region)).toBeCloseTo(area(base), -3);
      }
      expect(
        await determinePlanningPolygon(radar(1, { radius, drag: true }), true),
      ).toBeUndefined();
    },
  );

  it("eliminates nothing when its geometry fails, uncached, so it's drawn once it works", async () => {
    const base = load();
    const questions = [radar(1, { radius: FAILS_ONCE_RADIUS })];
    failOnce = true;
    const [failed] = await computePerQuestionRegions(questions, base, false);
    expect(area(failed.region)).toBeCloseTo(area(base), -3);
    const [drawn] = await computePerQuestionRegions(questions, base, false);
    expect(area(drawn.region)).toBeLessThan(area(base) / 2);
  });

  it("still stops the refresh when superseded or the worker failed", async () => {
    const base = load();
    for (const [radius, error] of [
      [SUPERSEDED_RADIUS, SupersededError],
      [WORKER_FAILS_RADIUS, GeometryWorkerError],
    ] as const)
      await expect(
        computePerQuestionRegions([radar(1), radar(2, { radius })], base, false),
      ).rejects.toBeInstanceOf(error);
  });

  it("works out regions side by side in order, and once for duplicate questions", async () => {
    const base = load();
    let open!: () => void;
    gate = new Promise((resolve) => (open = resolve));
    buffered.length = 0;
    const questions = [radar(1, { radius: GATED_RADIUS }), radar(2), radar(3, { radius: 4 })];
    const pending = computePerQuestionRegions(questions, base, false);
    await vi.waitFor(() => expect(buffered).toEqual([GATED_RADIUS, 5, 4]));
    open();
    const regions = await pending;
    expect(regions.map(({ question }) => question.key)).toEqual([1, 2, 3]);
    expect(area(regions[0].region)).toBeGreaterThan(area(regions[1].region));
    expect(area(regions[1].region)).toBeGreaterThan(area(regions[2].region));

    buffered.length = 0;
    const dupes = await computePerQuestionRegions(
      [radar(1, { radius: 3 }), radar(2, { radius: 3 })],
      base,
      false,
    );
    expect(buffered).toEqual([3]);
    expect(dupes[0].region).toBe(dupes[1].region);
  });
});
