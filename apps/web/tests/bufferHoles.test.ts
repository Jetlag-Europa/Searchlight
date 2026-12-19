import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { Feature, MultiPolygon, Polygon } from "geojson";
import { describe, expect, it } from "vitest";

import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { calculateBuffer } from "@/maps/geo-utils/bufferGeometry";
import { regionLines } from "@/maps/questions/operators/geometry";
import { evaluateMeasuringOperator } from "@/maps/questions/operators/measuring";

const belgium = JSON.parse(
  readFileSync(resolve(__dirname, "fixtures/games/belgium-2026.game.json"), "utf8"),
) as GameDefinition;
// The Grand-Place, some 4 km inside Brussels's boundary.
const GRAND_PLACE = turf.point([4.3525, 50.8467]);

describe("buffering a region with an enclave", () => {
  it("leaves the enclave's middle out", async () => {
    // Brussels is a hole in Flemish Brabant.
    const provinces = belgium.features!.find((layer) => layer.name === "Province")!.data as {
      features: Feature<Polygon | MultiPolygon>[];
    };
    const flemishBrabant = provinces.features.find(
      (feature) => feature.properties?.name === "Vlaams-Brabant",
    )!;
    const buffer = await calculateBuffer({
      kind: "radius",
      geometry: regionLines(flemishBrabant),
      distance: 1,
      unit: "kilometers",
      maxDeviation: 1,
    });
    expect(turf.booleanPointInPolygon(GRAND_PLACE, buffer)).toBe(false);
    // Half a kilometre in from the boundary, towards the Grand-Place.
    const boundary = (flemishBrabant.geometry as Polygon).coordinates[1];
    const nearEdge = turf.destination(boundary[0], 0.5, turf.bearing(boundary[0], GRAND_PLACE));
    expect(turf.booleanPointInPolygon(nearEdge, buffer)).toBe(true);
  }, 60_000);
});

describe("distance to a province boundary from inside Brussels", () => {
  // Measured region by region, as layers not marked noOverlaps are.
  const unmarked = structuredClone(belgium);
  for (const layer of unmarked.features!) delete layer.noOverlaps;

  const answer = async (hiderCloser: boolean) => {
    const validation = validateGameDefinition(unmarked);
    if (!validation.valid) {
      throw new Error(JSON.stringify(validation.errors));
    }
    setActiveGameDefinition(unmarked);
    const compiled = compiledGameAtom.get()!;
    // Brussels and its surroundings, to keep the buffers few.
    const map = turf.featureCollection([
      turf.intersect(
        turf.featureCollection([
          unmarked.map.playArea!.features[0] as Feature<Polygon | MultiPolygon>,
          turf.bboxPolygon([4.1, 50.75, 4.6, 50.95]),
        ]),
      )!,
    ]);
    // Ninove, about a kilometre from its province's boundary: the
    // Grand-Place is farther from every province boundary than that.
    const result = await evaluateMeasuringOperator({
      evaluator: compiled.questionMap.get("measuring-province")!.evaluator,
      datasets: compiled.datasets,
      data: { lat: 50.839463, lng: 4.026178, hiderCloser },
      mapGeoData: map,
    });
    const pieces = (result && "features" in result ? result.features : [result]).filter(
      Boolean,
    ) as Feature<Polygon | MultiPolygon>[];
    return pieces.some((piece) => turf.booleanPointInPolygon(GRAND_PLACE, piece));
  };

  it("keeps the middle of Brussels when the hider is farther", async () => {
    expect(await answer(false)).toBe(true);
  }, 120_000);

  it("rules out the middle of Brussels when the hider is closer", async () => {
    expect(await answer(true)).toBe(false);
  }, 120_000);
});
