import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";
import { describe, expect, it } from "vitest";

import {
  type BufferRequest,
  calculateBuffer,
  calculateBufferMerge,
  calculateBufferPart,
} from "@/maps/geo-utils/bufferGeometry";
import { bufferShares } from "@/maps/geo-utils/bufferReach";
import { calculateClip } from "@/maps/geo-utils/clipGeometry";
import { KEPT_GEOMETRY_GONE } from "@/maps/geo-utils/keptGeometry";
import { polygonDifference } from "@/maps/geo-utils/polygonOps";
import { regionLines } from "@/maps/questions/operators/geometry";

const belgium = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/games/belgium-2026.game.json"), "utf8"),
);
const provinces = belgium.features.find((layer: { name: string }) => layer.name === "Province").data
  .features as Feature<Polygon | MultiPolygon>[];
const boundaries = turf.featureCollection(
  provinces.flatMap((region) => regionLines(region).features),
);

function shared(request: BufferRequest, parts: number) {
  return calculateBufferMerge({
    kind: "bufferMerge",
    parts: Array.from({ length: parts }, (_, part) =>
      calculateBufferPart({ kind: "bufferPart", request, part, parts }),
    ),
  });
}

/** The area in one buffer but not the other, in square meters. */
function apart(a: Feature<Polygon | MultiPolygon>, b: Feature<Polygon | MultiPolygon>) {
  const area = (from: typeof a, less: typeof b) => {
    const difference = polygonDifference([from, less]);
    return difference ? turf.area(difference) : 0;
  };
  return area(a, b) + area(b, a);
}

describe("buffers shared out between workers", () => {
  it("come out as the whole buffer, but for rounding where the shares meet", () => {
    const request: BufferRequest = {
      kind: "radius",
      geometry: boundaries,
      distance: 3,
      unit: "kilometers",
      maxDeviation: 1.5,
    };
    const whole = calculateBuffer(request);
    for (const parts of [2, 3]) {
      const merged = shared(request, parts);
      // Centimetre rounding along some thousands of kilometres of outline.
      expect(apart(whole, merged)).toBeLessThan(0.001 * turf.area(whole));
      expect(apart(whole, merged)).toBeLessThan(5000);
    }
  });

  it("are drawn whole by the first part when no local projection fits", () => {
    // 3 ft is too fine for a projected 50 km buffer, so it is geodesic.
    const request: BufferRequest = {
      kind: "radius",
      geometry: turf.featureCollection([turf.point([4.35, 50.85])]),
      distance: 50,
      unit: "kilometers",
    };
    const parts = [0, 1].map((part) =>
      calculateBufferPart({ kind: "bufferPart", request, part, parts: 2 }),
    );
    expect(parts[1]).toEqual({ empty: true });
    expect(calculateBufferMerge({ kind: "bufferMerge", parts })).toEqual(calculateBuffer(request));
  });

  it("are shared out by vertex count, up to the workers there are", () => {
    expect(bufferShares(boundaries, 4)).toBeGreaterThan(1);
    expect(bufferShares(boundaries, 1)).toBe(1);
    expect(bufferShares(turf.featureCollection([turf.point([4, 50])]), 4)).toBe(1);
  });
});

describe("kept buffers", () => {
  it("clip the map as the buffer itself does, until the worker lets them go", () => {
    const geometry = turf.featureCollection([turf.point([4.35, 50.85])]);
    const buffer = calculateBuffer({
      kind: "radius",
      geometry,
      distance: 5,
      unit: "kilometers",
      keep: "test:kept",
    });
    const mapData = turf.featureCollection([turf.bboxPolygon([4.3, 50.8, 4.5, 50.9])]);
    for (const within of [true, false]) {
      expect(calculateClip({ kind: "clip", mapData, kept: "test:kept", within })).toEqual(
        calculateClip({ kind: "clip", mapData, modifications: buffer, within }),
      );
    }
    expect(() => calculateClip({ kind: "clip", mapData, kept: "test:gone", within: true })).toThrow(
      KEPT_GEOMETRY_GONE,
    );
  });
});
