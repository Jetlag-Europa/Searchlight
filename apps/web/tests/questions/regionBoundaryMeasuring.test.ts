import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, LineString, MultiPolygon, Point, Polygon } from "geojson";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/maps/geo-utils", async (a) => (await import("../helpers/W4-turfGeo")).turfGeo(a));

import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { hiderMode } from "@/lib/context";
import { hiderifyQuestion } from "@/maps";
import { evaluateMeasuringOperator } from "@/maps/questions/operators/measuring";
import { measuringQuestionSchema } from "@/maps/schema";

import { fixture } from "../helpers/W4-turfGeo";

type Region = Feature<Polygon | MultiPolygon>;
const belgium = fixture("belgium-2026") as GameDefinition;
// Measured region by region, as layers not marked noOverlaps are; the
// network path for marked layers is tested with real buffers (borderNetwork.test.ts):
// Turf's run out of memory on it.
for (const layer of belgium.features ?? []) delete layer.noOverlaps;
const provinces = belgium.features!.find((layer) => layer.name === "Province")!.data
  .features as Region[];

// Hainaut along the French border, as reported: Belgium's play area follows
// the border more closely than its provinces do, leaving slivers in neither.
const AREA = turf.bboxPolygon([3.6, 50.15, 4.6, 50.55]);
const SEEKER = { lat: 50.36298, lng: 4.28467 };

/** Miles to a point's own province's boundary, or to the nearest one outside them all. */
const boundaryDistance = (point: Feature<Point>) => {
  const own = provinces.find((province) => turf.booleanPointInPolygon(point, province));
  let nearest = Infinity;
  for (const province of own ? [own] : provinces)
    turf.flattenEach(turf.polygonToLine(province), (line) => {
      const d = turf.pointToLineDistance(point, line as Feature<LineString>, { units: "miles" });
      nearest = Math.min(nearest, d);
    });
  return nearest;
};
const seekerDistance = boundaryDistance(turf.point([SEEKER.lng, SEEKER.lat]));
const inside = (point: Feature<Point>, area: FeatureCollection<Polygon | MultiPolygon>) =>
  area.features.some((feature) => turf.booleanPointInPolygon(point, feature));

describe("Belgium province boundary measuring", { timeout: 120_000 }, () => {
  let map: FeatureCollection<Polygon | MultiPolygon>;
  const masks: Record<string, FeatureCollection<Polygon | MultiPolygon>> = {};

  /** Whether hider mode answers "closer" for a hider at the point. */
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
  }, 120_000);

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
      // Off the edges, where clipping can leave a point in both masks or
      // neither: of the map, and of the provinces (their own seams are
      // hairline slivers).
      .filter(
        (point) =>
          turf.booleanPointInPolygon(point, map.features[0], { ignoreBoundary: true }) &&
          boundaryDistance(point) > 0.01,
      );
    expect(sliverPoints.length).toBeGreaterThan(10);
    for (const point of sliverPoints) {
      // Slivers hug the border, far nearer it than the seeker.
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
      // Turf's buffers are polygons, not exact curves.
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
    // What survives is the provinces' far interiors and the open sea: a
    // few large areas, no needles along the provinces' shared edges.
    const pieces = turf.flatten(await mask(false, compiledGameAtom.get()!.playArea)).features;
    expect(
      pieces
        .filter((piece) => turf.area(piece) < 100_000)
        .map((p) => [turf.area(p), turf.centroid(p).geometry.coordinates]),
    ).toEqual([]);
    expect(pieces.length).toBeLessThan(20);
  });
});
