import { beforeEach, describe, expect, it } from "vitest";

import { assembleGame, questionCount } from "@/lib/creator/derive";
import { rulesText } from "@/lib/creator/rulesText";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorAction, type CreatorDoc, railPlaceOf, reduce } from "@/lib/creator/state/doc";
import { docFromGame } from "@/lib/creator/state/fromGame";
import * as history from "@/lib/creator/state/history";
import { $ui, dispatch, openDoc, openPanel, redo, select, undo } from "@/lib/creator/state/store";

import { layer, poi, rectanglePlayArea, station, zurich } from "./helpers/creatorFixtures";

const doc = (extra: Partial<CreatorDoc> = {}): CreatorDoc => ({
  ...emptyDoc(),
  name: "Zurich",
  playArea: zurich(),
  stationRules: { modes: ["rail", "tram"], spacing: 0, keepRail: true },
  stations: [
    station("a", "Central", 8.54, 47.37, { osmId: "node/1", modes: ["rail"], modePriority: 6 }),
    station("b", "Tram stop", 8.541, 47.37, { osmId: "node/2", modes: ["tram"], modePriority: 3 }),
    station("c", "Harbour", 8.55, 47.38, { osmId: "node/3", modes: ["tram"], modePriority: 3 }),
  ],
  layers: [
    {
      ...layer("Museum", [poi("Art", 8.54, 47.37), poi("Science", 8.55, 47.38)]),
      source: { key: "museum" },
    },
  ],
  ...extra,
});
const run = (d: CreatorDoc, ...actions: CreatorAction[]) => actions.reduce(reduce, d);
const offs = (d: CreatorDoc) => d.stations.map((s) => s.off ?? "on");

it("applies the station rules, but never to what was decided by hand", () => {
  const off = run(doc(), { type: "stations/on", uids: ["a"], on: false });
  expect(offs(off)).toEqual(["user", "on", "on"]);
  const spaced = run(doc(), { type: "stations/rules", patch: { spacing: 300 } });
  expect(offs(spaced)).toEqual(["on", "spacing", "on"]);
  // The one switched on by hand stays, whatever the rules.
  const pinned = run(
    spaced,
    { type: "stations/on", uids: ["b"], on: true },
    { type: "stations/rules", patch: { spacing: 500, modes: ["rail"] } },
  );
  expect(offs(pinned)).toEqual(["on", "on", "mode"]);
  // Loosening the rules brings back only what they had left out.
  expect(offs(run(off, { type: "stations/rules", patch: { spacing: 0 } }))).toEqual(offs(off));
});

it("keeps a removed station out after its part of the play area was away for a while", () => {
  const removed = run(doc(), { type: "stations/on", uids: ["a"], on: false });
  const elsewhere = rectanglePlayArea([9, 48, 9.1, 48.1]);
  const away = run(removed, { type: "area", playArea: elsewhere });
  expect(offs(away)).toEqual(["area", "area", "area"]);
  expect(offs(run(away, { type: "area", playArea: zurich() }))).toEqual(["user", "on", "on"]);
});

it("keeps places in the game when it can't be found out how well known they are", () => {
  const place = (id: string, extra?: boolean) => ({
    ...layer("Museum", [poi(id, 8.54, 47.37)]).items[0],
    ...{ uid: id, ref: id, extra },
  });
  const museums = (...items: ReturnType<typeof place>[]) => ({
    ...doc().layers[0],
    limit: 2,
    items,
  });
  const before = doc({ layers: [museums(place("Lowry"), place("Whitworth"))] });
  const isUnrated = true;
  const fetched = museums(
    place("New"),
    { ...place("Whitworth", true), isUnrated },
    { ...place("Lowry", true), isUnrated },
  );
  const [{ items }] = run(before, { type: "layer/fetched", layer: fetched }).layers;
  expect(items.flatMap((p) => (p.enabled ? [p.name] : []))).toEqual(["Whitworth", "Lowry"]);
});

it("doesn't swap other stations when one is added or removed by hand", () => {
  const spaced = run(doc(), { type: "stations/rules", patch: { spacing: 300 } });
  const mine = station("m", "Mine", 8.5501, 47.38, { custom: true });
  const added = run(spaced, { type: "stations/add", stations: [mine] });
  expect(offs(added)).toEqual(["on", "spacing", "on", "on"]);
  expect(offs(run(added, { type: "stations/on", uids: ["a"], on: false }))).toEqual([
    "user",
    "spacing",
    "on",
    "on",
  ]);
});

it("keeps edits when stations or places are downloaded again", () => {
  const edited = run(
    doc(),
    { type: "stations/edit", uids: ["a"], patch: { name: "HB", tier: "Big" } },
    { type: "stations/on", uids: ["c"], on: false },
    { type: "stations/fetched", stations: doc().stations.map((s) => ({ ...s, uid: `${s.uid}2` })) },
  );
  expect(edited.stations[0]).toMatchObject({ uid: "a2", name: "HB", tier: "Big" });
  expect(offs(edited)).toEqual(["on", "on", "user"]);
});

it("doesn't add a downloaded station or place twice to a loaded game", () => {
  const built = assembleGame(doc());
  if (!built.ok) throw new Error(built.errors.join());
  const loaded = docFromGame(built.definition);
  const again = run(loaded, { type: "stations/fetched", stations: doc().stations });
  expect(again.stations.map((s) => s.name)).toEqual(["Central", "Tram stop", "Harbour"]);

  // Under a shorter name, as the town is that of the map.
  const [central] = doc().stations;
  const shorter = { ...central, name: "Mitte", altNames: ["Zurich, Central"] };
  const renamed = run(loaded, { type: "stations/fetched", stations: [shorter] });
  expect(renamed.stations.map((s) => s.name)).toEqual(["Central", "Tram stop", "Harbour"]);
});

it("limits places to the best ones and leaves out those outside the play area", () => {
  const places = ["1", "2", "3"].map((n, i) => ({
    uid: n,
    ref: `node/${n}`,
    name: n,
    enabled: true,
    geometry: {
      type: "Point" as const,
      coordinates: [i === 0 ? 9.5 : 8.55, 47.38] as [number, number],
    },
  }));
  const d = run(doc({ layers: [] }), {
    type: "layer/fetched",
    layer: {
      ...layer("Park", []),
      family: "points",
      source: { key: "park" },
      limit: 1,
      items: places,
    },
  });
  expect(d.layers[0].items.map((p) => p.off ?? "on")).toEqual(["area", "on", "limit"]);
});

it("keeps untouched items the same objects, as the map redraws only what changed", () => {
  const d = doc();
  const next = run(d, { type: "stations/edit", uids: ["b"], patch: { name: "x" } });
  expect(next.stations[0]).toBe(d.stations[0]);
  expect(next.layers).toBe(d.layers);
  const ruled = run(d, { type: "stations/rules", patch: { spacing: 1 } });
  expect(ruled.stations).toBe(d.stations);
});

it("converts every distance with the unit", () => {
  const d = run(doc({ tiers: { Outer: 800 }, radars: [400] }), { type: "unit", unit: "miles" });
  expect([d.radius, d.tiers.Outer, d.radars]).toEqual([0.25, 0.5, [0.25]]);
});

it("undoes steps, joins those of a group, and keeps what arrived meanwhile", () => {
  let h = history.newHistory(doc());
  h = history.apply(h, { type: "set", patch: { name: "A" } }, { group: "name" });
  h = history.apply(h, { type: "set", patch: { name: "AB" } }, { group: "name" });
  h = history.apply(
    h,
    {
      type: "layer/fetched",
      layer: { ...layer("Zoo", [poi("Zoo", 8.55, 47.38)]), source: { key: "zoo" } },
    },
    { silent: true },
  );
  expect(h.past).toHaveLength(1);
  h = history.undo(h);
  expect([h.doc.name, h.doc.layers.map((l) => l.name)]).toEqual(["Zurich", ["Museum", "Zoo"]]);
  expect(history.redo(h).doc.name).toBe("AB");
});

it("shows a loaded station's own radius as a zone size, and exports it", () => {
  const built = assembleGame(doc());
  if (!built.ok) throw new Error(built.errors.join());
  const [first, second] = built.definition.hidingZones.features.features;
  first.properties = { ...first.properties, radius: 900, tier: "Big" };
  second.properties = { ...second.properties, radius: { value: 0.6, unit: "kilometers" } };
  const loaded = docFromGame(built.definition);
  // A large game without a radius plays with 400 m, though new ones get 500 m.
  const { radius, ...hidingZones } = built.definition.hidingZones;
  const unsaid = docFromGame({ ...built.definition, size: "large", hidingZones });
  expect([radius, unsaid.radius]).toEqual([expect.any(Number), 400]);
  expect(loaded.stations.map((s) => s.tier)).toEqual(["900 m", "600 m", undefined]);
  const again = assembleGame(loaded);
  if (!again.ok) throw new Error(again.errors.join());
  expect(again.compiled.hidingZones.stations?.map((z) => z.radius.value)).toEqual([900, 600, 400]);
  expect(rulesText(loaded)).toContain("600 m at: Tram stop");
});

it("counts and lists only the questions the game has", () => {
  const empty = run(doc(), {
    type: "places/on",
    id: "Museum",
    uids: ["Museum-0", "Museum-1"],
    on: false,
  });
  const built = assembleGame(empty);
  if (!built.ok) throw new Error(built.errors.join());
  expect(questionCount(doc()) - questionCount(empty)).toBe(1);
  expect(questionCount(empty)).toBe(built.compiled.questions.length);
  expect(rulesText(empty)).not.toContain("Museum");
});

it("changes a train station in the rail station question, too", () => {
  const [first] = doc().stations;
  const trains = layer("Rail Station", [poi(first.name, first.lng, first.lat)]);
  trains.items[0].uid = railPlaceOf(first.uid);
  const layers = [{ ...trains, source: { key: "rail_station" } }];
  const patch = { name: "Main", at: [8.55, 47.38] as [number, number] };
  const d = run(doc({ layers }), { type: "stations/edit", uids: [first.uid], patch });
  expect(d.layers[0].items[0]).toMatchObject({
    name: "Main",
    geometry: { coordinates: [8.55, 47.38] },
  });
});

describe("what is open when the map changes", () => {
  const church = { ...layer("Church", [poi("Dom", 8.54, 47.37)]), id: "church" };
  const onScreen = () => {
    const { panel, tool, selection } = $ui.get();
    return { panel: panel.id, tool: tool.id, selection };
  };
  beforeEach(() => openDoc(doc()));

  it("lets go of what undo and redo take off the map, and of nothing else", () => {
    dispatch({ type: "stations/add", stations: [station("new", "New", 8.55, 47.36)] });
    select({ stations: ["a", "new"] });
    undo();
    expect(onScreen().selection).toEqual({ stations: ["a"], places: {} });

    dispatch({ type: "stations/on", uids: ["a", "b"], on: false });
    undo();
    select({ stations: ["a", "c"] });
    redo();
    expect(onScreen().selection).toEqual({ stations: ["c"], places: {} });
    const kept = $ui.get().selection;
    undo();
    expect($ui.get().selection).toBe(kept);
  });

  it("closes the question that is gone, and ends moving what is gone", () => {
    dispatch({ type: "layer/add", layer: church });
    openPanel({ id: "question", layerId: "church" });
    select({ stations: ["a"], places: { church: ["Church-0"] } });
    undo();
    expect(onScreen()).toEqual({
      panel: "home",
      tool: "select",
      selection: { stations: ["a"], places: {} },
    });

    $ui.setKey("tool", { id: "move" });
    dispatch({ type: "stations/on", uids: ["b"], on: false });
    expect(onScreen().tool).toBe("move");
    dispatch({ type: "stations/on", uids: ["a"], on: false });
    expect(onScreen()).toMatchObject({ tool: "select", selection: { stations: [] } });
  });

  it("goes on placing into a question made by placing, and into no other that is gone", () => {
    dispatch({ type: "layer/add", layer: church });
    $ui.setKey("tool", { id: "place", layerId: "church", name: "Church" });
    undo();
    expect($ui.get().tool).toMatchObject({ id: "place", name: "Church" });
    redo();
    $ui.setKey("tool", { id: "place", layerId: "church" });
    undo();
    expect(onScreen().tool).toBe("select");
  });
});
