import type { GameDefinition } from "@searchlight/shared";
import * as turf from "@turf/turf";
import type { FeatureCollection, Point } from "geojson";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { compiledGameAtom, setActiveGameDefinition } from "@/game-definition/store";
import { computePerQuestionRegions } from "@/maps";
import { answerSplit, splitInputs } from "@/maps/answerSplit";
import type * as GeoUtils from "@/maps/geo-utils";
import { calculateFilterZoneIndexes } from "@/maps/geo-utils";
import { questionSchema } from "@/maps/schema";

// The geodesic buffers need ArcGIS, which doesn't load under Node.
vi.mock("@/maps/geo-utils", async (importActual) => ({
  ...(await importActual<typeof GeoUtils>()),
  arcBuffer: async (fc: FeatureCollection<Point>, radius: number, unit: turf.Units) =>
    turf.buffer(fc.features[0], radius, { units: unit }),
  // Everywhere as close to the targets as the seeker is.
  arcBufferToPoint: async (fc: FeatureCollection, lat: number, lng: number) => {
    const distance = Math.min(
      ...turf.explode(fc).features.map((point) => turf.distance([lng, lat], point)),
    );
    return turf.buffer(fc.features[0], distance);
  },
}));

// Five stations in a row, about 3.5 km apart, with 1 km zones.
const stations = [4.4, 4.45, 4.5, 4.55, 4.6].map((lng) => ({
  ...turf.point([lng, 51.5], { name: `Station ${lng}` }),
  id: `s${lng}`,
}));
const game = {
  id: "answer-split",
  name: "Answer Split",
  serverId: "home-games",
  radars: true,
  thermometer: true,
  map: { center: [4.5, 51.5], playArea: turf.featureCollection([]) },
  hidingZones: { radius: 1, unit: "kilometers", features: turf.featureCollection(stations) },
} as unknown as GameDefinition;

beforeEach(() => setActiveGameDefinition(game));
afterEach(() => setActiveGameDefinition(null));

const base = turf.featureCollection([turf.bboxPolygon([4, 51, 5, 52])]);
const shown = { drag: true, collapsed: false, enabled: true };
let nextKey = 1;
const question = (id: string, data: object): any => ({
  id,
  key: nextKey++,
  data: { ...shown, ...data },
});
const radar = (lng: number, radius: number, drag = true) =>
  question("radius", {
    lat: 51.5,
    lng,
    radius,
    unit: "kilometers",
    within: true,
    color: "black",
    drag,
  });
const zoneSize = (multiplier: number): any =>
  questionSchema.parse({ id: "zone-size", key: nextKey++, data: { multiplier } });
const counts = (a: string, za: number, b: string, zb: number) => [
  { label: a, zones: za },
  { label: b, zones: zb },
];
const OUT_IN = counts("Outside", 4, "Inside", 3);

/** The split of `question`, as planning mode previews it on its card. */
const split = async (q: any, questions: any[], disabled: string[] = []) =>
  answerSplit(
    q,
    questions,
    compiledGameAtom.get()!,
    await computePerQuestionRegions(questions, base, true),
    disabled,
    base,
    calculateFilterZoneIndexes,
  );

it("counts the zones each answer leaves, only of those the player and answered questions leave", async () => {
  // The middle zone is inside 3 km, its neighbours straddle the line and the outer two are
  // outside it.
  const q = radar(4.5, 3);
  expect(await split(q, [q])).toEqual(OUT_IN);
  expect(await split(q, [q], ["s4.6"])).toEqual(counts("Outside", 3, "Inside", 3));
  // Within 7 km of the second station rules out the last one; unlocked, it rules out nothing yet.
  expect(await split(q, [radar(4.45, 7, false), q])).toEqual(counts("Outside", 3, "Inside", 3));
  expect(await split(q, [radar(4.45, 7), q])).toEqual(OUT_IN);
});

it("sizes the zones as they are where the question sits", async () => {
  const q = radar(4.5, 3);
  // Zones four times as big all straddle the line.
  expect(await split(q, [zoneSize(4), q])).toEqual(counts("Outside", 5, "Inside", 5));
  // A curse cast after the question doesn't change what it says.
  expect(await split(q, [q, zoneSize(4)])).toEqual(OUT_IN);
});

it("flips the answer of other two-answer questions, leaving the card's own", async () => {
  const ends = { latA: 51.5, lngA: 4.45, latB: 51.5, lngB: 4.55 };
  const thermometer = question("thermometer", {
    ...ends,
    warmer: false,
    colorA: "black",
    colorB: "black",
  });
  // The middle zone straddles the halfway line.
  expect(await split(thermometer, [thermometer])).toEqual(counts("Colder", 3, "Warmer", 3));
  expect(thermometer.data.warmer).toBe(false);
  // The seeker stands at the middle station, 7 km from the drawn point: the middle zone
  // straddles the line, the two beyond it are further and the two towards the point closer.
  const measuring = question("measuring", {
    type: "custom-measure",
    lat: 51.5,
    lng: 4.5,
    geo: turf.featureCollection([turf.point([4.6, 51.5])]),
    hiderCloser: true,
    color: "black",
  });
  expect(await split(measuring, [measuring])).toEqual(counts("Further", 3, "Closer", 3));
  expect(measuring.data.hiderCloser).toBe(true);
  // No split for a question with more than two answers.
  const tentacles: any = { id: "tentacles", key: nextKey++, data: { drag: true } };
  expect(await split(tentacles, [tentacles])).toBeUndefined();
});

it("recounts for what changes the split, not for its answer or colour", () => {
  const q = radar(4.5, 3);
  const edited = structuredClone(q);
  Object.assign(edited.data, { within: false, color: "red", name: "Renamed" });
  expect(splitInputs(edited)).toEqual(splitInputs(q));
  edited.data.radius = 4;
  expect(splitInputs(edited)).not.toEqual(splitInputs(q));
});
