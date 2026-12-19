import type { GameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { FeatureCollection, MultiPolygon, Point, Polygon } from "geojson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { compileGameDefinition } from "@/game-definition/compile";
import {
  compiledGameAtom,
  filterSupportedQuestions,
  setActiveGameDefinition,
} from "@/game-definition/store";
import {
  displayHidingZones,
  perQuestionMapData,
  questionFinishedMapData,
  setDisabledStations,
  trainStations,
} from "@/lib/context";
import { applyGameDefinition, resetGameState } from "@/lib/games";
import { defaultQuestionLabel } from "@/lib/questionNames";
import { countZonesLeft, hidingZonesCalculated, zonesLeft } from "@/lib/zonesLeft";
import { zoneScaleAfter } from "@/lib/zoneSize";
import type { StationCircle } from "@/maps/api";
import { computePerQuestionRegions } from "@/maps";
import type * as GeoUtils from "@/maps/geo-utils";
import {
  calculateFilterZoneIndexes,
  hidingZoneCircles,
  hidingZoneLayer,
  sameZones,
  survivingHidingZones,
  type ZoneDisplayStyle,
} from "@/maps/geo-utils";
import { requestGeometry } from "@/maps/geo-utils/geometryClient";
import { questionSchema } from "@/maps/schema";

// The geodesic buffer needs ArcGIS, which doesn't load under Node.
vi.mock("@/maps/geo-utils", async (importActual) => ({
  ...(await importActual<typeof GeoUtils>()),
  arcBuffer: async (fc: FeatureCollection<Point>, radius: number, unit: turf.Units) =>
    turf.buffer(fc.features[0], radius, { units: unit }),
}));

const district: Polygon = turf.bboxPolygon([10.2, 50.2, 10.4, 50.4]).geometry;
const station = (id: string, coordinates: number[], properties: object = {}) => ({
  type: "Feature",
  id,
  geometry: { type: "Point", coordinates },
  properties: { name: id, ...properties },
});
/** A game of these hiding zones. */
const gameOf = (hidingZones: object, map: object = {}) =>
  ({
    id: "zones",
    name: "Zones",
    serverId: "home-games",
    map: { center: [10, 50], playArea: turf.featureCollection([]), ...map },
    hidingZones: { radius: 500, unit: "meters", ...hidingZones },
  }) as unknown as GameDefinition;
const game = gameOf({
  tierOverrides: { tram: 300 },
  features: turf.featureCollection([
    station("central", [10, 50], { name: "Central", tier: "tram" }),
    { type: "Feature", id: "district", geometry: district, properties: { name: "District" } },
  ] as never),
});
/** A circular zone's radius in metres: its centre to its first vertex. */
const radiusOf = (zone: StationCircle, units: turf.Units = "meters") =>
  turf.distance(zone.properties, (zone.geometry as Polygon).coordinates[0][0], { units });
const keepAll = (circles: unknown[]) => circles.map((_, i) => i);

afterEach(() => vi.restoreAllMocks());

describe("a game's zones", () => {
  it("are drawn from its definition alone", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const compiled = compileGameDefinition(game);
    const [central, polygon] = hidingZoneCircles(compiled);

    // A station's zone is a circle of its tier's radius around it.
    expect(central.properties.properties).toEqual({ id: "central", name: "Central", tier: "tram" });
    expect(radiusOf(central)).toBeCloseTo(300, 0);
    // A polygon zone is its own area, marked by a point inside it.
    expect(polygon.geometry).toEqual(district);
    expect(polygon.properties.properties).toEqual({ id: "district", name: "District" });
    expect(turf.booleanPointInPolygon(polygon.properties, district)).toBe(true);
    // Without explicit bounds, the map frames the polygon zone too.
    expect(compiled.bounds[2]).toBeGreaterThanOrEqual(10.4);
    expect(compiled.bounds[3]).toBeGreaterThanOrEqual(50.4);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("number unnamed zones among their own kind, 400 m by default", () => {
    const point = (lng: number) => turf.point([lng, 50]);
    const area = turf.feature(district);
    const features = turf.featureCollection([area, point(10), area, point(10.1)] as never);
    const compiled = compileGameDefinition(gameOf({ radius: undefined, features }));
    expect(compiled.hidingZones.baseRadius).toEqual({ value: 400, unit: "meters" });
    // Adding areas doesn't renumber the stations.
    expect(compiled.hidingZones.stations?.map(({ id, name }) => [id, name])).toEqual([
      ["area-1", "Area 1"],
      ["zone-1", "Station 1"],
      ["area-2", "Area 2"],
      ["zone-2", "Station 2"],
    ]);
  });

  it("frame the play area without explicit bounds", () => {
    const playArea = turf.featureCollection([turf.bboxPolygon([9, 49, 11, 51])]);
    const [west, south, east, north] = compileGameDefinition(gameOf({}, { playArea })).bounds;
    expect(west).toBeLessThanOrEqual(9);
    expect(south).toBeLessThanOrEqual(49);
    expect(east).toBeGreaterThanOrEqual(11);
    expect(north).toBeGreaterThanOrEqual(51);
  });

  it("are circles of each zone's own radius, else its tier's, else the game's", () => {
    const cases: Array<[string, Record<string, unknown>, number]> = [
      ["valid-num", { radius: 0.2 }, 200],
      ["valid-obj", { radius: { value: 250, unit: "meters" } }, 250],
      ["over-tier", { radius: 0.9, tier: "tram" }, 900],
      ["tier-only", { tier: "tram" }, 300],
      ["bad-str", { radius: "600" }, 500],
      ["bad-val", { radius: { value: "500", unit: "meters" }, tier: "tram" }, 300],
      ["bad-unit", { radius: { value: 500, unit: "m" } }, 500],
      ["bad-neg", { radius: -500, tier: 1 }, 800],
      ["bad-zero", { radius: 0 }, 500],
      ["proto-tier", { tier: "toString" }, 500],
    ];
    const compiled = compileGameDefinition(
      gameOf({
        radius: 0.5,
        unit: "kilometers",
        tierOverrides: { "1": 0.8, tram: 0.3 },
        features: turf.featureCollection(
          cases.map(([id, properties]) => station(id, [10, 50], properties)) as never,
        ),
      }),
    );
    const circles = hidingZoneCircles(compiled);
    cases.forEach(([, , meters], index) => expect(radiusOf(circles[index])).toBeCloseTo(meters, 0));
    expect(circles[2].properties.properties).toEqual({
      id: "over-tier",
      name: "over-tier",
      tier: "tram",
    });
  });
});

describe("surviving zones", () => {
  it("keep the same zone objects across recalculations", async () => {
    const compiled = compileGameDefinition(game);
    const first = await survivingHidingZones(compiled, [], 1, keepAll);
    const again = await survivingHidingZones(compiled, [], 1, keepAll);
    // A new list each time: trainStations sorts the list it's given in
    // place, which would reorder the cache.
    expect(again).not.toBe(first);
    expect(again).toHaveLength(2);
    again!.forEach((zone, i) => expect(zone).toBe(first![i]));
    expect(sameZones([...first!].reverse(), again!)).toBe(true);

    // Answered questions reuse them too.
    const region = turf.featureCollection([turf.polygon(district.coordinates)]);
    const answered = await survivingHidingZones(compiled, [{ region }], 1, keepAll);
    answered!.forEach((zone, i) => expect(zone).toBe(first![i]));

    // An answer that rules out a zone changes the list, not the zones left.
    const narrowed = await survivingHidingZones(compiled, [{ region }], 1, () => [1]);
    expect(narrowed).toEqual([first![1]]);
    expect(narrowed![0]).toBe(first![1]);
    expect(sameZones(first!, narrowed!)).toBe(false);

    // Another scale or game draws new zones.
    const [resized] = (await survivingHidingZones(compiled, [], 2, keepAll))!;
    expect(resized).not.toBe(first![0]);
    const [recompiled] = (await survivingHidingZones(compileGameDefinition(game), [], 1, keepAll))!;
    expect(recompiled).not.toBe(first![0]);
    expect(recompiled).toEqual(first![0]);

    // Callers that may edit them still get their own.
    expect(hidingZoneCircles(compiled)[0]).not.toBe(first![0]);
    expect(hidingZoneCircles(compiled)[0]).toEqual(first![0]);
  });

  it("are kept for the latest scale only", async () => {
    // Every multiplier typed into a zone size change is a new scale, and
    // each scale is a full set of zones: keep one set, not one per scale.
    const compiled = compileGameDefinition(game);
    const [first] = (await survivingHidingZones(compiled, [], 1, keepAll))!;
    await survivingHidingZones(compiled, [], 1.5, keepAll);
    const [back] = (await survivingHidingZones(compiled, [], 1, keepAll))!;
    expect(back).not.toBe(first);
    expect(back).toEqual(first);
  });

  it("compare as lists of the same objects, in any order", () => {
    const [a, b] = hidingZoneCircles(compileGameDefinition(game));
    const [c] = hidingZoneCircles(compileGameDefinition(game));
    expect(sameZones([a, b], [b, a])).toBe(true);
    expect(sameZones([], [])).toBe(true);
    expect(sameZones([a, b], [a])).toBe(false);
    expect(sameZones([a], [a, b])).toBe(false);
    // An equal but new zone is a change.
    expect(sameZones([a, b], [c, b])).toBe(false);
  });
});

describe("hidingZoneLayer", () => {
  /** A 500 m zone around a station `east` metres east of the origin. */
  const zone = (id: string, east: number): StationCircle => {
    const centre = turf.destination([10, 50], east, 90, { units: "meters" }).geometry.coordinates;
    const properties = turf.point(centre, { id, name: id });
    return turf.circle(centre, 500, { steps: 32, units: "meters", properties });
  };
  const two = [zone("a", 0), zone("b", 350)];

  // The sidebar draws this on every load, before the zones are worked
  // out, and after Disable All or with every zone ruled out.
  it.each<ZoneDisplayStyle>(["no-overlap", "zones", "stations", "no-display"])(
    "draws nothing for no zones in %s",
    (style) => expect(hidingZoneLayer([], style)).toEqual(turf.featureCollection([])),
  );

  it("draws each style's features", () => {
    // A single zone is itself in no-overlap, so it keeps its name label.
    expect(hidingZoneLayer([two[0]], "no-overlap").features).toEqual([two[0]]);
    expect(hidingZoneLayer(two, "zones").features).toEqual(two);
    expect(hidingZoneLayer(two, "stations").features).toEqual(two.map((z) => z.properties));
    expect(hidingZoneLayer(two, "no-display").features).toEqual([]);
  });

  // Two or more zones are merged by the worker, as the sidebar asks it to.
  it("merges the zones into one outline in no-overlap", async () => {
    const merge = (regions: StationCircle[]) =>
      requestGeometry({ kind: "union", regions }, { supersede: "hiding-zone-outline" });
    expect((await merge(two))?.geometry.type).toBe("Polygon");
    // The overlapping pair is one part, the far zone the other.
    const apart = await merge([...two, zone("c", 10_000)]);
    expect((apart?.geometry as MultiPolygon).coordinates).toHaveLength(2);
    expect(apart?.geometry.type).toBe("MultiPolygon");
  });
});

describe("zones left", () => {
  it.each([
    // The zones the questions left out of the game's.
    [["a", "b", "c"], [], 3, 0],
    // Minus those disabled by hand...
    [["a", "b", "c"], ["b"], 2, 1],
    // ...but not one the questions already ruled out.
    [["a", "b"], ["b", "x", "y"], 1, 1],
    [[], ["a"], 0, 0],
  ])("of %j with %j disabled: %d", (surviving, disabledIds, left, disabled) => {
    expect(countZonesLeft(surviving, disabledIds, 10)).toEqual({ left, total: 10, disabled });
  });

  // A game of five station zones.
  const fiveZones = gameOf({
    features: turf.featureCollection(
      ["a", "b", "c", "d", "e"].map((id, i) => station(id, [i, 0])) as never,
    ),
  });
  // The zone sidebar's calculation: the zones the questions left.
  const calculate = (ids: string[]) => {
    trainStations.set(
      hidingZoneCircles(compiledGameAtom.get()!).filter((zone) =>
        ids.includes(zone.properties.properties.id),
      ),
    );
    hidingZonesCalculated.set(true);
  };

  beforeEach(() => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem() {}, removeItem() {} });
    displayHidingZones.set(true);
    setDisabledStations([]);
    applyGameDefinition(fiveZones);
  });

  afterEach(() => {
    setDisabledStations([]);
    vi.unstubAllGlobals();
    resetGameState();
  });

  it("show nothing until worked out, then follow the zones disabled by hand", () => {
    expect(zonesLeft.get()).toBeNull();
    calculate([]);
    expect(zonesLeft.get()).toEqual({ left: 0, total: 5, disabled: 0 });
    calculate(["a", "b", "c"]);
    expect(zonesLeft.get()).toEqual({ left: 3, total: 5, disabled: 0 });
    setDisabledStations(["a", "c", "e"]);
    expect(zonesLeft.get()).toEqual({ left: 1, total: 5, disabled: 2 });
    // Nothing while the zones are hidden.
    displayHidingZones.set(false);
    expect(zonesLeft.get()).toBeNull();
  });

  it("forget the last game's count and question results on a session switch", () => {
    calculate(["a"]);
    questionFinishedMapData.set(turf.featureCollection([]));
    perQuestionMapData.set([{ question: {}, region: null }]);
    resetGameState();
    expect(zonesLeft.get()).toBeNull();
    // The zone sidebar waits for the next session's results.
    expect(questionFinishedMapData.get()).toBeNull();
    expect(perQuestionMapData.get()).toEqual([]);
    // The next game loads; its zones aren't worked out yet.
    applyGameDefinition(fiveZones);
    expect(zonesLeft.get()).toBeNull();
    // Nor after another game, or a new definition of the same game.
    for (const next of [gameOf({ features: turf.featureCollection([]) }), { ...fiveZones }]) {
      calculate(["a"]);
      applyGameDefinition(next);
      expect(zonesLeft.get()).toBeNull();
      expect(trainStations.get()).toEqual([]);
    }
  });
});

describe("zone size changes", () => {
  const centre: [number, number] = [4.5, 51.5];
  // One station with a 1 km zone, and radars to ask about it.
  const oneZone = gameOf(
    {
      radius: 1,
      unit: "kilometers",
      features: turf.featureCollection([station("c", centre)] as never),
    },
    { center: centre },
  );
  beforeEach(() => setActiveGameDefinition({ ...oneZone, radars: true } as GameDefinition));
  afterEach(() => setActiveGameDefinition(null));

  let nextKey = 1;
  const radar = (within: boolean, radius: number, eastKm = 0): any => {
    const [lng, lat] = turf.destination(centre, eastKm, 90).geometry.coordinates;
    const data = { lat, lng, radius, unit: "kilometers", within, drag: false, color: "black" };
    return { id: "radius", key: nextKey++, data: { ...data, collapsed: false, enabled: true } };
  };
  const zoneSize = (multiplier: number, enabled = true): any =>
    questionSchema.parse({ id: "zone-size", key: nextKey++, data: { multiplier, enabled } });
  const base = turf.featureCollection([turf.bboxPolygon([4, 51, 5, 52])]);
  /** The zones' radii in km after the questions, as the zone sidebar finds them. */
  const surviving = async (questions: any[]) => {
    const answered = await computePerQuestionRegions(questions, base, false);
    const zones = await survivingHidingZones(
      compiledGameAtom.get()!,
      answered,
      zoneScaleAfter(questions),
      calculateFilterZoneIndexes,
    );
    return zones!.map((zone) => Number(radiusOf(zone, "kilometers").toFixed(2)));
  };

  it("multiply the changes above a point in the list", () => {
    const list = [radar(true, 1), zoneSize(2), radar(true, 1), zoneSize(3)];
    expect([0, 1, 2, undefined].map((end) => zoneScaleAfter(list, end))).toEqual([1, 1, 2, 6]);
    // Disabled and malformed ones change nothing.
    const malformed = { id: "zone-size", key: 0, data: { multiplier: -1 } } as any;
    expect(zoneScaleAfter([zoneSize(2, false), malformed])).toBe(1);
  });

  // "Not within 2 km": no point of a 1 km zone is that far out, a 3 km
  // zone's edge is. "Within 0.8 km of a point 1.6 km east": a 1 km zone
  // reaches that circle, a 0.5 km zone doesn't. A zone is tested at the
  // size it had when each question was asked, and drawn at today's.
  it.each([
    ["after growing at the new size", [zoneSize(3), radar(false, 2)], [3]],
    ["before growing at the old size", [radar(false, 2), zoneSize(3)], []],
    ["before shrinking at the old size", [radar(true, 0.8, 1.6), zoneSize(0.5)], [0.5]],
    ["after shrinking at the new size", [zoneSize(0.5), radar(true, 0.8, 1.6)], []],
    ["at each size", [radar(true, 0.8, 1.6), zoneSize(0.5), zoneSize(6), radar(false, 2)], [3]],
    ["ignoring a disabled change", [zoneSize(3, false), radar(false, 2)], []],
  ])("test a question asked %s", async (_, questions, radii) => {
    expect(await surviving(questions)).toEqual(radii);
  });

  it("are kept in every game, labelled, and recorded with each question", async () => {
    const list = [radar(true, 1), zoneSize(2), zoneSize(0.5)];
    expect(filterSupportedQuestions(list, compiledGameAtom.get())).toEqual(list);
    expect(filterSupportedQuestions(list, null)).toEqual(list);
    expect(defaultQuestionLabel(list, list[2].key)).toBe("Zone Size 2");
    const asked = [radar(true, 1), zoneSize(2), radar(true, 1, 0.5)];
    const answered = await computePerQuestionRegions(asked, base, false);
    expect(answered.map(({ zoneScale }) => zoneScale)).toEqual([1, 2]);
  });
});
