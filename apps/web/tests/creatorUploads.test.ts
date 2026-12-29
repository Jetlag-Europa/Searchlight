import type { GameDefinition } from "@searchlight/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { importGameDefinitionAPI } from "@/game-definition/api";
import { assembleGame } from "@/lib/creator/derive";
import { changesOf } from "@/lib/creator/exportActions";
import { emptyDoc } from "@/lib/creator/state/defaults";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { newHistory } from "@/lib/creator/state/history";
import { readMap, saveMap } from "@/lib/creator/state/savedMaps";
import { $doc, dispatch, openDoc, undo } from "@/lib/creator/state/store";
import { $uploads, clearUpload, uploadNew, uploadUpdate } from "@/lib/creator/uploads";

import { box, areaOf, layer, poi, station, zurich } from "./helpers/creatorFixtures";

vi.mock("@/game-definition/api");
vi.mock("@/lib/usage", () => ({ countUsage: () => {} }));
vi.mock("@/maps/geo-utils/geometryClient", () => ({ requestGeometry: vi.fn() }));
vi.mock("@/lib/creator/state/savedMaps", () => ({ readMap: vi.fn(), saveMap: vi.fn() }));

const api = vi.mocked(importGameDefinitionAPI);
const options = { unlisted: false };
let revision = 0;

const downloaded = (ref: string, name: string, lng: number, lat: number) =>
  station(`st-${ref}`, name, lng, lat, { osmId: ref, modes: ["metro"] });
const museums = [poi("故宮", 8.54, 47.37), poi("美術館", 8.55, 47.38), poi("Zoo", 8.56, 47.38)];
const taipei = (): CreatorDoc => ({
  ...emptyDoc(),
  name: "台北",
  playArea: zurich(),
  stationRules: { modes: ["metro"], spacing: 0, keepRail: true },
  stations: [
    downloaded("node/1", "中山", 8.52, 47.36),
    downloaded("node/2", "中正", 8.55, 47.38),
    downloaded("node/3", "Market Square", 8.57, 47.4),
    downloaded("node/4", "Market Square", 8.59, 47.36),
  ],
  layers: [layer("Museum", museums, { source: { key: "museum" } })],
});

const built = (doc = $doc.get()): GameDefinition => {
  const game = assembleGame(doc);
  if (!game.ok) throw new Error(game.errors.join());
  return game.definition;
};
/** Ids by where they are, as two can have the same name. */
const zoneIds = () =>
  Object.fromEntries(
    built().hidingZones.features.features.map((f) => [String(f.geometry.coordinates[0]), f.id]),
  );
const placeIds = () => built().features?.[0].data.features.map((f) => f.id);

beforeEach(() => {
  revision = 0;
  api.mockImplementation(async (_raw, dryRun, _update, _unlisted, _expected, gameId) => {
    const existing = gameId && { name: "台北", currentRevisionId: `r${revision}` };
    if (!dryRun) revision++;
    const now = { revision, revisionId: dryRun ? undefined : `r${revision}` };
    return { status: "updated", gameId: "g1", gameKey: "taipei", ...now, existing } as never;
  });
  openDoc(taipei());
});
afterEach(() => vi.resetAllMocks());

it("keeps the ids of zones and places through whatever happens to them after it was added", async () => {
  const zones = zoneIds();
  expect(new Set(Object.values(zones)).size).toBe(4);
  const { id: museum, items } = $doc.get().layers[0];
  await uploadNew($doc.get(), "club", options);
  expect(zoneIds()).toEqual(zones);

  // Switched off: the others don't move up, and a new one doesn't get its id.
  dispatch({ type: "stations/on", uids: ["st-node/1", "st-node/3"], on: false });
  dispatch({ type: "places/on", id: museum, uids: [items[0].uid], on: false });
  expect(zoneIds()).toEqual({ "8.55": zones["8.55"], "8.59": zones["8.59"] });
  expect(placeIds()).toEqual(["feature-2", "zoo"]);
  dispatch({
    type: "stations/add",
    stations: [station("own", "忠孝", 8.51, 47.41, { custom: true })],
  });
  expect(Object.values(zones)).not.toContain(zoneIds()["8.51"]);

  // Another update later, with other names.
  dispatch({ type: "stations/edit", uids: ["st-node/2"], patch: { name: "Zhongzheng" } });
  dispatch({ type: "places/edit", id: museum, uids: [items[1].uid], patch: { name: "Arts" } });
  const own = zoneIds()["8.51"];
  await uploadUpdate($doc.get(), "g1", "r1");
  expect(zoneIds()).toEqual({ "8.51": own, "8.55": zones["8.55"], "8.59": zones["8.59"] });
  expect(placeIds()).toEqual(["feature-2", "zoo"]);

  // Back on, also as a new download knows them: one of them from another source.
  dispatch({ type: "stations/on", uids: ["st-node/1"], on: true });
  dispatch({
    type: "stations/fetched",
    stations: [
      downloaded("node/2", "中正", 8.55, 47.38),
      downloaded("gtfs/9", "Market Square", 8.5901, 47.3601),
      downloaded("node/8", "Market Square", 8.53, 47.41),
    ],
  });
  const after = zoneIds();
  expect(after).toMatchObject({ "8.52": zones["8.52"], "8.55": zones["8.55"], "8.51": own });
  expect(after["8.5901"]).toBe(zones["8.59"]);
  expect(Object.values(zones)).not.toContain(after["8.53"]);

  // The question removed and downloaded again.
  dispatch({ type: "layer/remove", id: museum });
  const again = layer("Museum", museums, { id: "new", source: { key: "museum" } });
  dispatch({ type: "layer/fetched", layer: again });
  expect(placeIds()).toEqual(["feature", "feature-2", "zoo"]);
  // Another in place of one that is gone altogether doesn't get its id.
  const [other] = layer("Other", [poi("博物館", 8.52, 47.4)]).items;
  dispatch({ type: "layer/remove", id: "new" });
  dispatch({ type: "layer/fetched", layer: { ...again, items: [other, ...again.items.slice(1)] } });
  expect(placeIds()).toEqual(["feature-3", "feature-2", "zoo"]);
});

it("keeps the ids of a game that was opened, also of zones that are gone", async () => {
  const game = built();
  game.hidingZones.features.features[0].id = 17;
  openDoc(docFromGame(game, { gameId: "g1", gameName: "台北", revisionId: "r0" }));
  const zones = zoneIds();
  expect(zones["8.52"]).toBe(17);
  const list = [
    station("a", "中山", 8.52, 47.36, { custom: true }),
    station("b", "Market Square", 8.505, 47.355, { custom: true }),
  ];
  // Somebody's own list instead of all of them.
  dispatch({ type: "stations/add", stations: list, replace: true });
  expect(zoneIds()).toEqual({ "8.52": 17, "8.505": "market-square-3" });
  await uploadUpdate($doc.get(), "g1", "r0");
  dispatch({
    type: "stations/add",
    stations: [station("c", "中正", 8.59, 47.41, { custom: true })],
  });
  expect(Object.values(zones)).not.toContain(zoneIds()["8.59"]);
});

it("gives each of two stations with one name its own id back when both come from another source", async () => {
  const twins = (source: string, shift: number) => [
    downloaded(`${source}/a`, "Market Square", 8.55 + shift, 47.38),
    downloaded(`${source}/b`, "Market Square", 8.5535 + shift, 47.38),
  ];
  openDoc({ ...taipei(), stations: twins("gtfs", 0) });
  await uploadNew($doc.get(), "club", options);
  const [first, second] = built().hidingZones.features.features.map((f) => f.id);
  dispatch({ type: "stations/fetched", stations: twins("node", 0.0004).reverse() });
  expect(zoneIds()).toEqual({ "8.5504": first, "8.5539": second });
});

it("goes on from what it sent, whatever is undone meanwhile or later", async () => {
  openDoc(docFromGame(built(), { gameId: "g1", gameName: "台北", revisionId: "r0" }));
  dispatch({ type: "area", playArea: areaOf(box(8.5, 47.35, 8.61, 47.42)) });
  dispatch({ type: "set", patch: { thermometer: false } });
  const sent = $doc.get();
  const uploading = uploadUpdate(sent, "g1", "r0");
  undo();
  expect(await uploading).toBe(true);
  // Without the thermometer on Searchlight, with it here.
  expect($doc.get().thermometer).toBe(true);
  expect($doc.get().replaces).toMatchObject({ revisionId: "r1", before: { thermometer: false } });
  // Back over the change of the play area, too.
  undo();
  expect($doc.get().replaces?.revisionId).toBe("r1");
  expect(await uploadUpdate($doc.get(), "g1", $doc.get().replaces?.revisionId)).toBe(true);
});

it("belongs to the map it was started from, not to the one that is open when it's done", async () => {
  const first = $doc.get();
  const uploading = uploadNew(first, "club", options);
  expect($uploads.get()[first.mapId]).toEqual({ isBusy: true });
  // A second click, or closing the dialog, changes nothing.
  clearUpload(first.mapId);
  expect(await uploadNew(first, "club", options)).toBe(false);
  const second = { ...taipei(), name: "Tainan" };
  openDoc(second);
  // A copy, as the browser's storage gives it.
  const history = newHistory(structuredClone(first));
  vi.mocked(readMap).mockResolvedValue({ history, rev: "1" });
  expect(await uploading).toBe(true);
  expect($doc.get()).toBe(second);
  expect(revision).toBe(1);
  const [saved, , lastRev] = vi.mocked(saveMap).mock.calls[0];
  expect(saved.doc).toMatchObject({ mapId: first.mapId, replaces: { gameId: "g1" } });
  expect(changesOf(saved.doc)).toEqual([]);
  expect(lastRev).toBe("1");
  expect($uploads.get()).toEqual({});
});

it("makes a copy of its own from a game", async () => {
  const visibility = { kind: "discord-roles", roleIds: ["1"] } as never;
  openDoc(docFromGame({ ...built(), visibility }, { gameId: "g0", gameName: "台北" }));
  await uploadNew($doc.get(), "club", options);
  const { name, replaces, preserved } = $doc.get();
  expect(name).toBe("台北 (Copy)");
  expect(replaces).toMatchObject({ gameId: "g1", revisionId: "r1", gameName: name });
  expect([preserved?.serverId, preserved?.visibility]).toEqual(["club", undefined]);
});
