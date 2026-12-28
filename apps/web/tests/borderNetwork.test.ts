import { validateGameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";
import { describe, expect, it } from "vitest";

import { compileGameDefinition } from "@/game-definition/compile";
import { hidingZoneCircles } from "@/maps/geo-utils/hidingZones";
import { calculateFilterZoneIndexes } from "@/maps/geo-utils/zoneFilter";
import { borderNetwork } from "@/maps/questions/operators/geometry";
import { evaluateMeasuringOperator } from "@/maps/questions/operators/measuring";

import { apartPerMetre, fixture } from "./helpers/geoFixtures";

type Region = Feature<Polygon | MultiPolygon>;
const belgium = fixture("belgium-2026");
const GRAND_PLACE = turf.point([4.3525, 50.8467]);

describe("distance to a province boundary, on a layer marked noOverlaps", () => {
  it("keeps a border two regions share once", () => {
    const network = borderNetwork([turf.bboxPolygon([0, 0, 1, 1]), turf.bboxPolygon([1, 0, 2, 1])]);
    expect(network.geometry.coordinates.reduce((sum, path) => sum + path.length - 1, 0)).toBe(7);
  });

  const unmarked = structuredClone(belgium);
  for (const layer of unmarked.features!) delete layer.noOverlaps;
  const [marked, perRegion] = [compileGameDefinition(belgium), compileGameDefinition(unmarked)];
  const map = turf.featureCollection([
    turf.intersect(
      turf.featureCollection([
        belgium.map.playArea!.features[0] as Region,
        turf.bboxPolygon([4.0, 50.7, 4.65, 51.0]),
      ]),
    )!,
  ]);
  const circles = hidingZoneCircles(marked);
  const answer = async (compiled: typeof marked, seeker: object, hiderCloser: boolean) => {
    const result = await evaluateMeasuringOperator({
      evaluator: compiled.questionMap.get("measuring-province")!.evaluator,
      datasets: compiled.datasets,
      data: { lat: 0, lng: 0, ...seeker, hiderCloser },
      mapGeoData: map,
    });
    return turf.featureCollection(
      (result && "features" in result ? result.features : [result]).filter(Boolean) as Region[],
    );
  };

  it("is marked in the fixture", () => {
    expect(validateGameDefinition(belgium).valid).toBe(true);
    expect(belgium.features!.find((layer) => layer.name === "Province")!.noOverlaps).toBe(true);
  });

  it.each([
    ["Ninove, a kilometre from its border", { lat: 50.839463, lng: 4.026178 }, true],
    ["Leuven, inside a province", { lat: 50.8798, lng: 4.7005 }, false],
    ["Bordet, in Brussels", { lat: 50.877257, lng: 4.409532 }, false],
  ])(
    "matches measuring to each region's own boundary, from %s",
    async (_, seeker, grandPlaceFarther) => {
      for (const hiderCloser of [true, false]) {
        const network = await answer(marked, seeker, hiderCloser);
        const regions = await answer(perRegion, seeker, hiderCloser);
        expect(calculateFilterZoneIndexes(circles, [network])).toEqual(
          calculateFilterZoneIndexes(circles, [regions]),
        );
        expect(apartPerMetre(network.features[0], regions.features[0])).toBeLessThan(1);
        if (grandPlaceFarther)
          for (const result of [network, regions])
            expect(
              result.features.some((piece) => turf.booleanPointInPolygon(GRAND_PLACE, piece)),
            ).toBe(!hiderCloser);
      }
    },
    60_000,
  );
});
