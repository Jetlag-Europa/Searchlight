import "./arcgisNode";

import * as geodesicBufferOperator from "@arcgis/core/geometry/operators/geodesicBufferOperator.js";
import * as geodeticDistanceOperator from "@arcgis/core/geometry/operators/geodeticDistanceOperator.js";
import Point from "@arcgis/core/geometry/Point.js";
import * as geometryJsonUtils from "@arcgis/core/geometry/support/jsonUtils.js";
import type * as unionTypes from "@arcgis/core/unionTypes.js";
import type { GameDefinition } from "@searchlight/shared";
import { geojsonToArcGIS } from "@terraformer/arcgis";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Polygon, Position } from "geojson";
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
import { ringsToMultiPolygon } from "@/maps/geo-utils/polygonRings";
import { regionLines } from "@/maps/questions/operators/geometry";

import { apartPerMetre, fixture, xy } from "./helpers/W4-turfGeo";

// Radars of these radii stand in for geometry that fails in each way.
const FAILS_ONCE_RADIUS = 8;
const SUPERSEDED_RADIUS = 7;
const WORKER_FAILS_RADIUS = 9;
let failOnce = false;
vi.mock("@/maps/geo-utils", async (importActual) => {
  const actual = await importActual<typeof GeoUtils>();
  return {
    ...actual,
    arcBuffer: async (...args: Parameters<typeof actual.arcBuffer>) => {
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
// Only its provinces (borders thinned, shared vertices kept), play area and zones.
const belgium = fixture("belgium-2026") as GameDefinition;
const provinces = belgium.features!.find((layer) => layer.name === "Province")!.data
  .features as Region[];
const province = (name: string) => provinces.find((p) => p.properties?.name === name)!;
// The Grand-Place, some 4 km inside Brussels, a hole in Flemish Brabant.
const GRAND_PLACE = turf.point([4.3525, 50.8467]);

afterEach(() => {
  setActiveGameDefinition(null);
  hiderMode.set(false);
});

describe("ringsToMultiPolygon", () => {
  /** A square ring, clockwise as ArcGIS runs outer rings, or not. */
  const square = (size: number, clockwise: boolean): Position[] => {
    const ring = xy(-size, -size, -size, size, size, size, size, -size, -size, -size);
    return clockwise ? ring : ring.reverse();
  };

  it("gives each hole to the smallest outer ring around it, run the GeoJSON way", () => {
    // A band around a region (4, with hole 3) and around its enclave (2,
    // with hole 1), listed from the inside out.
    const polygons = ringsToMultiPolygon([1, 2, 3, 4].map((size) => square(size, size % 2 === 0)));
    expect(polygons.map((polygon) => polygon.length)).toEqual([2, 2]);
    for (const [i, x] of [0, 1.5, 2.5, 3.5].entries())
      expect(turf.booleanPointInPolygon([x, 0], turf.multiPolygon(polygons))).toBe(i % 2 === 1);
    const [[outer, hole]] = ringsToMultiPolygon([square(2, true), square(1, false)]);
    expect([turf.booleanClockwise(outer), turf.booleanClockwise(hole)]).toEqual([false, true]);
  });

  it("keeps a hole that touches its outer ring at a vertex", () => {
    const touching = xy(-2, -2, 1, 0, 0, 1, -2, -2);
    expect(ringsToMultiPolygon([square(2, true), touching]).map((p) => p.length)).toEqual([2]);
  });
});

describe("buffers built in a local projection", () => {
  const toArcGIS = (fc: FeatureCollection) =>
    fc.features.map((f) =>
      geometryJsonUtils.fromJSON(geojsonToArcGIS(f.geometry)),
    ) as unionTypes.GeometryUnion[];
  /** The farthest any point on the buffer's outline is from `meters`. */
  const worstStray = (buffer: Region, targets: unionTypes.GeometryUnion[], meters: number) => {
    const outline = turf.coordAll(buffer);
    const step = Math.max(1, Math.floor(outline.length / 150));
    let worst = 0;
    for (let i = 0; i + 1 < outline.length; i += step) {
      const [[x0, y0], [x1, y1]] = [outline[i], outline[i + 1]];
      // Vertices and the middles of edges, where chords fall short.
      for (const [longitude, latitude] of [outline[i], [(x0 + x1) / 2, (y0 + y1) / 2]]) {
        const point = new Point({ longitude, latitude });
        const distance = Math.min(
          ...targets.map((t) => geodeticDistanceOperator.execute(t, point, { unit: "meters" })),
        );
        worst = Math.max(worst, Math.abs(distance - meters));
      }
    }
    return worst;
  };

  beforeAll(() => Promise.all([geodesicBufferOperator.load(), geodeticDistanceOperator.load()]));

  it.each([0.5, 6, 20])(
    "stay within the buffer tolerance of the true distance, at %d miles",
    async (miles) => {
      const lines = regionLines(province("Hainaut"));
      const targets = toArcGIS(lines);
      const maxDeviation = bufferDeviation(miles, "miles");
      const deviation = turf.convertLength(maxDeviation, "miles", "meters");
      const projected = await calculateBuffer({
        kind: "radius",
        geometry: lines,
        distance: miles,
        unit: "miles",
        maxDeviation,
      });
      const options = { union: true, unit: "miles", maxDeviation } as const;
      const [geodesic] = geodesicBufferOperator.executeMany(
        targets,
        targets.map(() => miles),
        options,
      );
      const meters = turf.convertLength(miles, "miles", "meters");
      expect(worstStray(projected, targets, meters)).toBeLessThanOrEqual(deviation);
      // And they cover the same ground, to within that deviation along the outline.
      const geodesicArea = turf.multiPolygon(
        ringsToMultiPolygon((geodesic as __esri.Polygon).rings),
      );
      expect(apartPerMetre(projected, geodesicArea)).toBeLessThan(deviation);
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
    // Two 10 km circles, as the geodesic buffer draws them.
    for (const piece of pieces) expect(turf.area(piece) / (Math.PI * 1e8)).toBeCloseTo(1, 2);
    expect(worstStray(buffer, toArcGIS(points), 10_000)).toBeLessThan(1);
  }, 60_000);

  it("leave an enclave's middle out", async () => {
    const flemishBrabant = province("Vlaams-Brabant");
    const buffer = await calculateBuffer({
      kind: "radius",
      geometry: regionLines(flemishBrabant),
      distance: 1,
      unit: "kilometers",
      maxDeviation: 1,
    });
    expect(turf.booleanPointInPolygon(GRAND_PLACE, buffer)).toBe(false);
    // Half a kilometre in from Brussels's boundary, towards the Grand-Place.
    const [corner] = (flemishBrabant.geometry as Polygon).coordinates[1];
    const nearEdge = turf.destination(corner, 0.5, turf.bearing(corner, GRAND_PLACE));
    expect(turf.booleanPointInPolygon(nearEdge, buffer)).toBe(true);
  }, 60_000);
});

describe("a radar whose geometry is bad", () => {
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
});
