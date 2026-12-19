import * as turf from "@turf/turf";
import type { Evaluator } from "@searchlight/shared";
import type { FeatureCollection } from "geojson";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as GeoUtils from "@/maps/geo-utils";

const mockArcBufferToPoint = vi.fn();
vi.mock("@/maps/geo-utils", async (importActual) => ({
  ...(await importActual<typeof GeoUtils>()),
  arcBufferToPoint: (...args: unknown[]) => mockArcBufferToPoint(...args),
}));

import {
  determineMeasuringGeometry,
  evaluateMeasuringOperator,
} from "@/maps/questions/operators/measuring";

describe("evaluateMeasuringOperator", () => {
  const mapGeoData = turf.featureCollection([turf.bboxPolygon([0, 0, 10, 10])]);
  const buffer = turf.bboxPolygon([2, 2, 6, 6]);
  const evaluator: Evaluator = {
    operator: "nearest-feature-distance",
    source: { kind: "dataset", datasetId: "pois" },
  };
  /** Whether the result keeps [4, 4], inside the buffer, and [8, 8], outside it. */
  const probes = [turf.point([4, 4]), turf.point([8, 8])];
  const sides = (result: unknown) =>
    probes.map((pt) => turf.booleanPointInPolygon(pt, result as never));
  let datasets: { pois: { kind: string; features: FeatureCollection } };
  let params: Omit<Parameters<typeof evaluateMeasuringOperator>[0], "mapGeoData">;
  const answer = (hiderCloser?: boolean, map = mapGeoData) =>
    evaluateMeasuringOperator({
      ...params,
      data: { lat: 4, lng: 4, hiderCloser },
      mapGeoData: map,
    });

  beforeEach(() => {
    mockArcBufferToPoint.mockReset();
    datasets = { pois: { kind: "inline", features: turf.featureCollection([turf.point([4, 4])]) } };
    params = { evaluator, datasets, data: { lat: 4, lng: 4 } };
  });

  it.each([true, false])(
    "awaits the buffer and keeps the closer side if hiderCloser=%s",
    async (closer) => {
      mockArcBufferToPoint.mockImplementation(async () => {
        await Promise.resolve();
        return buffer;
      });
      expect(sides(await answer(closer))).toEqual([closer, !closer]);
      expect(mockArcBufferToPoint).toHaveBeenCalledTimes(1);
    },
  );

  it("propagates a rejected buffer and lets the same question retry", async () => {
    mockArcBufferToPoint.mockRejectedValue(new Error("Buffer calculation failed"));
    await expect(answer(true)).rejects.toThrow("Buffer calculation failed");
    mockArcBufferToPoint.mockResolvedValue(buffer);
    expect(sides(await answer(true))[0]).toBe(true);
    expect(mockArcBufferToPoint).toHaveBeenCalledTimes(2);
  });

  it("shares in-flight and finished geometry across planning, both answers and narrower maps", async () => {
    mockArcBufferToPoint.mockImplementation(async () => {
      await Promise.resolve();
      return buffer;
    });
    const [preview, closer, farther] = await Promise.all([
      determineMeasuringGeometry(params),
      answer(),
      answer(false, turf.featureCollection([turf.bboxPolygon([1, 1, 9, 9])])),
    ]);
    expect(sides(preview)[0]).toBe(true);
    expect(sides(closer)[0]).toBe(true);
    expect(sides(farther)).toEqual([false, true]);
    await answer();
    expect(mockArcBufferToPoint).toHaveBeenCalledTimes(1);
  });

  it("asks for a buffer exact over the map's rounded-out bbox, superseded by the question's next position", async () => {
    mockArcBufferToPoint.mockResolvedValue(buffer);
    await evaluateMeasuringOperator({
      ...params,
      mapGeoData: turf.featureCollection([turf.bboxPolygon([4.31, 50.82, 4.47, 50.91])]),
      requestKey: "question:3",
    });
    const [, lat, lng, { supersede, within }] = mockArcBufferToPoint.mock.calls[0];
    expect([lat, lng, supersede]).toEqual([4, 4, "question:3"]);
    for (const [i, value] of [4.3, 50.8, 4.5, 50.95].entries())
      expect(within[i]).toBeCloseTo(value, 9);
    expect(within[0]).toBeLessThanOrEqual(4.31);
    expect(within[3]).toBeGreaterThanOrEqual(50.91);
    // A wider map needs a buffer exact over more of it.
    await evaluateMeasuringOperator({ ...params, mapGeoData });
    expect(mockArcBufferToPoint).toHaveBeenCalledTimes(2);
    expect(mockArcBufferToPoint.mock.calls[1][3].within).toEqual([0, 0, 10, 10]);
  });

  it("takes an empty buffer as no feature within the seeker's distance of the map", async () => {
    mockArcBufferToPoint.mockResolvedValue(turf.multiPolygon([]));
    expect(await answer(true)).toEqual(turf.featureCollection([]));
    expect(await answer(false)).toBe(mapGeoData);
  });

  it("starts again when the position, the dataset's data or its identity changes", async () => {
    mockArcBufferToPoint.mockResolvedValue(buffer);
    await determineMeasuringGeometry(params);
    await determineMeasuringGeometry({ ...params, data: { lat: 4.1, lng: 4 } });
    datasets.pois.features = turf.featureCollection([turf.point([5, 5])]);
    await determineMeasuringGeometry(params);
    await determineMeasuringGeometry({ ...params, datasets: { ...datasets } });
    expect(mockArcBufferToPoint).toHaveBeenCalledTimes(4);
  });

  it("bounds the drag positions it keeps, keeping the most recent", async () => {
    mockArcBufferToPoint.mockResolvedValue(buffer);
    for (let position = 0; position < 100; position++)
      await determineMeasuringGeometry({ ...params, data: { lat: 4 + position / 1000, lng: 4 } });
    await determineMeasuringGeometry({ ...params, data: { lat: 4.099, lng: 4 } });
    expect(mockArcBufferToPoint).toHaveBeenCalledTimes(100);
    await determineMeasuringGeometry(params);
    expect(mockArcBufferToPoint).toHaveBeenCalledTimes(101);
  });
});
