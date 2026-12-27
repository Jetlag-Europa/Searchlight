import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon, Position } from "geojson";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { calculateBuffer } from "@/maps/geo-utils/bufferGeometry";
import { bufferDeviation } from "@/maps/geo-utils/bufferReach";
import { lineDistanceKm } from "@/maps/geo-utils/lineDistance";
import { pack, unpack } from "@/maps/geo-utils/packGeometry";
import { mergeNeighbors, polygonDifference, polygonUnion } from "@/maps/geo-utils/polygonOps";
import { pointInArea } from "@/maps/geo-utils/ringRuns";

import { apartPerMetre, fixture } from "./helpers/geoFixtures";

// Each quicker way of doing something against the plain one.

let seed = 1;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const belgium = fixture("belgium-2026");

it("packs positions into typed arrays and back, whatever is around them", () => {
  const value = {
    kind: "clip",
    empty: [],
    names: ["a", null, undefined, true],
    bbox: [1, 2, 3, 4],
    mixed: [[1, 2], [3]],
    altitude: [[1, 2, 3]],
    regions: [turf.polygon([[[0, 0], [1, 0.1], [1, 1], [0, 0]]], { name: "x", n: 1.5 })], // prettier-ignore
  };
  const packed = structuredClone(pack(value)) as typeof value;
  expect(packed.regions[0].geometry.coordinates[0]).toBeInstanceOf(Float64Array);
  expect(unpack(packed)).toEqual(value);
});

it("measures to a line as Turf does", () => {
  const line = Array.from({ length: 60 }, (_, i) => [4 + i / 50, 51 + random() / 5]);
  for (let i = 0; i < 40; i++) {
    const point = [3.5 + 2 * random(), 50.7 + random()];
    const distance = turf.pointToLineDistance(point, turf.lineString(line));
    expect(lineDistanceKm(point, line)).toBe(distance);
    expect(lineDistanceKm(point, line, distance * 1.01)).toBe(distance);
    expect(lineDistanceKm(point, line, distance * 0.99)).not.toBeLessThan(distance);
  }
});

it("tells points in an area from those outside as Turf does, also on its border", () => {
  const area = belgium.map.playArea!.features[0].geometry as Polygon | MultiPolygon;
  const corners = turf.coordAll(area);
  const [west, south, east, north] = turf.bbox(area);
  for (let i = 0; i < 600; i++) {
    const at = Math.floor(random() * (corners.length - 1));
    const [a, b] = [corners[at], corners[at + 1]];
    const point: Position = [
      a,
      [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      [west + random() * (east - west), a[1]],
      [west + random() * (east - west), south + random() * (north - south)],
    ][i % 4];
    expect(pointInArea(point, area), String(point)).toBe(turf.booleanPointInPolygon(point, area));
  }
});

it("merges neighbours into the same area, holes included", () => {
  const cells: Feature<Polygon>[] = [];
  for (let x = 0; x < 12; x++) {
    for (let y = 0; y < 12; y++) {
      if (random() < 0.7)
        cells.push(turf.bboxPolygon([x / 10, y / 10, (x + 1) / 10, (y + 1) / 10]));
    }
  }
  const merged = mergeNeighbors(cells)!;
  const union = polygonUnion(cells)!;
  expect(polygonDifference([merged, union])).toBeNull();
  expect(polygonDifference([union, merged])).toBeNull();
});

describe("a buffer shared out over the worker pool", () => {
  let shares: typeof import("@/maps/geo-utils/bufferShares");
  let client: typeof import("@/maps/geo-utils/geometryClient");
  beforeAll(async () => {
    // Four workers; the tests' geometry runs on this thread.
    vi.stubGlobal("navigator", { hardwareConcurrency: 8 });
    vi.resetModules();
    client = await import("@/maps/geo-utils/geometryClient");
    shares = await import("@/maps/geo-utils/bufferShares");
  });
  afterAll(() => vi.unstubAllGlobals());

  const provinces = belgium.features!.find(({ name }) => name === "Province")!.data;
  const borders = turf.featureCollection(
    provinces.features.map((province) =>
      turf.multiLineString(
        (province.geometry.type === "Polygon"
          ? province.geometry.coordinates
          : (province.geometry as MultiPolygon).coordinates.flat()) as Position[][],
      ),
    ),
  );
  it("is the buffer one worker makes", async () => {
    const distance = 3;
    const maxDeviation = bufferDeviation(distance, "miles");
    const request = { kind: "radius", geometry: borders, distance, unit: "miles", maxDeviation };
    const shared = await shares.requestBuffer(request as never);
    expect(client.POOL_SIZE).toBe(4);
    expect(apartPerMetre(calculateBuffer(request as never), shared)).toBeLessThan(0.05);
  });

  it("measures the distance first, and is empty where nothing reaches the map", async () => {
    const nearest = { kind: "nearest", geometry: borders, lat: 50.85, lng: 4.35 } as const;
    const shared = await shares.requestBuffer(nearest);
    expect(apartPerMetre(calculateBuffer(nearest), shared)).toBeLessThan(0.05);
    const far = await shares.requestBuffer({ ...nearest, within: [20, 40, 21, 41] });
    expect(far.geometry.coordinates).toEqual([]);
  });

  it("goes around a line of one position too", async () => {
    const line = Array.from({ length: 1600 }, (_, i) => [4 + i / 1e5, 50]);
    const geometry = turf.featureCollection([turf.multiLineString([line, [[4.1, 50]]])]);
    const buffer = await shares.requestBuffer({ kind: "nearest", geometry, lat: 50.001, lng: 4.1 });
    expect(turf.booleanPointInPolygon([4.1, 50], buffer)).toBe(true);
  });
});
