import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { validateGameDefinition, type GameDefinition } from "@searchlight/shared";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import * as turf from "@turf/turf";
import type {
  Feature,
  FeatureCollection,
  LineString,
  MultiLineString,
  MultiPolygon,
  Point,
  Polygon,
  Position,
} from "geojson";
import * as GeoUtils from "@/maps/geo-utils";
import { evaluateMeasuringOperator } from "@/maps/questions/operators/measuring";
import { hiderMode, mapGeoJSON } from "@/lib/context";
import { setActiveGameDefinition, compiledGameAtom } from "@/game-definition/store";
import {
  resolveCompiledQuestion,
  hiderifyQuestion,
  determinePlanningPolygon,
  adjustMapGeoDataForQuestion,
  computePerQuestionRegions,
  matchingTarget,
  measuringDistance,
} from "@/maps";
import {
  matchingQuestionSchema,
  measuringQuestionSchema,
  tentacleQuestionSchema,
} from "@/maps/schema";
import { boundary, gridAgreement, sampleGrid } from "./questions/oracleCommon";

const rotterdamJson: unknown = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/games/rotterdam-2026-09.game.json"), "utf8"),
);
const rotterdamValidation = validateGameDefinition(rotterdamJson);
if (!rotterdamValidation.valid) throw new Error(JSON.stringify(rotterdamValidation.errors));
// The shared validator checks this imported fixture before it enters the runtime.
const rotterdamDefinition = rotterdamJson as GameDefinition;

/** Distance from a point to a line, polygon or point, as ArcGIS would measure it. */
const turfDistance = (origin: Feature<Point>, feature: Feature, units: turf.Units) => {
  const { geometry } = feature;
  if (geometry.type === "Point") return turf.distance(origin, geometry, { units });
  if (geometry.type !== "Polygon")
    return turf.pointToLineDistance(origin, geometry as LineString, { units });
  if (turf.booleanPointInPolygon(origin, geometry)) return 0;
  const lines = turf.flatten(turf.polygonToLine(geometry)).features;
  return Math.min(
    ...lines.map((line) => turf.pointToLineDistance(origin, line as never, { units })),
  );
};
const nearest = (features: FeatureCollection, lat: number, lng: number, units: turf.Units) => {
  let distance = Infinity;
  turf.flattenEach(features, (feature) => {
    distance = Math.min(distance, turfDistance(turf.point([lng, lat]), feature, units));
  });
  return distance;
};

// ArcGIS's geodesic operators need browser WASM.
vi.mock("@/maps/geo-utils", async (importActual) => ({
  ...(await importActual<typeof GeoUtils>()),
  arcBuffer: async (fc: FeatureCollection<Point>, radius: number, unit: turf.Units) =>
    turf.buffer(fc.features[0], radius, { units: unit }),
  arcDistanceToPoint: async (
    features: FeatureCollection,
    lat: number,
    lng: number,
    unit: turf.Units = "miles",
  ) => nearest(features, lat, lng, unit),
}));

const bbox = (west: number, south: number, east: number, north: number) =>
  turf.bboxPolygon([west, south, east, north]);
/** A line along a parallel. */
const line = (west: number, lat: number, east: number) => [
  [west, lat],
  [east, lat],
];
const playArea = turf.featureCollection([bbox(139.5, 35.5, 140, 36)]);
const multiFeatureGameDef = {
  id: "tokyo-features",
  name: "Tokyo Features",
  serverId: "home-games",
  map: { center: [139.75, 35.68], playArea },
  hidingZones: { radius: 400, unit: "meters", features: turf.featureCollection([]) },
  radars: [300, 500],
  thermometer: true,
  features: [
    {
      name: "Shrines",
      enabledFor: ["matching", "measuring", "tentacle"],
      data: turf.featureCollection([
        turf.point([139.7, 35.65], { name: "Meiji Shrine" }),
        turf.point([139.72, 35.66], { name: "Nezu Shrine" }),
      ]),
    },
    {
      name: "Duplicates",
      enabledFor: ["matching"],
      data: turf.featureCollection([
        turf.point([139.6, 35.65], { name: "Central Station" }, { id: "station-west" }),
        turf.point([139.8, 35.65], { name: "Central Station" }, { id: "station-east" }),
      ]),
    },
    {
      name: "Districts",
      enabledFor: ["matching", "measuring"],
      data: turf.featureCollection([
        turf.multiPolygon(
          [bbox(139.6, 35.6, 139.65, 35.65), bbox(139.66, 35.6, 139.7, 35.65)].map(
            (part) => part.geometry.coordinates,
          ),
          { name: "District Exclave" },
          { id: "district-exclave" },
        ),
      ]),
    },
    {
      name: "MultiLine Shore",
      enabledFor: ["measuring"],
      data: turf.featureCollection([
        turf.multiLineString([line(139.55, 35.55, 139.75), line(139.76, 35.55, 139.95)], {
          name: "Shore",
        }),
      ]),
    },
  ],
};

// Player-drawn questions, west and east of the play area's middle.
const west = turf.point([139.6, 35.65], { name: "West" });
const east = turf.point([139.9, 35.65], { name: "East" });
/** Whether each of these points, given as lng, lat, ..., is in a region. */
const inside = (region: unknown, ...lngLats: number[]) =>
  lngLats.flatMap((lng, i) =>
    i % 2
      ? []
      : turf
          .flatten(region as FeatureCollection<Polygon | MultiPolygon>)
          .features.some((part) => turf.booleanPointInPolygon([lng, lngLats[i + 1]], part)),
  );
const seeker = { lat: 35.65, lng: 139.62 };
const matching = (key: number, data: object) => ({
  id: "matching" as const,
  key,
  data: matchingQuestionSchema.parse({ ...seeker, ...data }),
});
const measuring = (key: number, data: object) => ({
  id: "measuring" as const,
  key,
  data: measuringQuestionSchema.parse({ ...seeker, ...data }),
});
const tentacles = (key: number, data: object) => ({
  id: "tentacles" as const,
  key,
  data: tentacleQuestionSchema.parse({ ...seeker, locationType: "custom", ...data }),
});
/** A question of the game's, its marker unlocked. */
const gameQuestion = (id: string, data: object): any => ({ id, data: { drag: true, ...data } });
/** Puts the hider at a point, answering `questions` from there. */
const hiderAt = async (latitude: number, longitude: number, ...questions: any[]) => {
  hiderMode.set({ latitude, longitude });
  for (const question of questions) await hiderifyQuestion(question);
};

describe("maps dispatch and hider regression suite", () => {
  beforeEach(() => setActiveGameDefinition(multiFeatureGameDef as any));
  afterEach(() => {
    hiderMode.set(false);
    mapGeoJSON.set(null);
    setActiveGameDefinition(null);
    vi.restoreAllMocks();
  });

  it("resolves only canonical identifiers in their declared family", () => {
    const compiled = compiledGameAtom.get()!;
    const resolved = (id: string, data: object) =>
      resolveCompiledQuestion({ id, data }, compiled)?.id;
    expect(resolved("measuring", { type: "measuring-shrines" })).toBe("measuring-shrines");
    expect(resolved("tentacles", { locationType: "tentacle-shrines" })).toBe("tentacle-shrines");
    expect(resolved("matching", { type: "matching-shrines" })).toBe("matching-shrines");
    for (const type of ["shrines", "Shrines", "matching-shrines", "milan-municipio"])
      expect(
        resolveCompiledQuestion({ id: "measuring", data: { type } }, compiled),
      ).toBeUndefined();
  });

  it("rejects unsupported game questions without fetching fallback data", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const question = {
      id: "matching",
      data: { type: "milan-municipio", lat: 35.65, lng: 139.7, same: true },
    };
    await expect(adjustMapGeoDataForQuestion(question, playArea)).rejects.toThrow("not supported");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("routes radius and thermometer to their handlers and planning under compiled game", async () => {
    hiderMode.set({ latitude: 35.65, longitude: 139.7 });
    const radius = { lat: 35.6501, lng: 139.7001, radius: 500, unit: "meters" };
    const radiusQ = gameQuestion("radius", radius);
    expect(await hiderifyQuestion(radiusQ)).toMatchObject({ id: "radius", data: { within: true } });
    expect(await determinePlanningPolygon(radiusQ, true)).toBeDefined();

    const thermoQ = gameQuestion("thermometer", {
      latA: 35.65,
      lngA: 139.7,
      latB: 35.67,
      lngB: 139.72,
    });
    expect(await hiderifyQuestion(thermoQ)).toMatchObject({
      id: "thermometer",
      data: { warmer: false },
    });
    expect(await determinePlanningPolygon(thermoQ, true)).toBeDefined();
    // At B, the hider is warmer: the half of the play area nearer B is left.
    await hiderAt(35.67, 139.72, thermoQ);
    expect(thermoQ.data.warmer).toBe(true);
    const warmer = await adjustMapGeoDataForQuestion(thermoQ, playArea);
    expect(inside(warmer, 139.72, 35.67, 139.7, 35.65)).toEqual([true, false]);
  });

  it("answers player-drawn custom questions with their own handlers", async () => {
    const points = { type: "custom-points", geo: [west, east], same: true, drag: true };
    const customPoints = matching(20, points);
    const matched = await adjustMapGeoDataForQuestion(customPoints, playArea);
    expect(inside(matched, 139.65, 35.7, 139.85, 35.7)).toEqual([true, false]);

    const zoneGeo = bbox(139.5, 35.5, 139.75, 36.0);
    const customZone = matching(21, { type: "custom-zone", geo: zoneGeo, same: false, drag: true });
    const zoned = await adjustMapGeoDataForQuestion(customZone, playArea);
    expect(inside(zoned, 139.6, 35.7, 139.9, 35.7)).toEqual([false, true]);

    const tentacleData = { places: [west, east], location: west, radius: 30, unit: "kilometers" };
    const customTentacle = tentacles(22, { ...tentacleData, drag: true });
    const tentacled = await adjustMapGeoDataForQuestion(customTentacle, playArea);
    expect(inside(tentacled, 139.58, 35.65, 139.85, 35.65)).toEqual([true, false]);

    // ArcGIS's geodesic buffer needs browser WASM: buffer the targets by the
    // seeker's distance to the nearest of their vertices.
    vi.spyOn(GeoUtils, "arcBufferToPoint").mockImplementation(async (features, lat, lng) => {
      let distance = Infinity;
      turf.featureEach(turf.explode(features), (vertex) => {
        distance = Math.min(distance, turf.distance([lng, lat], vertex));
      });
      return turf.buffer(features, distance)!.features[0] as Feature<Polygon | MultiPolygon>;
    });
    const geo = turf.featureCollection([west]);
    const measure = { type: "custom-measure", geo, hiderCloser: true, drag: true };
    const customMeasure = measuring(23, measure);
    const measured = await adjustMapGeoDataForQuestion(customMeasure, playArea);
    expect(inside(measured, 139.6, 35.655, 139.65, 35.65)).toEqual([true, false]);

    // Planning mode draws the unanswered questions' outlines.
    for (const question of [customZone, customTentacle]) {
      const outline = await determinePlanningPolygon(question, true);
      expect(turf.flatten(outline as never).features.length).toBeGreaterThan(0);
    }

    // The hider is nearest the other point; one still waiting for its
    // answer gets it too.
    mapGeoJSON.set(playArea);
    for (const same of [true, undefined]) {
      customPoints.data.same = same;
      await hiderAt(35.65, 139.95, customPoints);
      expect(customPoints.data.same).toBe(false);
    }
    // A locked one waits for a tap, and one with an answer keeps it.
    customPoints.data.drag = false;
    for (const same of [undefined, true]) {
      customPoints.data.same = same;
      await hiderifyQuestion(customPoints);
      expect(customPoints.data.same).toBe(same);
    }
  });

  it("leaves out a question waiting for its answer", async () => {
    const zone = matching(41, { type: "custom-zone", geo: bbox(139.5, 35.5, 139.75, 36.0) });
    expect(await computePerQuestionRegions([zone], playArea, false)).toEqual([]);
    zone.data.same = true;
    expect(await computePerQuestionRegions([zone], playArea, false)).toHaveLength(1);
  });

  it("eliminates nothing for custom questions with nothing drawn yet", async () => {
    // As Add Question creates them: no geometry at all.
    const blank = [
      matching(30, { type: "custom-zone" }),
      matching(31, { type: "custom-points" }),
      matching(32, { type: "custom-zone", geo: turf.featureCollection([]) }),
      measuring(33, { type: "custom-measure" }),
      tentacles(34, { places: [], location: west }),
    ];
    // Within the tentacle's radius: nothing to answer with.
    mapGeoJSON.set(playArea);
    hiderMode.set({ latitude: 35.66, longitude: 139.63 });
    for (const question of blank) {
      expect(await adjustMapGeoDataForQuestion(question, playArea)).toBe(playArea);
      if (question.id !== "tentacles")
        expect(await determinePlanningPolygon(question as never, true)).toBeFalsy();
      const before = JSON.stringify(question.data);
      await hiderifyQuestion(question as never);
      expect(JSON.stringify(question.data)).toBe(before);
    }

    // A blank custom tentacle, as "Add Tentacles" makes one, answered "Not
    // Within": it removes the seeker's circle.
    const notWithin = { places: [], radius: 10, unit: "kilometers", location: false };
    const blankTentacle = tentacles(35, notWithin);
    const region = await adjustMapGeoDataForQuestion(blankTentacle, playArea);
    expect(inside(region, 139.62, 35.65, 139.9, 35.9)).toEqual([false, true]);
    await hiderifyQuestion(blankTentacle);
    expect(blankTentacle.data.location).toBe(false);
  });

  const shrine = { lat: 35.65, lng: 139.7, locationType: "tentacle-shrines" };

  it("answers a game tentacle with the place in range, or false out of range", async () => {
    const tentacleQ = gameQuestion("tentacles", { ...shrine, radius: 15, unit: "miles" });
    await hiderAt(35.651, 139.701, tentacleQ);
    expect(tentacleQ.data.location).toMatchObject({ type: "Feature", geometry: { type: "Point" } });
    expect(tentacleQuestionSchema.safeParse(tentacleQ.data).success).toBe(true);

    await hiderAt(37.0, 141.0, tentacleQ);
    expect(tentacleQ.data.location).toBe(false);
    expect(tentacleQuestionSchema.safeParse(tentacleQ.data).success).toBe(true);
  });

  it("eliminates nothing for a game tentacle stored without a radius", async () => {
    // Older cards saved a cleared radius field as null.
    const question = gameQuestion("tentacles", { ...shrine, radius: null, location: false });
    expect(await adjustMapGeoDataForQuestion(question, playArea)).toEqual(playArea);
    expect(await determinePlanningPolygon(question, true)).toBeNull();
    await hiderAt(35.651, 139.701, question);
    expect(question.data.location).toBe(false);
  });

  it("matching hider compares point identity by coordinate/id, not duplicate display name", async () => {
    // The seeker at the west station.
    const matchingQ = gameQuestion("matching", {
      lat: 35.65,
      lng: 139.6,
      type: "matching-duplicates",
    });
    await hiderAt(35.65, 139.8, matchingQ); // At the east station
    expect(matchingQ.data.same).toBe(false);
    await hiderAt(35.6501, 139.6001, matchingQ);
    expect(matchingQ.data.same).toBe(true);
  });

  it("measuring boundary distances flatten MultiPolygon and MultiLineString without mutating datasets", async () => {
    const compiled = compiledGameAtom.get()!;
    const datasets = () =>
      JSON.stringify(
        ["measuring-districts", "measuring-multiline-shore"].map(
          (id) => compiled.datasets[compiled.questionMap.get(id)!.evaluator.source!.datasetId!],
        ),
      );
    const before = datasets();
    const exclaveQ = gameQuestion("measuring", {
      lat: 35.62,
      lng: 139.62,
      type: "measuring-districts",
    });
    await hiderAt(35.62, 139.68, exclaveQ);
    expect(exclaveQ.data.hiderCloser).toEqual(expect.any(Boolean));
    const shoreQ = gameQuestion("measuring", {
      lat: 35.6,
      lng: 139.65,
      type: "measuring-multiline-shore",
    });
    await hiderAt(35.56, 139.85, shoreQ);
    expect(shoreQ.data.hiderCloser).toBe(true);
    expect(datasets()).toBe(before);
  });

  const shrinesSeeker = { lat: 35.65, lng: 139.69 };

  it("measures the seeker's and hider's distances the answer compares", async () => {
    const m = (from: [number, number], to: [number, number]) => turf.distance(from, to) * 1000;
    const shrines = measuringQuestionSchema.parse({ type: "measuring-shrines", ...shrinesSeeker });
    const seekerDistance = await measuringDistance(shrines);
    expect(seekerDistance?.name).toBe("Meiji Shrine");
    expect(seekerDistance?.boundary).toBeUndefined();
    expect(seekerDistance?.meters).toBeCloseTo(m([139.69, 35.65], [139.7, 35.65]), 3);
    // Measured from another point, such as the hider's.
    const hider = await measuringDistance(shrines, 35.66, 139.73);
    expect(hider?.name).toBe("Nezu Shrine");
    expect(hider?.meters).toBeCloseTo(m([139.73, 35.66], [139.72, 35.66]), 3);

    const at = (type: string, lat: number, lng: number) =>
      measuringDistance(measuringQuestionSchema.parse({ type, lat, lng }));
    const shore = await at("measuring-multiline-shore", 35.6, 139.65);
    expect(shore?.name).toBe("Shore");
    expect(shore?.meters).toBeCloseTo(m([139.65, 35.6], [139.65, 35.55]), -2);
    // A region boundary is the seeker's own region's; outside every region,
    // the nearest region's.
    const district = await at("measuring-districts", 35.62, 139.64);
    expect(district).toMatchObject({ name: "District Exclave", boundary: true });
    expect(district?.meters).toBeCloseTo(m([139.64, 35.62], [139.65, 35.62]), -1);
    const outside = await at("measuring-districts", 35.62, 139.8);
    expect(outside).toMatchObject({ name: "District Exclave", boundary: true });
    expect(outside?.meters).toBeCloseTo(m([139.8, 35.62], [139.7, 35.62]), -2);
  });

  it("names the closest thing to a matching question's pin", () => {
    const at = (type: string, lat: number, lng: number, geo?: unknown[]) =>
      matchingQuestionSchema.parse({ type, lat, lng, geo });
    const shrines = at("matching-shrines", 35.65, 139.69);
    expect(matchingTarget(shrines)).toBe("Meiji Shrine");
    // From another point.
    expect(matchingTarget(shrines, 35.66, 139.73)).toBe("Nezu Shrine");
    const districts = at("matching-districts", 35.62, 139.64);
    expect(matchingTarget(districts)).toBe("District Exclave");
    // Outside every region: nothing to name.
    expect(matchingTarget(districts, 35.62, 139.8)).toBeUndefined();

    const custom = at("custom-points", 35.6, 139.62, [
      turf.point([139.6, 35.6], { name: "West" }),
      turf.point([139.9, 35.6]),
    ]);
    expect(matchingTarget(custom)).toBe("West");
    // The nearest point has no name.
    expect(matchingTarget(custom, 35.6, 139.88)).toBeUndefined();
    // Pasted points that aren't points are skipped.
    const pasted = at("custom-points", 35.6, 139.62, [
      null,
      { lat: 35.6, lng: 139.6 },
      turf.point([139.7, 35.6], { name: "East" }),
    ]);
    expect(matchingTarget(pasted)).toBe("East");

    // Nothing is named while the game loads.
    setActiveGameDefinition(null);
    expect(matchingTarget(shrines)).toBeUndefined();
  });

  it("measures custom measures to what is drawn, and nothing before", async () => {
    const custom = (geo?: FeatureCollection) =>
      measuringDistance(
        measuringQuestionSchema.parse({ type: "custom-measure", lat: 35.65, lng: 139.62, geo }),
      );
    const drawn = await custom(turf.featureCollection([turf.point([139.62, 35.66])]));
    expect(drawn?.name).toBeUndefined();
    expect(drawn?.meters).toBeCloseTo(turf.distance([139.62, 35.65], [139.62, 35.66]) * 1000, 3);
    // Inside a drawn area the distance is 0, and not named for a farther
    // point.
    const area = await custom(
      turf.featureCollection<Polygon | Point>([
        bbox(139.6, 35.6, 139.7, 35.7),
        turf.point([139.9, 35.9], { name: "Far point" }),
      ]),
    );
    expect(area?.meters).toBe(0);
    expect(area?.name).not.toBe("Far point");
    expect(await custom()).toBeUndefined();

    // Nothing is measured while the game loads.
    setActiveGameDefinition(null);
    const shrines = measuringQuestionSchema.parse({ type: "measuring-shrines", ...shrinesSeeker });
    expect(await measuringDistance(shrines)).toBeUndefined();
  });
});

describe("Rotterdam", () => {
  beforeEach(() => setActiveGameDefinition(rotterdamDefinition));
  afterEach(() => {
    hiderMode.set(false);
    setActiveGameDefinition(null);
    vi.restoreAllMocks();
  });

  it("loads every shipped hiding zone with decoded display names", () => {
    const stations = compiledGameAtom.get()!.hidingZones.stations!;
    // Upstream prose says 206, but its authoritative KML contains 155 points.
    expect(stations).toHaveLength(155);
    expect(stations.map((station) => station.name)).toContain("'s-Gravelandseweg");
    for (const station of stations) expect(station.radius).toEqual({ value: 300, unit: "meters" });
  });

  it("answers NS station matching and measuring independently of the hiding-zone stops", async () => {
    const seekerAt = { lat: 51.927, lng: 4.47, drag: true };
    const matchingQ = matching(0, { ...seekerAt, type: "matching-ns-station" });
    const measuringQ = measuring(1, { ...seekerAt, type: "measuring-ns-station" });
    // Both players' nearest NS station is Centraal; the hider is almost on it.
    await hiderAt(51.925157, 4.469329, matchingQ, measuringQ);
    expect([matchingQ.data.same, measuringQ.data.hiderCloser]).toEqual([true, true]);
    // A different nearest NS station can still be closer than the seeker's.
    await hiderAt(51.922035, 4.408743, matchingQ, measuringQ); // Schiedam Centrum
    expect([matchingQ.data.same, measuringQ.data.hiderCloser]).toEqual([false, true]);
    await hiderAt(51.925, 4.475, measuringQ);
    expect(measuringQ.data.hiderCloser).toBe(false);
  });

  it("filters by every municipality boundary, not only the seeker's municipality", async () => {
    const feature = (name: string) => rotterdamDefinition.features!.find((f) => f.name === name)!;
    const all = turf.flatten(
      feature("Municipality Boundary").data as FeatureCollection<MultiLineString>,
    );
    const seeker = turf.point([4.58, 51.93]); // Capelle aan den IJssel
    // A collapsed source arc yields NaN and silently poisons every distance.
    for (const line of all.features)
      expect(Number.isFinite(turf.pointToLineDistance(seeker, line))).toBe(true);
    const base = boundary(4.49, 51.88, 4.67, 51.98);
    // For speed, only the borders within 1.5 km of the area: the seeker is
    // about 1 km from one, so the others decide nothing in it.
    const near = turf.bboxPolygon(turf.bbox(turf.buffer(base, 1.5)!));
    const lines = all.features.filter((line) => turf.booleanIntersects(line, near));
    const coordinates = lines.map((line) => line.geometry.coordinates);
    setActiveGameDefinition({
      ...rotterdamDefinition,
      features: rotterdamDefinition.features!.map((f) =>
        f.name === "Municipality Boundary"
          ? { ...f, data: turf.featureCollection([turf.multiLineString(coordinates)]) as never }
          : f,
      ),
    });
    const distances = new Map<Feature<Point>, number>();
    const nearestDistance = (point: Feature<Point>) =>
      distances.get(point) ??
      distances
        .set(point, Math.min(...lines.map((line) => turf.pointToLineDistance(point, line))))
        .get(point)!;
    const seekerDistance = nearestDistance(seeker);
    const points = sampleGrid(base, 14);
    const capelle = (feature("Municipality").data as FeatureCollection<Polygon>).features.find(
      (municipality) => municipality.properties?.name === "Capelle aan den IJssel",
    )!;
    const ownBoundary = turf.polygonToLine(capelle) as Feature<LineString>;
    const ownDistance = turf.pointToLineDistance(seeker, ownBoundary);
    // This scenario must distinguish all-border and seeker-scoped filtering.
    const distinguishing = points.filter(
      (point) =>
        nearestDistance(point) <= seekerDistance !==
        turf.pointToLineDistance(point, ownBoundary) <= ownDistance,
    );
    expect(distinguishing.length).toBeGreaterThan(50);

    // ArcGIS geodesic buffers require browser WASM. Use actual segment
    // distances here, not distance to vertices (wrong for long border arcs).
    // Lines that continue one another are joined: fewer parts buffer faster.
    vi.spyOn(GeoUtils, "arcBufferToPoint").mockImplementation(async (features, lat, lng) => {
      const parts: Position[][] = [];
      const same = (a: Position, b: Position) => String(a) === String(b);
      turf.flattenEach(features, ({ geometry }) => {
        let line = (geometry as LineString).coordinates;
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (same(part.at(-1)!, line[0])) line = [...part, ...line.slice(1)];
          else if (same(part.at(-1)!, line.at(-1)!))
            line = [...part, ...line.slice(0, -1).reverse()];
          else if (same(part[0], line.at(-1)!)) line = [...line, ...part.slice(1)];
          else if (same(part[0], line[0])) line = [...line.slice(1).reverse(), ...part];
          else continue;
          parts.splice(i--, 1);
        }
        parts.push(line);
      });
      const distance = Math.min(
        ...parts.map((part) => turf.pointToLineDistance([lng, lat], turf.lineString(part))),
      );
      return turf.buffer(turf.multiLineString(parts), distance)!;
    });
    const compiled = compiledGameAtom.get()!;
    for (const hiderCloser of [true, false]) {
      const mask = await evaluateMeasuringOperator({
        evaluator: compiled.questionMap.get("measuring-municipality-boundary")!.evaluator,
        datasets: compiled.datasets,
        data: { lat: 51.93, lng: 4.58, hiderCloser },
        mapGeoData: turf.featureCollection([base]),
      });
      // The measuring operator returns polygonal GeoJSON even when its shared input type is broad.
      const region =
        mask && mask.type === "FeatureCollection"
          ? GeoUtils.safeUnion(mask as FeatureCollection<Polygon | MultiPolygon>)
          : (mask ?? null);
      const result = gridAgreement(region, points, (point) => {
        const distance = nearestDistance(point);
        if (Math.abs(distance - seekerDistance) <= seekerDistance * 0.08) return "ambiguous";
        return distance <= seekerDistance === hiderCloser ? "survives" : "eliminated";
      });
      expect(result.failures).toEqual([]);
      expect(result.survives).toBeGreaterThan(10);
      expect(result.eliminated).toBeGreaterThan(10);
    }
  }, 120_000);
});
