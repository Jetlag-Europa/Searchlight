import { afterEach, expect, it, vi } from "vitest";

import { changeArea, knownCount, retryJob, startMap } from "@/lib/creator/build/build";
import { chooseStations, newDoc, sizeOf } from "@/lib/creator/build/settings";
import { assembleGame } from "@/lib/creator/derive";
import { $jobs } from "@/lib/creator/jobs";
import type { StationTypeId } from "@/lib/creator/presets";
import { $doc, dispatch, undo } from "@/lib/creator/state/store";

import {
  osmNode,
  qlever,
  rectanglePlayArea,
  station,
  stubServices,
  zurich,
} from "./helpers/creatorFixtures";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const PRIORITY: Partial<Record<StationTypeId, number>> = { rail: 6, tram: 3, bus: 1 };
/** `count` stations about 220 m apart. */
const row = (mode: StationTypeId, count: number, lat: number) =>
  Array.from({ length: count }, (_, i) =>
    station(
      `${mode}${i}`,
      `${mode}${i}`,
      8.501 + (i % 33) * 0.003,
      lat + Math.floor(i / 33) * 0.008,
      {
        modes: [mode],
        modePriority: PRIORITY[mode],
      },
    ),
  );
const zones = (stations: ReturnType<typeof row>, hasBuses = true) =>
  chooseStations(stations, "medium", zurich(), hasBuses);

it("picks a size, radius and radars that suit the area", () => {
  expect(sizeOf(rectanglePlayArea([8.5, 47.35, 8.55, 47.38]))).toBe("small");
  expect(newDoc("Zurich", zurich(), "meters")).toMatchObject({
    size: "medium",
    radius: 400,
    // Half of its 10.8 km diagonal.
    radars: [500, 1000, 2000, 5000],
  });
  expect(newDoc("Country", rectanglePlayArea([6, 46, 10, 47.5]), "miles")).toMatchObject({
    size: "large",
    unit: "miles",
    radius: 0.62,
  });
});

it("adds buses only when there are too few zones, and spaces them out when there are too many", () => {
  const trams = row("tram", 200, 47.352);
  expect(zones(trams)).toMatchObject({
    needsBuses: false,
    rules: { modes: ["rail", "suburban", "metro", "tram"], spacing: 600 },
  });
  const few = row("rail", 3, 47.36);
  expect(zones(few, false).needsBuses).toBe(true);
  expect(zones([...few, ...row("bus", 200, 47.37)]).rules.modes).toContain("bus");
  const many = Array.from({ length: 12 }, (_, i) => row("rail", 33, 47.352 + i * 0.005)).flat();
  const { rules } = zones(many);
  expect(rules.keepRail).toBe(false);
  expect(rules.spacing).toBeGreaterThan(200);
});

const answers = (overpass: () => unknown[] | undefined) =>
  stubServices({
    overpass: (query) => {
      const elements = query.includes("tourism") ? overpass() : [];
      return elements && { elements };
    },
    qlever: (query) => (query.includes("tourism") ? undefined : qlever({ s: "node/0" })),
    other: (url) =>
      url.includes("transitous")
        ? Array.from({ length: 50 }, (_, i) => ({
            name: `Stop ${"abcdefghij"[i % 10]}${"klmno"[Math.floor(i / 10)]}`,
            stopId: `s${i}`,
            lon: 8.505 + (i % 10) * 0.009,
            lat: 47.355 + Math.floor(i / 10) * 0.012,
            modes: ["TRAM"],
          }))
        : url.includes("photon")
          ? { features: [] }
          : undefined,
  });
const museums = [
  osmNode(1, 8.54, 47.37, { tourism: "museum", name: "Kunsthaus" }),
  osmNode(2, 8.55, 47.38, { tourism: "museum", name: "Landesmuseum" }),
  osmNode(3, 8.65, 47.38, { tourism: "museum", name: "Further away" }),
];
const stateOf = (key: string) => $jobs.get()[key]?.state;
const layerNames = () => $doc.get().layers.map((l) => l.name);

it("drafts a playable map, lists every download from the start, and keeps edits in a larger area", async () => {
  answers(() => museums);
  startMap("Zurich", zurich());
  expect($doc.get().name).toBe("Zurich");
  expect(Object.values($jobs.get()).every((job) => job.state === "waiting")).toBe(true);
  await vi.waitFor(() => expect(stateOf("museum")).toBe("done"));
  await vi.waitFor(() => expect(stateOf("rail_station")).toBe("none"));
  await vi.waitFor(() => expect(stateOf("zoo")).toBe("none"));
  expect(knownCount("museum")).toBe(2);
  expect(knownCount("castle")).toBe(0);
  const [museum] = $doc.get().layers;
  expect([museum.name, museum.enabledFor]).toEqual([
    "Museum",
    ["matching", "measuring", "tentacle"],
  ]);
  expect(assembleGame($doc.get()).ok).toBe(true);
  // Nothing of it is a step of the user's.
  expect(undo()).toBeNull();

  dispatch({
    type: "places/edit",
    id: museum.id,
    uids: ["museum-node/1"],
    patch: { name: "My museum" },
  });
  changeArea(rectanglePlayArea([8.5, 47.35, 8.7, 47.42]));
  await vi.waitFor(() => expect(stateOf("museum")).toBe("done"));
  expect(
    $doc
      .get()
      .layers[0].items.map((p) => p.name)
      .sort(),
  ).toEqual(["Further away", "Landesmuseum", "My museum"]);
  undo();
  expect($doc.get().layers[0].items).toHaveLength(2);
  expect(stateOf("museum")).toBe("done");
});

it("tries again by itself, then says it failed, and can be asked to try once more", async () => {
  let isUp = false;
  answers(() => (isUp ? museums : undefined));
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  startMap("Zurich", zurich());
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 300 && !done(); i++) await vi.advanceTimersByTimeAsync(500);
  };
  await until(() => $jobs.get().museum.retryAt !== undefined);
  expect($jobs.get().museum).toMatchObject({ name: "Museum", state: "waiting" });
  await until(() => stateOf("museum") === "failed");
  expect($jobs.get().museum.error).toContain("503");
  expect(layerNames()).not.toContain("Museum");
  isUp = true;
  retryJob("museum");
  await until(() => stateOf("museum") === "done");
  expect(layerNames()).toContain("Museum");
});
