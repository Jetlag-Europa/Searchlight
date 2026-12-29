import { expect, it } from "vitest";

import { assembleGame } from "@/lib/creator/derive";
import { asNewGame, changesOf } from "@/lib/creator/exportActions";
import { rulesText } from "@/lib/creator/rulesText";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorAction, type CreatorDoc, reduce } from "@/lib/creator/state/doc";
import { docFromGame } from "@/lib/creator/state/fromGame";

import { box, layer, poi, station, zurich } from "./helpers/creatorFixtures";

const doc: CreatorDoc = {
  ...emptyDoc(),
  name: "Zürich",
  radars: [500, 1000],
  tiers: { Outer: 800 },
  playArea: zurich(),
  stations: [
    station("a", "HB", 8.54, 47.37, { modes: ["rail", "tram"] }),
    station("b", "Enge", 8.53, 47.36, { modes: ["tram"], tier: "Outer" }),
  ],
  layers: [
    layer("Museum", [poi("A", 8.54, 47.37), poi("B", 8.55, 47.38)], {
      enabledFor: ["matching", "measuring", "tentacle"],
    }),
    layer("Kreis", [["1", { type: "Polygon", coordinates: [box(8.5, 47.35, 8.6, 47.42)] }]], {
      enabledFor: ["matching", "measuring"],
    }),
  ],
};

it("writes the rules for players", () => {
  expect(rulesText(doc).split("\n")).toEqual([
    "Zürich",
    "Medium game · 59 km² · 2 hiding zones",
    "",
    "Hiding",
    "• Zone size: 400 m around each station, except",
    "  – 800 m at all tram stops",
    "• Stations: train, tram",
    "",
    "Questions",
    "• Radar: 500 m, 1 km",
    "• Thermometer",
    "• Same region: Kreis",
    "• Same nearest: Museum",
    "• Same length of station name",
    "• Closer to: Museum, Kreis border",
    "• Which is closest: Museum",
  ]);
  // Not a whole kind of transport: each station by name.
  const [hb, enge] = doc.stations;
  const zoo = station("c", "Zoo", 8.57, 47.38, { modes: ["tram"] });
  const mixed = rulesText({ ...doc, stations: [hb, enge, zoo] }).split("\n");
  expect(mixed.slice(4, 6)).toEqual([
    "• Zone size: 400 m around each station, except",
    "  – 800 m at: Enge",
  ]);
  const uniform = rulesText({ ...doc, stations: [enge], unit: "miles", tiers: { Outer: 0.5 } });
  expect(uniform).toContain("• Zone size: 0.5 mi around every station");
  expect(uniform).toContain("23 mi²");
});

it("tells what updating a game changes", () => {
  const built = assembleGame(doc);
  if (!built.ok) throw new Error(built.errors.join());
  const opened = docFromGame(built.definition, { gameId: "g", gameName: "Zürich" });
  expect(changesOf(opened)).toEqual([]);
  const [hb, enge] = opened.stations;
  const [museum, kreis] = opened.layers;
  const actions: CreatorAction[] = [
    { type: "stations/edit", uids: [hb.uid], patch: { name: "Main" } },
    { type: "stations/on", uids: [enge.uid], on: false },
    { type: "places/on", id: museum.id, uids: [museum.items[0].uid], on: false },
    { type: "layer/remove", id: kreis.id },
    { type: "set", patch: { radars: [500] } },
  ];
  const changed = actions.reduce(reduce, opened);
  expect(changesOf(changed)).toEqual([
    "1 station removed",
    "1 station renamed",
    "Museum changed",
    "Kreis removed",
    "Radars changed",
  ]);
  const copy = { ...changed, ...asNewGame(changed) };
  expect(copy).toMatchObject({ replaces: null, customId: "", name: "Zürich (Copy)" });
  expect(asNewGame(copy).name).toBe("Zürich (Copy 2)");
});
