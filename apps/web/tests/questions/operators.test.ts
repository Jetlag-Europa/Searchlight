import { type GameDefinition, validateGameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type {
  BBox,
  Feature,
  FeatureCollection,
  LineString,
  MultiPolygon,
  Point,
  Polygon,
} from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as Voronoi from "@/maps/geo-utils/voronoi";

// Spy where both the main thread and the geometry worker's line partition
// import the tessellation from.
vi.mock("@/maps/geo-utils/voronoi", async (importActual) => {
  const actual = await importActual<typeof Voronoi>();
  return { ...actual, geoSpatialVoronoiSafe: vi.fn(actual.geoSpatialVoronoiSafe) };
});
vi.mock("@/maps/geo-utils", async (a) => (await import("../helpers/W4-turfGeo")).turfGeo(a));

import { compileGameDefinition } from "@/game-definition/compile";
import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { hiderMode, mapGeoJSON } from "@/lib/context";
import {
  adjustMapGeoDataForQuestion,
  computePerQuestionRegions,
  determinePlanningPolygon,
  hiderifyQuestion,
  standaloneRegion,
} from "@/maps";
import { arcBuffer, arcBufferToPoint, arcDistanceToPoint } from "@/maps/geo-utils";
import { lineSampleStep } from "@/maps/geo-utils/lineVoronoi";
import { geoSpatialVoronoiSafe } from "@/maps/geo-utils/voronoi";
import { sameResult } from "@/maps/mapResult";
import {
  determineMatchingGeometry,
  evaluateMatchingOperator,
} from "@/maps/questions/operators/matching";
import {
  determineMeasuringGeometry,
  evaluateMeasuringOperator,
} from "@/maps/questions/operators/measuring";
import {
  determineTentacleGeometry,
  evaluateTentacleOperator,
  featuresMatch,
  getFeatureCoordinates,
} from "@/maps/questions/operators/tentacle";
import { getLocationsForTentacleQuestion } from "@/maps/questions/tentacles";
import {
  matchingQuestionSchema,
  measuringQuestionSchema,
  tentacleQuestionSchema,
} from "@/maps/schema";

import { bufferSteps, fixture, game, xy } from "../helpers/W4-turfGeo";

type Areas = FeatureCollection<Polygon | MultiPolygon>;
const P = (lng: number, lat: number) => turf.point([lng, lat]);
const box = (bbox: BBox) => turf.featureCollection([turf.bboxPolygon(bbox)]);
const inline = (features: Feature[]) => ({
  data: { kind: "inline", features: turf.featureCollection(features) },
});
const by = (operator: string) =>
  ({ operator, source: { kind: "dataset", datasetId: "data" } }) as never;
/** Whether a result, of whatever shape, holds the point. */
const inside = (pt: number[] | Feature<Point>, result: unknown) => {
  const r = result as Feature<Polygon> | FeatureCollection<Polygon> | null | undefined;
  return !!r && ("features" in r ? r.features : [r]).some((f) => turf.booleanPointInPolygon(pt, f));
};

afterEach(() => {
  setActiveGameDefinition(null);
  hiderMode.set(false);
  mapGeoJSON.set(null);
  vi.restoreAllMocks();
});

describe("locations sharing an id (Paris's UGC cinemas)", () => {
  // Imported files may repeat ids: give every UGC the one the old data shared.
  const ugc = fixture("paris-2026")
    .features.find((f: { name?: string }) => f.name === "Cinema")
    .data.features.filter((f: Feature) => f.properties?.name === "UGC")
    .map((f: Feature) => ({ ...f, id: "ugc" })) as Feature<Point>[];
  const [seeker, hider] = ugc.map((c) => c.geometry.coordinates);

  it("are told apart by their coordinates when matching", async () => {
    expect(featuresMatch(ugc[0], ugc[1])).toBe(false);
    const result = await evaluateMatchingOperator({
      evaluator: by("nearest-feature-match"),
      datasets: inline(ugc),
      data: { lat: seeker[1], lng: seeker[0], same: false },
      mapGeoData: box([1.8, 48.5, 2.8, 49.1]),
    });
    expect(inside(hider, result)).toBe(true);
    expect(inside(seeker, result)).toBe(false);
  });

  it("each get their own tentacle cell", async () => {
    const { cells } = await determineTentacleGeometry({
      evaluator: by("inside-circle"),
      datasets: inline(ugc),
      data: { lat: seeker[1], lng: seeker[0], radius: 15, unit: "miles" },
    });
    const cell = cells.features.find((c) => featuresMatch(c.properties?.site, ugc[4]));
    expect(cell).toBeDefined();
    expect(featuresMatch(cell?.properties?.site, ugc[0])).toBe(false);
  });
});

describe("clustered consulates (South Limburg)", () => {
  const points = fixture("south-limburg-2026").features.find(
    (f: { data?: { features?: Feature[] } }) =>
      f.data?.features?.some((p) => p.id === "consulate-of-belgium"),
  ).data as FeatureCollection<Point>;
  const match = by("nearest-feature-match");

  it("each lie in their own cell, and every probe in its nearest one's", () => {
    const [west, south, east, north] = [5.5, 50.7, 6.0, 51.1];
    const safe = geoSpatialVoronoiSafe(points, [west, south, east, north]);
    expect(safe.features.length).toBe(points.features.length);
    const cellOf = (pt: Feature<Point>) =>
      safe.features.find((c) => turf.booleanPointInPolygon(pt, c))?.properties?.site?.id;
    for (const site of points.features) expect(cellOf(site)).toBe(site.id);
    let misclassified = 0;
    for (let i = 0.5; i < 80; i++)
      for (let j = 0.5; j < 80; j++) {
        const probe = P(west + ((east - west) * i) / 80, south + ((north - south) * j) / 80);
        if (cellOf(probe) !== turf.nearestPoint(probe, points).id) misclassified++;
      }
    expect(misclassified).toBe(0);
  });

  it("keep each seeker in their own consulate's region", async () => {
    const datasets = inline(points.features);
    for (const site of points.features) {
      const [lng, lat] = site.geometry.coordinates;
      const res = await determineMatchingGeometry({
        evaluator: match,
        datasets,
        data: { lat, lng },
      });
      expect(inside(site, res!.region)).toBe(true);
    }
  });

  it("are tessellated again, not taken from the cache, when the map widens", async () => {
    const datasets = inline(points.features);
    const [lng, lat] = points.features[0].geometry.coordinates;
    const build = vi.mocked(geoSpatialVoronoiSafe);
    build.mockClear();
    const covers = (domain: BBox, area: BBox) =>
      domain[0] <= area[0] && domain[1] <= area[1] && domain[2] >= area[2] && domain[3] >= area[3];
    for (const [call, area] of [
      [0, [5.6, 50.8, 5.8, 50.9]], // around Maastricht
      [1, [5.0, 50.0, 6.5, 51.5]],
    ] as const) {
      const res = await determineMatchingGeometry({
        evaluator: match,
        datasets,
        data: { lat, lng },
        mapGeoData: box([...area]),
      });
      expect(build).toHaveBeenCalledTimes(call + 1);
      expect(covers(build.mock.calls[call][1], [...area])).toBe(true);
      // The region comes from this build, not the cached narrow one.
      expect(build.mock.results[call].value.features).toContain(res!.region);
      if (call) {
        expect(build.mock.calls[1][1]).not.toEqual(build.mock.calls[0][1]);
        // Far off, nearest the seeker's consulate.
        expect(turf.nearestPoint(P(5.3, 50.5), points).id).toBe(points.features[0].id);
        expect(inside(P(5.3, 50.5), res!.region)).toBe(true);
      }
    }
  });
});

describe("distance to the containing region's boundary", () => {
  const square = (x: number, y = 0, size = 10) => turf.bboxPolygon([x, y, x + size, y + size]);
  const AB = inline([square(0), square(20)]);
  const measure = (
    datasets: Record<string, unknown>,
    [lng, lat]: number[],
    hiderCloser: boolean,
    map: Areas,
  ) =>
    evaluateMeasuringOperator({
      evaluator: by("distance-to-containing-region-boundary"),
      datasets,
      data: { lat, lng, hiderCloser },
      mapGeoData: map,
    });

  it.each([
    // In A, 1° from its boundary: B's edge is nearer than that, its middle
    // farther; points in neither are measured to the nearest boundary.
    [AB, [1, 5], xy(-0.5, 5, 20.5, 5), xy(-4, 5, 15, 5, 25, 5), box([-5, -5, 35, 15])],
    // In neither region, 2° from A.
    [AB, [12, 5], xy(11, 5, 20.5, 5), xy(15, 5, 25, 5), box([-5, -5, 35, 15])],
    // A point is measured in the first region holding it: [6, 5] and
    // [3, 3] in A (4° and 3° in), not the overlapping or nested ones.
    [
      inline([square(0), square(5), square(2, 2, 2)]),
      [1, 5],
      [],
      xy(6, 5, 3, 3),
      box([-5, -5, 20, 15]),
    ],
  ] as const)(
    "keeps each side of the seeker's distance (seeker at %#)",
    async (data, seeker, closer, farther, map) => {
      for (const hiderCloser of [true, false]) {
        const result = await measure(data, [...seeker], hiderCloser, map);
        for (const point of closer) expect(inside([...point], result)).toBe(hiderCloser);
        for (const point of farther) expect(inside([...point], result)).toBe(!hiderCloser);
      }
    },
  );

  it.each([
    ["a map clear of every region", [1, 5], box([50, 50, 60, 60]), [55, 55]],
    ["a seeker on a boundary", [0, 5], box([-5, -5, 35, 15]), [5, 5]],
  ])("with %s, eliminates all when closer and nothing when farther", async (_, seeker, map, pt) => {
    expect(await measure(AB, seeker, true, map)).toEqual(turf.featureCollection([]));
    expect(inside(pt, await measure(AB, seeker, false, map))).toBe(true);
  });

  it("does not reuse a target across maps sharing one bounding box", async () => {
    const outer = turf.bboxPolygon([-5, -5, 35, 15]);
    const withoutB = turf.polygon([
      outer.geometry.coordinates[0],
      turf.bboxPolygon([19, -1, 31, 11]).geometry.coordinates[0],
    ]);
    const datasets = inline([square(0), square(20)]);
    expect(
      inside([20.5, 5], await measure(datasets, [1, 5], true, turf.featureCollection([withoutB]))),
    ).toBe(false);
    expect(
      inside([20.5, 5], await measure(datasets, [1, 5], true, turf.featureCollection([outer]))),
    ).toBe(true);
  });

  it("reuses each region's buffer across repeated answers with over 32 regions", async () => {
    const regions = Array.from({ length: 40 }, (_, i) =>
      turf.bboxPolygon([i * 2, 0, i * 2 + 1.5, 10]),
    );
    const params = {
      evaluator: by("distance-to-containing-region-boundary"),
      datasets: inline(regions),
      data: { lat: 5, lng: 0.5, hiderCloser: true },
      mapGeoData: box([-5, -5, 100, 15]),
    };
    vi.mocked(arcBuffer).mockClear();
    expect(await evaluateMeasuringOperator(params)).toBeDefined();
    expect(arcBuffer).toHaveBeenCalledTimes(40);
    // Preview then answer, or the same answer again.
    await determineMeasuringGeometry(params);
    await evaluateMeasuringOperator(params);
    expect(arcBuffer).toHaveBeenCalledTimes(40);
    // A drag across 15 positions keeps working.
    for (let step = 1; step <= 15; step++)
      await evaluateMeasuringOperator({
        ...params,
        data: { ...params.data, lng: 0.5 + step * 0.01 },
      });
  }, 15_000);
});

describe("nearest-line matching", () => {
  const match = by("nearest-feature-match");
  const line = (...n: number[]) => turf.lineString(xy(...n));
  // 1 km, and 100 km about 570 m east of it.
  const short = line(5, 50, 5, 50.009);
  const long = line(5.008, 49.5, 5.008, 50.5);
  // Along the short line, between its samples.
  const between = [1, 2, 3, 4, 5].map((s) => [5.002, 50 + 0.0015 * s]);

  it.each([
    // The last near point is 40 km away, still nearer the short line.
    [
      [short, long],
      [5.003, 50.005],
      [[5.001, 50.004], ...between, [4.6, 50]],
      [[5.007, 50.004]],
      [4.5, 49.45, 5.5, 50.55],
    ],
    // 20 m apart.
    [
      [line(5, 50, 5, 50.01), line(5.00028, 50, 5.00028, 50.01)],
      [5.00007, 50.005],
      [],
      [[5.00021, 50.005]],
      [4.99, 49.99, 5.01, 50.02],
    ],
    // One line is nearest everywhere.
    [[line(5, 50, 5, 50.01)], [5.001, 50.005], [[4.6, 50]], [], [4.5, 49.5, 5.5, 50.5]],
  ] as [Feature<LineString>[], number[], number[][], number[][], BBox][])(
    "keeps the seeker's line's side and the other (%#)",
    async (lines, seeker, near, far, map) => {
      const datasets = inline(lines);
      const data = { lng: seeker[0], lat: seeker[1] };
      const own = await determineMatchingGeometry({ evaluator: match, datasets, data });
      expect(own?.sameInside).toBe(true);
      for (const pt of [seeker, ...near]) expect(inside(pt, own!.region)).toBe(true);
      for (const pt of far) expect(inside(pt, own!.region)).toBe(false);
      for (const same of [true, false]) {
        const mapGeoData = box(map);
        const result = await evaluateMatchingOperator({
          evaluator: match,
          datasets,
          data: { ...data, same },
          mapGeoData,
        });
        for (const pt of [seeker, ...near]) expect(inside(pt, result)).toBe(same);
        for (const pt of far) expect(inside(pt, result)).toBe(!same);
      }
    },
  );

  it.each([
    // 5 m apart, with staggered samples: the partition can't resolve them,
    // but the seeker's own answer must still be right.
    [
      [line(0, 0, 0.018, 0), line(0.00009, 0.000045, 0.01809, 0.000045)],
      Array.from({ length: 28 }, (_, i) => [
        0.00009 + (10 + (i >> 1) * 5) * 0.00018,
        (i % 2) * 0.000045,
      ]),
      box([-0.002, -0.002, 0.02, 0.002]),
    ],
    // 1 m apart, staggered by 2.5 m.
    [
      [line(0, 0, 0, 0.01), line(1 / 111320, 2.5 / 111320, 1 / 111320, 0.01 + 2.5 / 111320)],
      Array.from({ length: 20 }, (_, i) => [0, 0.001 + (i * 0.008) / 20]),
      null,
    ],
  ])(
    "puts a seeker between close lines in their own line's region (%#)",
    async (lines, seekers, map) => {
      const datasets = inline(lines);
      for (const [lng, lat] of seekers) {
        const params = { evaluator: match, datasets, mapGeoData: map };
        const own = await determineMatchingGeometry({ ...params, data: { lat, lng } });
        expect(inside([lng, lat], own!.region)).toBe(true);
        if (!map) continue;
        const data = { lat, lng, same: false };
        expect(inside([lng, lat], await evaluateMatchingOperator({ ...params, data }))).toBe(false);
      }
    },
    120_000,
  );
});

describe("line sample step", () => {
  const parts = (...lines: number[][]) =>
    lines.map((flat, featureOrdinal) => ({ featureOrdinal, line: turf.lineString(xy(...flat)) }));
  const apart = (metres: number) =>
    parts([0, 0, 0.05, 0], [0, metres / 111_195, 0.05, metres / 111_195]);

  it("ignores where lines cross or touch, and parts of one feature", () => {
    expect(lineSampleStep(parts([0, -0.05, 0, 0.05], [-0.05, 0, 0.05, 0]))).toBe(0.25);
    expect(lineSampleStep(parts([0, 0, 0.1, 0.001], [0, 0, 0.1, -0.001]))).toBe(0.25);
    expect(lineSampleStep(apart(5).map((part) => ({ ...part, featureOrdinal: 0 })))).toBe(0.25);
  });

  it("follows lines that run close without meeting, down to 25 m", () => {
    expect(lineSampleStep(apart(150))).toBeCloseTo(0.05, 3);
    expect(lineSampleStep(apart(5))).toBe(0.025);
  });

  it("spreads a bounded number of samples over long layers", () => {
    const meridians = parts(...Array.from({ length: 20 }, (_, i) => [i, -5, i, 5]));
    const length = meridians.reduce((sum, { line }) => sum + turf.length(line), 0);
    expect(lineSampleStep(meridians)).toBeCloseTo(length / 20_000, 6);
  });

  it("is built once per layer from radial lines, and answers every seeker from it", async () => {
    // The reviewer's reproduction: 8 lines meeting at one terminus.
    const center = [4.35, 50.85];
    const lines = Array.from({ length: 8 }, (_, index) => {
      const angle = (2 * Math.PI * index) / 8;
      const coordinates = Array.from({ length: 21 }, (_, k) => [
        center[0] + 0.01 * k * Math.cos(angle),
        center[1] + 0.01 * k * Math.sin(angle),
      ]);
      return turf.lineString(coordinates, { name: `Line ${index}` });
    });
    setActiveGameDefinition(
      game({
        id: "Radial lines",
        map: { center, playArea: box([4.1, 50.7, 4.6, 51.0]) },
        features: [
          { name: "Rail Line", enabledFor: ["matching"], data: turf.featureCollection(lines) },
        ],
      }),
    );
    vi.mocked(geoSpatialVoronoiSafe).mockClear();
    const compiled = compiledGameAtom.get()!;
    const evaluator = compiled.questionMap.get("matching-rail-line")!.evaluator;
    const playArea = compiled.playArea as Areas;
    const distances = (point: Feature<Point>) =>
      lines.map((l) => turf.pointToLineDistance(point, l));

    for (const [lng, lat] of xy(4.36, 50.86, 4.361, 50.86, 4.3, 50.9, 4.45, 50.8, 4.35, 50.851)) {
      const seeker = P(lng, lat);
      const own = distances(seeker).indexOf(Math.min(...distances(seeker)));
      const params = { evaluator, datasets: compiled.datasets, mapGeoData: playArea };
      const same = await determineMatchingGeometry({ ...params, data: { lat, lng } });
      expect(inside(seeker, same!.region)).toBe(true);
      const different = await evaluateMatchingOperator({
        ...params,
        data: { lat, lng, same: false },
      });
      expect(inside(seeker, different)).toBe(false);
      // Away from the bisectors the partition is exact.
      for (let x = 4.12; x < 4.6; x += 0.04)
        for (let y = 50.72; y < 51; y += 0.04) {
          const d = distances(P(x, y));
          const nearest = Math.min(...d);
          const otherGap = Math.min(...d.filter((_, i) => i !== own)) - d[own];
          if (d[own] - nearest > 0.3) expect(inside([x, y], same!.region)).toBe(false);
          else if (otherGap > 0.3) expect(inside([x, y], same!.region)).toBe(true);
        }
    }
    expect(geoSpatialVoronoiSafe).toHaveBeenCalledTimes(1);
    // About 22 km each at the 250 m maximum step, not the 3,000 samples per
    // line the crossing used to force.
    expect(vi.mocked(geoSpatialVoronoiSafe).mock.calls[0][0].features.length).toBeLessThan(800);
  });
});

describe("matching domains", () => {
  it("include the play area and sites, not just the viewport's bounds", async () => {
    setActiveGameDefinition(
      game({
        id: "matching-domain-test",
        map: {
          center: [5.05, 50.05],
          bounds: [5.0, 50.0, 5.1, 50.1],
          playArea: box([4.0, 49.0, 6.0, 51.0]),
        },
        features: [
          {
            name: "Sites",
            enabledFor: ["matching"],
            data: turf.featureCollection([
              turf.point([4.2, 49.2], { id: "s1" }),
              turf.point([5.8, 50.8], { id: "s2" }),
            ]),
          },
        ],
      }),
    );
    const compiled = compiledGameAtom.get()!;
    const geom = await determineMatchingGeometry({
      evaluator: compiled.questionMap.get("matching-sites")!.evaluator,
      datasets: compiled.datasets,
      data: { lat: 49.2, lng: 4.2 },
    });
    // Outside the viewport, inside the play area, near site 1.
    expect(inside([4.1, 49.1], geom!.region)).toBe(true);
  });

  it("cover a world-scale domain rather than the sites' bbox", () => {
    const pts = turf.featureCollection(
      [5.6, 5.7, 5.8].map((lng, i) => turf.point([lng, 50.8], {}, { id: `p${i}` })),
    );
    const world: BBox = [-180, -85, 180, 85];
    const res = geoSpatialVoronoiSafe(pts, world);
    expect(res.features).toHaveLength(3);
    const [w, s, e, n] = turf.bbox(res);
    expect(w <= -180 && s <= -85 && e >= 180 && n >= 85).toBe(true);
    // New York, London, Paris, Tokyo, Sydney: each in exactly one cell, its nearest site's.
    for (const [lng, lat] of xy(-170, 80, -74, 40, 0, 51.5, 2.3, 48.8, 139.7, 35.7, 151.2, -33.8)) {
      const containing = res.features.filter((f) => turf.booleanPointInPolygon([lng, lat], f));
      expect(containing.map((c) => c.properties?.site?.id)).toEqual([
        turf.nearestPoint([lng, lat], pts).id,
      ]);
    }
  });
});

describe("compiled planning and evaluation geometry", () => {
  const playArea = box([-0.08, -0.08, 0.08, 0.08]);
  const sites = [
    turf.point([-0.04, 0], { name: "West" }, { id: "west" }),
    turf.point([0.04, 0], { name: "East" }, { id: "east" }),
    turf.point([0, 0.04], { name: "North" }, { id: "north" }),
  ];
  const meridian = (lng: number) => xy(lng, -0.04, lng, 0.04);
  const rect = (bbox: BBox) => turf.bboxPolygon(bbox).geometry.coordinates;
  const definition = game({
    id: "compiled-geometry",
    map: { center: [0, 0], playArea },
    features: [
      {
        name: "Sites",
        enabledFor: ["matching", "measuring", "tentacle"],
        data: turf.featureCollection(sites),
      },
      {
        name: "Rails",
        enabledFor: ["matching", "measuring"],
        data: turf.featureCollection([
          turf.multiLineString([meridian(-0.02), meridian(0.02)]),
          turf.multiLineString([meridian(0)]),
        ]),
      },
      {
        name: "Districts",
        enabledFor: ["matching", "measuring"],
        data: turf.featureCollection([
          turf.multiPolygon([rect([-0.06, -0.04, -0.03, 0.04]), rect([0.03, -0.04, 0.06, 0.04])]),
          turf.multiPolygon([rect([-0.01, -0.04, 0.01, 0.04])]),
        ]),
      },
    ],
  });
  const validation = validateGameDefinition(definition);
  if (!validation.valid) throw new Error(JSON.stringify(validation.errors));

  const matching = (key: number, type: string, lng: number, extra = {}) => ({
    id: "matching" as const,
    key,
    data: matchingQuestionSchema.parse({ type, lat: 0, lng, drag: true, same: true, ...extra }),
  });
  const measuring = (key: number, type: string, lng: number, extra = {}) => ({
    id: "measuring" as const,
    key,
    data: measuringQuestionSchema.parse({ type, lat: 0, lng, drag: true, ...extra }),
  });
  const expectLineAt = (preview: unknown, position: number[]) => {
    expect(preview).toBeTruthy();
    const lines = turf.flatten(preview as FeatureCollection).features;
    expect(lines.every((feature) => feature.geometry.type === "LineString")).toBe(true);
    const distances = lines.map((line) =>
      turf.pointToLineDistance(position, line as Feature<LineString>, { method: "planar" }),
    );
    expect(Math.min(...distances)).toBeLessThan(0.02);
  };
  const expectSides = (result: unknown, kept: number[][], gone: number[][]) => {
    for (const pt of kept) expect(inside(pt, result)).toBe(true);
    for (const pt of gone) expect(inside(pt, result)).toBe(false);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    setActiveGameDefinition(structuredClone(definition));
  });

  it("previews point matching boundaries and reuses the tessellation across answers and maps", async () => {
    const question = matching(1, "matching-sites", -0.04);
    expectLineAt(await determinePlanningPolygon(question, true), [0, -0.02]);
    const [west, east] = sites.map((s) => s.geometry.coordinates);
    expectSides(await adjustMapGeoDataForQuestion(question, playArea), [west], [east]);
    question.data.same = false;
    expectSides(
      await adjustMapGeoDataForQuestion(question, box([-0.06, -0.03, 0.06, 0.03])),
      [east],
      [west],
    );
    expect(geoSpatialVoronoiSafe).toHaveBeenCalledTimes(1);
  });

  it("previews line matching, taking a MultiLineString's parts as one answer", async () => {
    const question = matching(2, "matching-rails", -0.019);
    expectLineAt(await determinePlanningPolygon(question, true), [-0.01, 0]);
    expectSides(await adjustMapGeoDataForQuestion(question, playArea), xy(-0.019, 0, 0.019, 0), [
      [0, 0],
    ]);
    expect(geoSpatialVoronoiSafe).toHaveBeenCalledTimes(1);
  });

  it("previews every part of a containing polygon; outside all regions is an answer too", async () => {
    const question = matching(3, "matching-districts", -0.04);
    const preview = await determinePlanningPolygon(question, true);
    expectLineAt(preview, [-0.03, 0]);
    expectLineAt(preview, [0.03, 0]);
    expectSides(await adjustMapGeoDataForQuestion(question, playArea), [[0.04, 0]], [[0, 0]]);
    question.data.lng = 0.07;
    expectSides(await adjustMapGeoDataForQuestion(question, playArea), [[0.07, 0]], [[0.04, 0]]);
    question.data.same = false;
    expectSides(await adjustMapGeoDataForQuestion(question, playArea), [[0.04, 0]], [[0.07, 0]]);
  });

  it.each([
    ["measuring-sites", -0.03, [-0.039, 0], [0, 0]],
    ["measuring-rails", -0.03, [0.021, 0], [-0.06, 0]],
    ["measuring-districts", -0.055, [-0.059, 0], [0, 0]],
  ])(
    "previews %s as the evaluated distance threshold, not a filled polygon",
    async (type, lng, close, far) => {
      const question = measuring(4, type, lng, { hiderCloser: true });
      expectLineAt(await determinePlanningPolygon(question, true), [lng, 0]);
      expectSides(await adjustMapGeoDataForQuestion(question, playArea), [close], [far]);
      question.data.hiderCloser = false;
      expectSides(await adjustMapGeoDataForQuestion(question, playArea), [far], [close]);
    },
  );

  it("previews tentacle partitions clipped to the radius and reuses them across answers", async () => {
    const data = { lat: 0, lng: 0, radius: 5, unit: "kilometers" as const };
    const asked = { ...data, locationType: "tentacle-sites", drag: true, location: sites[0] };
    const question = {
      id: "tentacles" as const,
      key: 5,
      data: tentacleQuestionSchema.parse(asked),
    };
    const preview = await determinePlanningPolygon(question, true);
    expectLineAt(preview, [0, -0.02]);
    turf.coordEach(preview as FeatureCollection, (c) =>
      expect(turf.distance([0, 0], c)).toBeLessThanOrEqual(5.001),
    );
    const compiled = compiledGameAtom.get()!;
    for (const location of [sites[0], sites[1]]) {
      const region = await evaluateTentacleOperator({
        evaluator: compiled.questionMap.get("tentacle-sites")!.evaluator,
        datasets: compiled.datasets,
        data: { ...data, location },
        mapGeoData: playArea,
      });
      const gone = [sites[2].geometry.coordinates, [-0.07, 0]];
      expectSides(region, [location.geometry.coordinates], gone);
    }
    expect(geoSpatialVoronoiSafe).toHaveBeenCalledTimes(1);
  });

  it("plans and evaluates measuring from one buffer, exact over the map, superseded per question", async () => {
    mapGeoJSON.set(playArea);
    const question = measuring(7, "measuring-rails", -0.03);
    await determinePlanningPolygon(question, true);
    await adjustMapGeoDataForQuestion(question, playArea);
    expect(arcBufferToPoint).toHaveBeenCalledTimes(1);
    const options = { within: [-0.1, -0.1, 0.1, 0.1], supersede: "question:7" };
    expect(vi.mocked(arcBufferToPoint).mock.calls[0][3]).toEqual(options);
  });

  it.each(["measuring-sites", "measuring-rails"])(
    "answers %s in hider mode by the geodetic distance the map is buffered by",
    async (type) => {
      const question = measuring(5, type, -0.03);
      // By Turf the hider, beside West and the rail at -0.02, is nearer
      // than the seeker; the answer must follow the geodetic distances.
      vi.mocked(arcDistanceToPoint).mockResolvedValueOnce(0.5).mockResolvedValueOnce(0.4);
      hiderMode.set({ latitude: 0, longitude: -0.0399 });
      await hiderifyQuestion(question);
      expect(question.data.hiderCloser).toBe(false);
      expect(vi.mocked(arcDistanceToPoint).mock.calls.map(([, lat, lng]) => [lat, lng])).toEqual(
        xy(0, -0.0399, 0, -0.03),
      );
    },
  );

  it("holds every question while no game definition is loaded", async () => {
    // The second, generic, was once answered live from OSM.
    const generic = {
      id: "matching" as const,
      key: 9,
      data: { type: "airport", lat: 0, lng: -0.04, drag: true, same: true },
    };
    setActiveGameDefinition(null);
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    hiderMode.set({ latitude: 0, longitude: 0.04 });
    for (const pending of [matching(8, "matching-sites", -0.04), generic] as never[]) {
      expect(await adjustMapGeoDataForQuestion(pending, playArea)).toBe(playArea);
      expect(await determinePlanningPolygon(pending, true)).toBeUndefined();
      await hiderifyQuestion(pending);
      expect((pending as typeof generic).data.same).toBe(true);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("draws no disabled question, and survives an answer eliminating the whole map", async () => {
    const question = matching(6, "matching-sites", -0.04, { enabled: false });
    expect(await computePerQuestionRegions([question], playArea, true)).toEqual([]);
    expect(await determinePlanningPolygon(question, true)).toBeUndefined();
    question.data.enabled = true;
    question.data.drag = false;
    const result = await standaloneRegion(question, box([0.035, -0.005, 0.045, 0.005]));
    expect(result).toEqual(turf.featureCollection([]));
  });
});

describe("tentacles from a compiled game", () => {
  const playArea = box([9.9, 53.5, 10.1, 53.6]) as Areas;
  // Two places share a name; a third is ~16 km from the seeker.
  const north = turf.point([10.0, 53.58], { name: "Twin Fountain" }, { id: "fountain-north" });
  const south = turf.point([10.0, 53.52], { name: "Twin Fountain" }, { id: "fountain-south" });
  const far = turf.point([10.0, 53.7], { name: "Far Fountain" }, { id: "fountain-far" });
  const hamburg = (id: string, name: string, places: Feature<Point>[]) =>
    game({
      id,
      map: { center: [10.0, 53.55], playArea },
      hidingZones: {
        radius: 500,
        unit: "meters",
        features: turf.featureCollection([turf.point([10.0, 53.55], { name: "Central Station" })]),
      },
      features: [{ name, enabledFor: ["tentacle"], data: turf.featureCollection(places) }],
    });
  const fountains = hamburg("hamburg-tentacles", "Fountains", [north, south, far]);
  // Compiled once, so answers share (and must not mix up) cached geometry.
  const compiledGames = new Map<GameDefinition, ReturnType<typeof compileGameDefinition>>();
  const answer = async (
    definition: GameDefinition,
    location: unknown,
    radius = 10,
    lat = 53.55,
  ) => {
    if (!compiledGames.has(definition))
      compiledGames.set(definition, compileGameDefinition(definition));
    const compiled = compiledGames.get(definition)!;
    return evaluateTentacleOperator({
      evaluator: compiled.questions.find((q) => q.family === "tentacle")!.evaluator,
      datasets: compiled.datasets,
      data: { lat, lng: 10.0, radius, unit: "kilometers", location: location as Feature<Point> },
      mapGeoData: playArea,
    });
  };

  it("lists the game's places within the radius, without OSM", async () => {
    setActiveGameDefinition(fountains);
    // Compiled once per definition.
    const compiled = compiledGameAtom.get();
    setActiveGameDefinition(null);
    setActiveGameDefinition(fountains);
    expect(compiledGameAtom.get()).toBe(compiled);
    const where = { lat: 53.55, lng: 10.0, radius: 10, unit: "kilometers" };
    const asked = { ...where, locationType: "tentacle-fountains", location: false, drag: true };
    const locations = await getLocationsForTentacleQuestion(asked as never);
    expect(locations.features.map((f) => f.id)).toEqual(["fountain-north", "fountain-south"]);
  });

  it("keeps the chosen place's cell, told from its namesake by id and coordinates", async () => {
    // Outside every circle: the circle is carved out.
    expect(inside([10.0, 53.55], await answer(fountains, false, 2))).toBe(false);
    const [byNorth, bySouth] = [await answer(fountains, north), await answer(fountains, south)];
    expect([inside(north, byNorth), inside(south, byNorth)]).toEqual([true, false]);
    expect([inside(north, bySouth), inside(south, bySouth)]).toEqual([false, true]);
    // A single place in the circle keeps the circle.
    expect(
      inside(north, await answer(hamburg("single", "Monuments", [north]), north, 1, 53.58)),
    ).toBe(true);
  });

  it("lists, keeps and answers a place just inside the radius, between circle vertices", async () => {
    // 99.7% of the radius, midway between two vertices of a coarse
    // 32-segment circle (which would leave it outside).
    const edge = turf.destination([10.0, 53.55], 4.985, 5.625, { units: "kilometers" });
    edge.id = "edge-fountain";
    edge.properties = { name: "Edge Fountain" };
    const edgeGame = hamburg("edge-tentacles", "Edge Fountains", [
      edge,
      turf.point([10.0, 53.53], { name: "Inner Fountain" }),
    ]);
    setActiveGameDefinition(edgeGame);
    bufferSteps.perQuarter = 90;
    try {
      const where = { lat: 53.55, lng: 10.0, radius: 5, unit: "kilometers" as const };
      const data = { ...where, locationType: "tentacle-edge-fountains", drag: true };
      const listed = await getLocationsForTentacleQuestion({ ...data, location: false } as never);
      expect(listed.features.map((f) => f.properties?.name)).toEqual([
        "Edge Fountain",
        "Inner Fountain",
      ]);
      expect(inside(edge, await answer(edgeGame, edge, 5))).toBe(true);
      const [longitude, latitude] = edge.geometry.coordinates;
      hiderMode.set({ latitude, longitude });
      const question = { id: "tentacles" as const, key: 1, data: { ...data, location: false } };
      await hiderifyQuestion(question as never);
      expect(question.data.location).toMatchObject({
        id: "edge-fountain",
        geometry: edge.geometry,
      });
    } finally {
      bufferSteps.perQuarter = 8;
    }
  });

  it("featuresMatch compares by id and exact coordinates, not names", () => {
    const at = (lng: number, name: string, id: string) => turf.point([lng, 53.5], { name }, { id });
    const p1 = at(10, "Same Name", "a");
    expect(featuresMatch(p1, at(10, "Different Name", "a"))).toBe(true);
    expect(featuresMatch(p1, at(10, "Same Name", "b"))).toBe(true);
    expect(featuresMatch(p1, at(10.5, "Same Name", "c"))).toBe(false);
    // A repeated id at other coordinates (Paris's UGC).
    expect(featuresMatch(p1, at(10.5, "Same Name", "a"))).toBe(false);
    expect(getFeatureCoordinates(p1)).toEqual([10.0, 53.5]);
  });
});

describe("per-question region cache", () => {
  const base = box([4, 51, 5, 52]);
  const asked = { lat: 51.5, radius: 10, unit: "kilometers", drag: false, collapsed: false };
  const radar = (key: number, lng: number, within: boolean, extra = {}): any => ({
    id: "radius",
    key,
    data: { ...asked, color: "black", lng, within, ...extra },
  });
  const regions = (questions: unknown[], map = base, isCurrent?: () => boolean) =>
    computePerQuestionRegions(questions as never, map, false, isCurrent);

  // Questions are answered only within a game; this one offers radars.
  beforeEach(() =>
    setActiveGameDefinition(
      game({
        id: "region-cache",
        radars: true,
        map: { center: [4.5, 51.5], playArea: turf.featureCollection([]) },
        hidingZones: { radius: 1, unit: "kilometers", features: turf.featureCollection([]) },
      }),
    ),
  );

  it("reuses unchanged questions' regions and re-evaluates edited ones, or all on a new map", async () => {
    const first = await regions([radar(1, 4.3, true), radar(2, 4.7, false)]);
    expect(first).toHaveLength(2);
    expect(first[0].region).not.toEqual(base);
    const edited = await regions([radar(1, 4.3, true), radar(2, 4.6, false)]);
    expect(edited[0].region).toBe(first[0].region);
    expect(edited[1].region).not.toBe(first[1].region);
    const [moved] = await regions([radar(1, 4.3, true)], structuredClone(base));
    expect(moved.region).not.toBe(first[0].region);
    expect(moved.region).toEqual(first[0].region);
  });

  it.each([
    ["name and collapsed state", { name: "Airport radar", collapsed: true }],
    ["lock state", { drag: true }],
    ["colour", { color: "red" }],
    ["answer colours", { colorA: "blue", colorB: "green" }],
  ])("keeps a question's region when only its %s changes", async (_, change) => {
    const [first] = await regions([radar(1, 4.3, true)]);
    const [second] = await regions([radar(1, 4.3, true, change)]);
    expect(second.region).toBe(first.region);
  });

  it("keeps the map for a teammate's list that renames, locks and recolours", async () => {
    const answered = await regions([radar(1, 4.3, true), radar(2, 4.7, false)]);
    const shown = { inputs: [], answered, mask: null, previewKey: "" };
    // Fresh objects, as after the session replaces the list.
    const same = await regions([
      radar(1, 4.3, true, { name: "Airport radar", drag: true }),
      radar(2, 4.7, false, { color: "red" }),
    ]);
    expect(sameResult(shown, same, "")).toBe(true);
    const changed = await regions([radar(1, 4.3, true), radar(2, 4.7, true)]);
    expect(sameResult(shown, changed, "")).toBe(false);
  });

  it("doesn't let an obsolete run drop the newer run's regions", async () => {
    // The newer run finishes first, then the obsolete one.
    const [newer] = await regions([radar(1, 4.5, true)]);
    await regions([radar(1, 4.4, true)], base, () => false);
    const [again] = await regions([radar(1, 4.5, true)]);
    expect(again.region).toBe(newer.region);
  });
});
