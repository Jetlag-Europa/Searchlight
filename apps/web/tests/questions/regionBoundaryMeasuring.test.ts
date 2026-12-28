import { validateGameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, MultiPolygon, Point, Polygon } from "geojson";
import { beforeAll, describe, expect, it } from "vitest";

import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { hiderMode } from "@/lib/context";
import { hiderifyQuestion } from "@/maps";
import { distanceToGeometries } from "@/maps/geo-utils/geodesy";
import { evaluateMeasuringOperator } from "@/maps/questions/operators/measuring";
import { measuringQuestionSchema } from "@/maps/schema";

import { fixture } from "../helpers/geoFixtures";

type Region = Feature<Polygon | MultiPolygon>;
const belgium = fixture("belgium-2026");
// Measured region by region (layers not marked noOverlaps); the marked network
// path has its own test in borderNetwork.test.ts.
for (const layer of belgium.features ?? []) delete layer.noOverlaps;
const provinces = belgium.features!.find((layer) => layer.name === "Province")!.data
  .features as Region[];
const provinceBoundaries = provinces.map((province) =>
  turf.flatten(turf.polygonToLine(province)).features.map((f) => f.geometry),
);
const allBoundaries = provinceBoundaries.flat();

const AREA = turf.bboxPolygon([3.6, 50.15, 4.6, 50.55]);
const SEEKER = { lat: 50.36298, lng: 4.28467 };

/** Miles to a point's own province's boundary, or to the nearest one outside them all. */
const boundaryDistance = (point: Feature<Point>) => {
  const ownIndex = provinces.findIndex((province) => turf.booleanPointInPolygon(point, province));
  const lines = ownIndex >= 0 ? provinceBoundaries[ownIndex] : allBoundaries;
  return turf.convertLength(
    distanceToGeometries(lines, point.geometry.coordinates),
    "meters",
    "miles",
  );
};
const seekerDistance = boundaryDistance(turf.point([SEEKER.lng, SEEKER.lat]));
const inside = (point: Feature<Point>, area: FeatureCollection<Polygon | MultiPolygon>) =>
  area.features.some((feature) => turf.booleanPointInPolygon(point, feature));

describe("Belgium province boundary measuring", { timeout: 60_000 }, () => {
  let map: FeatureCollection<Polygon | MultiPolygon>;
  const masks: Record<string, FeatureCollection<Polygon | MultiPolygon>> = {};

  const answer = async (point: Feature<Point>) => {
    const [longitude, latitude] = point.geometry.coordinates;
    hiderMode.set({ latitude, longitude });
    const data = measuringQuestionSchema.parse({
      ...SEEKER,
      type: "measuring-province",
      drag: true,
    });
    await hiderifyQuestion({ id: "measuring", data } as never);
    return data.hiderCloser;
  };
  const mask = async (hiderCloser: boolean, mapGeoData = map) => {
    const compiled = compiledGameAtom.get()!;
    const result = await evaluateMeasuringOperator({
      evaluator: compiled.questionMap.get("measuring-province")!.evaluator,
      datasets: compiled.datasets,
      data: { ...SEEKER, hiderCloser },
      mapGeoData,
    });
    const pieces = (result as FeatureCollection).features ?? [result];
    return turf.featureCollection(pieces as Region[]);
  };

  beforeAll(async () => {
    const validation = validateGameDefinition(belgium);
    if (!validation.valid) throw new Error(JSON.stringify(validation.errors));
    setActiveGameDefinition(belgium);
    map = turf.featureCollection([
      turf.intersect(turf.featureCollection([belgium.map.playArea!.features[0] as Region, AREA]))!,
    ]);
    masks.closer = await mask(true);
    masks.farther = await mask(false);
  }, 60_000);

  it("eliminates the play area outside every province along the border when the hider is farther", async () => {
    const slivers = turf.difference(
      turf.featureCollection([
        map.features[0],
        ...provinces.filter((p) => turf.booleanIntersects(p, AREA)),
      ]),
    );
    const sliverPoints = turf
      .flatten(slivers!)
      .features.filter((piece) => turf.area(piece) > 1_000)
      .map((piece) => turf.pointOnFeature(piece))
      .filter(
        (point) =>
          turf.booleanPointInPolygon(point, map.features[0], { ignoreBoundary: true }) &&
          boundaryDistance(point) > 0.01,
      );
    expect(sliverPoints.length).toBeGreaterThan(10);
    for (const point of sliverPoints) {
      expect(boundaryDistance(point)).toBeLessThan(seekerDistance / 2);
      expect([inside(point, masks.farther), inside(point, masks.closer)]).toEqual([false, true]);
      expect(await answer(point)).toBe(true);
    }
  });

  it("eliminates exactly where the hider's answer says it cannot be", async () => {
    let checked = 0;
    const grid = turf.pointGrid(turf.bbox(AREA), 5, { units: "kilometers", mask: map.features[0] });
    for (const point of grid.features) {
      const distance = boundaryDistance(point);
      if (Math.abs(distance - seekerDistance) < 0.05) continue;
      const isCloser = distance < seekerDistance;
      expect(await answer(point)).toBe(isCloser);
      expect([inside(point, masks.closer), inside(point, masks.farther)]).toEqual([
        isCloser,
        !isCloser,
      ]);
      checked++;
    }
    expect(checked).toBeGreaterThan(80);
  });

  it("leaves no slivers along the seams between provinces", async () => {
    const pieces = turf.flatten(await mask(false, compiledGameAtom.get()!.playArea)).features;
    expect(
      pieces
        .filter((piece) => turf.area(piece) < 100_000)
        .map((p) => [turf.area(p), turf.centroid(p).geometry.coordinates]),
    ).toEqual([]);
    expect(pieces.length).toBeLessThan(20);
  });
});
