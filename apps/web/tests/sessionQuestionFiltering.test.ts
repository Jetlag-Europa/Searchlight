import { expect, it } from "vitest";

import { filterSupportedQuestions, isQuestionSupported } from "@/game-definition/store";

type Family = "radius" | "thermometer" | "matching" | "measuring" | "tentacle";
// A ready game's compiled questions, or null while its definition loads.
const game = (...entries: Array<[string, Family]>) =>
  ({ questionMap: new Map(entries.map(([id, family]) => [id, { id, family }])) }) as any;
const loading = null;

const radius = { id: "radius", data: { lat: 1, lng: 2 } };
const thermometer = { id: "thermometer", data: { latA: 1, lngA: 2, latB: 3, lngB: 4 } };
const custom = { id: "matching", data: { type: "custom-points", lat: 1, lng: 2 } };
const legacy = { id: "matching", data: { type: "london-borough", lat: 1, lng: 2 } };
const canonical = { id: "matching", data: { type: "matching-borough", lat: 1, lng: 2 } };
const genericMatching = { id: "matching", data: { type: "airport", lat: 1, lng: 2 } };
const genericTentacle = { id: "tentacles", data: { locationType: "museum", lat: 1, lng: 2 } };
const customTentacle = {
  id: "tentacles",
  data: { locationType: "custom", lat: 1, lng: 2, places: [] },
};
const stationName = { id: "matching", data: { type: "station-name-length", lat: 1, lng: 2 } };
const museumTentacle = {
  id: "tentacles",
  data: { locationType: "tentacle-museum", lat: 1, lng: 2 },
};

it.each([
  // Radar and thermometer questions only when the game declares them.
  ["thermometer", thermometer, game(["thermometer", "thermometer"]), true],
  ["undeclared thermometer", thermometer, game(), false],
  // Station Name Length is kept, declared or not.
  ["station name length", stationName, game(), true],
  // Never generic OSM-backed questions, even while the definition is loading.
  ["generic matching", genericMatching, loading, false],
  ["generic tentacle", genericTentacle, loading, false],
  ["generic matching", genericMatching, game(["matching-museum", "matching"]), false],
  ["generic tentacle", genericTentacle, game(["tentacle-museum", "tentacle"]), false],
  ["custom tentacle", customTentacle, game(["tentacle-museum", "tentacle"]), true],
  // What the game may support while its definition is loading.
  ["canonical", canonical, loading, true],
  ["canonical tentacle", museumTentacle, loading, true],
  ["legacy", legacy, loading, false],
  // Canonical questions belong to the ready game's family map.
  ["canonical", canonical, game(["matching-borough", "matching"]), true],
  ["canonical", canonical, game(["matching-other", "matching"]), false],
  [
    "canonical in another family",
    { id: "measuring", data: { type: "matching-borough" } },
    game(["matching-borough", "matching"]),
    false,
  ],
])("supports a %s question (case %#)", (_, question, compiled, supported) => {
  expect(isQuestionSupported(question, compiled)).toBe(supported);
});

it("filters each question on its own, keeping player-drawn custom ones", () => {
  expect(filterSupportedQuestions([radius, custom, legacy], game(["radius", "radius"]))).toEqual([
    radius,
    custom,
  ]);
  expect(filterSupportedQuestions([radius, thermometer, custom], game())).toEqual([custom]);
  expect(
    filterSupportedQuestions([legacy, thermometer, custom], game(["thermometer", "thermometer"])),
  ).toEqual([thermometer, custom]);
  expect(
    filterSupportedQuestions(
      [radius, thermometer, custom, customTentacle, genericMatching, legacy],
      loading,
    ),
  ).toEqual([radius, thermometer, custom, customTentacle]);
});
