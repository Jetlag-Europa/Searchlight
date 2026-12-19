import "./arcgisNode";

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import * as turf from "@turf/turf";
import type { BBox } from "geojson";
import { expect, it, vi } from "vitest";

import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { hiderMode, mapGeoJSON, polyGeoJSON } from "@/lib/context";
import {
  computePerQuestionRegions,
  hiderifyQuestion,
  intersectRegions,
  standaloneRegion,
} from "@/maps";
import type * as GeoUtils from "@/maps/geo-utils";
import { calculateClip } from "@/maps/geo-utils/clipGeometry";
import { ringsToMultiPolygon } from "@/maps/geo-utils/polygonRings";
import { borderNetwork } from "@/maps/questions/operators/geometry";
import { questionSchema } from "@/maps/schema";

let clips = 0;
// Intersecting with this region takes longer.
let slowRegion: unknown;
vi.mock("@/maps/geo-utils", async (importActual) => {
  const actual = await importActual<typeof GeoUtils>();
  return {
    ...actual,
    requestGeometry: async (request: any, options: any) => {
      if (request.kind === "clip" && request.within) clips++;
      if (request.modifications === slowRegion)
        await new Promise((resolve) => setTimeout(resolve, 20));
      return (actual.requestGeometry as any)(request, options);
    },
  };
});
// To see what the zone filter tests a zone against.
vi.mock("@turf/turf", async (importActual) => {
  const actual = await importActual<typeof turf>();
  return { ...actual, booleanIntersects: vi.fn(actual.booleanIntersects) };
});
const { calculateFilterZoneIndexes, hidingZoneCircles } =
  await vi.importActual<typeof GeoUtils>("@/maps/geo-utils");

// A session on a real game, one question of each kind the game offers,
// answered from where a hider stands. For speed, only the game around the
// hider, its outlines simplified to about 200 m, and four of its datasets
// for matching only.
const stockholm = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/games/stockholm-2026.game.json"), "utf8"),
);
const box: BBox = [17.85, 59.2, 18.3, 59.45];
const trim = (data: any) =>
  turf.featureCollection(
    turf.simplify(data, { tolerance: 0.002 }).features.flatMap((feature: any) => {
      if (feature.geometry.type === "Point") return [feature];
      const clipped = turf.bboxClip(feature, box);
      return clipped.geometry.coordinates.length ? [clipped] : [];
    }),
  );
stockholm.map.playArea = trim(stockholm.map.playArea);
for (const feature of stockholm.features) {
  feature.data = trim(feature.data);
  if (/Golf|Hospital|2nd|3rd/.test(feature.name)) feature.enabledFor = ["matching"];
}
stockholm.hidingZones.features.features = stockholm.hidingZones.features.features.filter(
  (zone: any) => turf.booleanPointInPolygon(zone, turf.bboxPolygon(box)),
);
setActiveGameDefinition(stockholm);
const compiled = compiledGameAtom.get()!;
const base = compiled.playArea;
polyGeoJSON.set(base);
mapGeoJSON.set(base);
const HIDER = { latitude: 59.3326, longitude: 18.0649 };
const [west, south, east, north] = turf.bbox(base);

function session() {
  return compiled.questions.map(({ id, family }, index) => {
    const at = (step: number) => ({
      lat: south + ((north - south) * (2 + (step % 7))) / 10,
      lng: west + ((east - west) * (2 + (step % 5))) / 8,
    });
    const { lat, lng } = at(index);
    const data: Record<string, any> = {
      radius: { radius: 3 + index, unit: "kilometers" },
      thermometer: { latA: lat, lngA: lng, latB: at(index + 3).lat, lngB: at(index + 3).lng },
      tentacle: { radius: 4, unit: "kilometers", locationType: id },
      matching: { type: id },
      measuring: { type: id },
    };
    return questionSchema.parse({
      id: family === "tentacle" ? "tentacles" : family,
      key: index,
      data: { lat, lng, ...data[family] },
    });
  });
}

async function regionsOf(questions: ReturnType<typeof session>) {
  hiderMode.set(HIDER);
  for (const question of questions) await hiderifyQuestion(question);
  return computePerQuestionRegions(questions, base, false);
}

// What the map did before: every region intersected again, in order. Kept
// for each run of regions, so that no run is intersected twice.
const regionIds = new Map<unknown, number>();
const intersected = new Map<string, any>();
function fromScratch(regions: { region: any }[]) {
  let run = "";
  return regions.reduce((area, { region }) => {
    if (!regionIds.has(region)) regionIds.set(region, regionIds.size);
    run += `${regionIds.get(region)},`;
    if (!intersected.has(run)) {
      const clip =
        area && calculateClip({ kind: "clip", mapData: area, modifications: region, within: true });
      intersected.set(run, area ? turf.featureCollection(clip ? [clip] : []) : region);
    }
    return intersected.get(run);
  }, undefined);
}

function moved<T extends { data: any }>(question: T): T {
  const copy = structuredClone(question);
  if ("lat" in copy.data) copy.data.lat += 0.004;
  else copy.data.latA += 0.004;
  return copy;
}

it("intersects only from the first changed question on, with the same result", async () => {
  let questions = session();
  const count = questions.length;
  expect(count).toBeGreaterThan(8);
  const refresh = async () => {
    const regions = await regionsOf(questions);
    clips = 0;
    const area = await intersectRegions(regions);
    expect(area).toEqual(fromScratch(regions));
    // The hider's own spot always remains.
    expect(area?.features).toHaveLength(1);
    return clips;
  };
  expect(await refresh()).toBe(count - 1);
  // The same answers again, as after a rename or a hider's small move.
  expect(await refresh()).toBe(0);

  questions = [...questions.slice(0, -1), moved(questions[count - 1])];
  expect(await refresh()).toBe(1);

  questions = [...questions, moved(questions[2])];
  expect(await refresh()).toBe(1);

  questions = questions.map((question, index) =>
    index === count - 4 ? moved(question) : question,
  );
  expect(await refresh()).toBe(5);

  questions = questions.filter((_, index) => index !== 3);
  expect(await refresh()).toBe(count - 3);

  // A refresh that became obsolete midway leaves nothing behind.
  questions = [moved(questions[0]), ...questions.slice(1)];
  const regions = await regionsOf(questions);
  expect(await intersectRegions(regions, () => false)).toBeUndefined();
  expect(await refresh()).toBe(count - 1);

  expect(await intersectRegions([])).toBeUndefined();
}, 120_000);

it("keeps every region when the hider moves without changing an answer", async () => {
  const questions = session();
  const first = await regionsOf(questions);
  const answers = JSON.stringify(questions);
  hiderMode.set({ ...HIDER, latitude: HIDER.latitude + 0.0001 });
  for (const question of questions) await hiderifyQuestion(question);
  expect(JSON.stringify(questions)).toBe(answers);
  const again = await computePerQuestionRegions(questions, base, false);
  again.forEach(({ region }, index) => expect(region).toBe(first[index].region));
}, 120_000);

it("keeps two refreshes that overlap apart", async () => {
  const questions = session();
  const one = await regionsOf(questions);
  const other = await regionsOf([
    ...questions.slice(0, 3),
    moved(questions[3]),
    ...questions.slice(5),
  ]);
  await intersectRegions(one);
  // Both start from the same kept part, and the second finishes while the
  // first is still at its first intersection.
  slowRegion = one[4].region;
  const firstRegions = [...one.slice(0, 2), ...one.slice(4)];
  const [first, second] = await Promise.all([
    intersectRegions(firstRegions),
    intersectRegions(other),
  ]);
  slowRegion = undefined;
  expect(first).toEqual(fromScratch(firstRegions));
  expect(second).toEqual(fromScratch(other));
  // What they left behind is one refresh's work, not a mix of both.
  const next = [...other, one[4]];
  expect(await intersectRegions(next)).toEqual(fromScratch(next));
  expect(await intersectRegions(one)).toEqual(fromScratch(one));
}, 120_000);

it("finds the same surviving zones as testing each whole region", async () => {
  const regions = (await regionsOf(session())).map(({ region }) => region);
  for (const scale of [0.5, 1, 3]) {
    const circles = hidingZoneCircles(compiled, scale);
    // Region by region, so that no zone is decided by an earlier region.
    for (const region of regions) {
      const whole = circles.flatMap((circle, index) =>
        region.features.some((feature: any) => turf.booleanIntersects(circle, feature))
          ? [index]
          : [],
      );
      expect(calculateFilterZoneIndexes(circles, [region])).toEqual(whole);
    }
  }
}, 120_000);

// Last: the regions of the new answers replace those the tests above share.
it("gives the regions of the new answers when the hider moves far", async () => {
  const questions = session();
  await regionsOf(questions);
  const answers = JSON.stringify(questions);
  hiderMode.set({ latitude: 59.27, longitude: 17.9 });
  for (const question of questions) await hiderifyQuestion(question);
  expect(JSON.stringify(questions)).not.toBe(answers);
  const regions = await computePerQuestionRegions(questions, base, false);
  for (const { question, region } of regions)
    expect(region).toEqual(await standaloneRegion(question, base));
}, 120_000);

// The zone filter cuts a region to the zone's surroundings. These are the
// cases where the cut alone gave another answer than the whole region.
/** Coordinates given as lng, lat, lng, lat, .... */
const pairs = (...lngLats: number[]) =>
  lngLats.flatMap((lng, i) => (i % 2 ? [] : [[lng, lngLats[i + 1]]]));
const polygon = (...lngLats: number[]) => turf.polygon([pairs(...lngLats)]);

it("drops a zone of radius 0 that lies outside a region", () => {
  const region = turf.featureCollection([
    polygon(8.5, 47.125, 8.625, 47.25, 8.375, 47.375, 8.5, 47.75, 8, 48, 8.5, 47.125),
  ]);
  const zone = turf.circle([8.5, 47.5], 0, { steps: 32 });
  expect(turf.booleanIntersects(zone, region.features[0])).toBe(false);
  expect(calculateFilterZoneIndexes([zone], [region])).toEqual([]);
});

// Testing the whole of a detailed region took seconds per refresh.
it("tests a zone across a region's edge against only the part around it", () => {
  const region = turf.featureCollection([turf.circle([18, 59], 50, { steps: 4000 })]);
  // Its first vertex, the northernmost, is outside the region.
  const zone = turf.circle(turf.destination([18, 59], 50.2, 0), 0.4, { steps: 32 });
  vi.mocked(turf.booleanIntersects).mockClear();
  expect(calculateFilterZoneIndexes([zone], [region])).toEqual([0]);
  const [[, tested]] = vi.mocked(turf.booleanIntersects).mock.calls;
  expect(turf.coordAll(tested as never).length).toBeLessThan(100);
});

it("keeps a zone that shares an edge with a region", () => {
  const zone = polygon(18, 59, 18.001, 59, 18, 59.001, 18, 59);
  const region = turf.featureCollection([
    polygon(17.999, 59.002, 18.002, 58.999, 18.003, 59, 18, 59.003, 17.999, 59.002),
  ]);
  expect(turf.booleanIntersects(zone, region.features[0])).toBe(true);
  expect(calculateFilterZoneIndexes([zone], [region])).toEqual([0]);
});

it("decides a zone touching a region's edge as testing the whole region does", () => {
  let touching = 0;
  for (const centre of [
    [8, 50],
    [18.0649, 59.3326],
  ]) {
    const zone = turf.circle(centre, 0.4, { steps: 32 });
    const ring = zone.geometry.coordinates[0];
    for (let i = 0; i < 32; i++) {
      const [x, y] = ring[i];
      const before = ring[(i + 31) % 32];
      const after = ring[i + 1];
      // A region edge through this vertex: along the circle, and along
      // each of the zone's two edges that meet here.
      for (const [dx, dy] of [
        [after[0] - before[0], after[1] - before[1]],
        [after[0] - x, after[1] - y],
        [before[0] - x, before[1] - y],
      ]) {
        for (const length of [0.5, 2, 100, 10000]) {
          const a = [x - dx * length, y - dy * length];
          const b = [x + dx * length, y + dy * length];
          const c = [b[0] + dy * length, b[1] - dx * length];
          const d = [a[0] + dy * length, a[1] - dx * length];
          const feature = turf.polygon([[a, b, c, d, a]]);
          const whole = turf.booleanIntersects(zone, feature);
          if (!whole) touching++;
          expect(calculateFilterZoneIndexes([zone], [turf.featureCollection([feature])])).toEqual(
            whole ? [0] : [],
          );
        }
      }
    }
  }
  // Both answers occur, so the cases are on the edge.
  expect(touching).toBeGreaterThan(0);
  expect(touching).toBeLessThan(768);
});

it("drops a zone that only a hole outside the region's outline reaches", () => {
  const outline = turf.bboxPolygon([9, 51, 10, 52]).geometry.coordinates[0];
  const strayHole = turf.circle([8, 50], 0.02, { steps: 32 }).geometry.coordinates[0];
  const region = turf.featureCollection([turf.polygon([outline, strayHole])]);
  const zone = turf.circle([8, 50], 0.4, { steps: 32 });
  expect(calculateFilterZoneIndexes([zone], [region])).toEqual([]);
});

// Region shapes the trimmed session above no longer reaches.
it("lists a border two regions share once, from either side", () => {
  const borders = borderNetwork([turf.bboxPolygon([0, 0, 1, 1]), turf.bboxPolygon([1, 0, 2, 1])]);
  expect(borders.geometry.coordinates).toEqual([
    pairs(0, 0, 1, 0, 1, 1, 0, 1, 0, 0),
    pairs(1, 0, 2, 0, 2, 1, 1, 1),
  ]);
});

it("gives a buffer's hole to the outer ring it touches at a vertex", () => {
  // ArcGIS's rings: outer clockwise, holes counterclockwise.
  const outer = pairs(0, 0, 0, 4, 4, 4, 4, 0, 0, 0);
  const hole = pairs(4, 2, 2, 3, 2, 1, 4, 2);
  expect(ringsToMultiPolygon([outer, hole])).toEqual([[outer.reverse(), hole.reverse()]]);
});
