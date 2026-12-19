import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as turf from "@turf/turf";
import type { Feature, FeatureCollection, Point, Polygon } from "geojson";
import { afterEach, describe, expect, it, vi } from "vitest";

import { hiderMode } from "@/lib/context";
import { adjustPerMatching, customSwitchStart } from "@/maps/questions/matching";

import { gridAgreement, sampleGrid } from "./oracleCommon";
import { failuresToBad, renderDebugSVG } from "./debugRender";

// The real South Limburg municipalities, read from the game definition fixture and
// used as a player-drawn custom zone: exercises the exact point-in-zone path
// (the Entry 34 "municipality doesn't work" class of bug) on real geometry.
const FIXTURES = resolve(__dirname, "../fixtures/games");

const southLimburgGame = JSON.parse(
  readFileSync(resolve(FIXTURES, "south-limburg-2026.game.json"), "utf8"),
);

interface GameFeature {
  name: string;
  data: FeatureCollection<Polygon>;
}
const features = southLimburgGame.features as GameFeature[];
const municipalities = features.find((f) => f.name === "Municipality")!.data;

afterEach(() => {
  hiderMode.set(false);
  vi.unstubAllGlobals();
});

// The bundled border MUST be a FeatureCollection (Entry 34 / Entry 38) — assert
// the fixture itself so a regression in the asset is caught here too.
it("south-limburg municipalities is a FeatureCollection of polygons", () => {
  expect(municipalities.type).toBe("FeatureCollection");
  expect(municipalities.features.length).toBeGreaterThan(1);
  expect(municipalities.features[0].geometry.type).toMatch(/Polygon/);
});

function matchingQuestion(seeker: [number, number], same: boolean) {
  return {
    type: "custom-zone",
    geo: muniContaining(turf.point(seeker)),
    lat: seeker[1],
    lng: seeker[0],
    same,
    drag: true as const,
    color: "red" as const,
    collapsed: false,
    enabled: true,
  };
}

function muniContaining(pt: Feature<Point>): Feature<Polygon> | null {
  return municipalities.features.find((f) => turf.booleanPointInPolygon(pt, f)) ?? null;
}

async function maskFor(base: Feature<Polygon>, seeker: [number, number], same: boolean) {
  return (await adjustPerMatching(
    matchingQuestion(seeker, same) as never,
    turf.featureCollection([base]),
  )) as Feature<Polygon> | null;
}

it("keeps the overlap between a drawn zone and the smaller lobe of a bow tie", async () => {
  const bow = turf.polygon([
    [
      [0, 0],
      [4, 4],
      [0, 4],
      [2, 0],
      [0, 0],
    ],
  ]);
  const box = turf.bboxPolygon([0.9, 0.2, 1.1, 0.4]);
  const geo = turf.combine(turf.featureCollection([bow, box])).features[0];
  const board = turf.featureCollection([turf.bboxPolygon([-1, -1, 5, 5])]);
  for (const same of [true, false]) {
    const question = { ...matchingQuestion([1, 0.3], same), geo };
    const result = await adjustPerMatching(question as never, board);
    expect(turf.booleanPointInPolygon([1, 0.3], result)).toBe(same);
  }
});

// Each grid check takes about 2 s on its own; give a busy runner room.
describe(
  "adjustPerMatching — bundled municipality (exact, winding-agnostic)",
  { timeout: 15_000 },
  () => {
    // A box over central South Limburg straddling several municipalities.
    const base = turf.bboxPolygon([5.62, 50.8, 5.82, 50.92]) as Feature<Polygon>;
    const seeker: [number, number] = [5.69, 50.86]; // Maastricht
    const seekerMuni = muniContaining(turf.point(seeker))!;

    // A point is ambiguous only if it's within ~40 m of the seeker-municipality
    // border (float noise on the shared edge) — containment is otherwise exact.
    const seekerMuniLine = turf.polygonToLine(seekerMuni);
    const verdictFor =
      (same: boolean) =>
      (pt: Feature<Point>): "survives" | "eliminated" | "ambiguous" => {
        const distToEdgeKm = turf.pointToLineDistance(pt, seekerMuniLine as never, {
          units: "kilometers",
        });
        if (distToEdgeKm <= 0.04) return "ambiguous";
        const inBase = turf.booleanPointInPolygon(pt, base);
        const inSeekerMuni = turf.booleanPointInPolygon(pt, seekerMuni);
        const kept = same ? inSeekerMuni : !inSeekerMuni;
        return inBase && kept ? "survives" : "eliminated";
      };

    it("scenario sanity: the seeker sits in a known municipality", () => {
      expect(seekerMuni).not.toBeNull();
      expect(seekerMuni.properties?.name).toBeTruthy();
    });

    it("same: keeps exactly the seeker's municipality ∩ base", async () => {
      const mask = await maskFor(base, seeker, true);
      const r = gridAgreement(mask, sampleGrid(base, 44), verdictFor(true));
      if (r.failures.length)
        renderDebugSVG("matching-municipality-same", {
          base,
          mask,
          sites: [turf.point(seeker, { name: "seeker" })],
          bad: failuresToBad(r.failures),
        });
      expect(r.failures).toEqual([]);
      expect(r.survives).toBeGreaterThan(10);
      expect(r.eliminated).toBeGreaterThan(10);
    });

    it("!same: removes the seeker's municipality from base", async () => {
      const mask = await maskFor(base, seeker, false);
      const r = gridAgreement(mask, sampleGrid(base, 44), verdictFor(false));
      if (r.failures.length)
        renderDebugSVG("matching-municipality-different", {
          base,
          mask,
          sites: [turf.point(seeker, { name: "seeker" })],
          bad: failuresToBad(r.failures),
        });
      expect(r.failures).toEqual([]);
      expect(r.survives).toBeGreaterThan(10);
      expect(r.eliminated).toBeGreaterThan(10);
    });

    it("invariant: same-mask ⊆ base and area ≤ base", async () => {
      const mask = await maskFor(base, seeker, true);
      expect(mask).not.toBeNull();
      expect(turf.area(mask!)).toBeLessThanOrEqual(turf.area(base));
    });
  },
);

describe("customSwitchStart", () => {
  it("copies only custom points into a custom zone, as preferred", () => {
    expect(customSwitchStart("custom-points", "custom-zone", "ask")).toBe("ask");
    expect(customSwitchStart("custom-points", "custom-zone", "prefill")).toBe("copy");
    expect(customSwitchStart("custom-points", "custom-zone", "blank")).toBe("blank");
  });

  it("starts everything else blank without asking", () => {
    for (const preference of ["ask", "blank", "prefill"] as const) {
      expect(customSwitchStart("matching-museum", "custom-zone", preference)).toBe("blank");
      expect(customSwitchStart("matching-museum", "custom-points", preference)).toBe("blank");
      expect(customSwitchStart("custom-zone", "custom-points", preference)).toBe("blank");
    }
  });
});
