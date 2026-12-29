// What the user does while something downloads, and what a changed play area does to a finished map.
import type { Bounds } from "@searchlight/shared";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  changeArea,
  keepDownloading,
  loadLayer,
  retryJob,
  setStationModes,
  startMap,
} from "@/lib/creator/build/build";
import { $missing } from "@/lib/creator/build/missing";
import { assembleGame } from "@/lib/creator/derive";
import { $jobs, $lateJobs, $openJobs, $rechosen, $replaced } from "@/lib/creator/jobs";
import { findTips } from "@/lib/creator/readiness";
import type { CreatorDoc } from "@/lib/creator/state/doc";
import { $doc, $history, dispatch, openDoc, redo, undo } from "@/lib/creator/state/store";

import { box, osmNode, qlever, rectanglePlayArea, stubServices } from "./helpers/creatorFixtures";

beforeAll(keepDownloading);

const CITY: Bounds = [8.5, 47.35, 8.6, 47.42];
const WIDER: Bounds = [8.5, 47.35, 8.67, 47.42];
const area = (bounds: Bounds) => rectanglePlayArea(bounds, "Zurich");

type Kind = "train" | "tram" | "bus";
interface Stop {
  id: number;
  name: string;
  lng: number;
  lat: number;
  kind: Kind;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const nameOf = (id: number) =>
  `Stop ${LETTERS[Math.floor(id / 676) % 26]}${LETTERS[Math.floor(id / 26) % 26]}${LETTERS[id % 26]}`;
/** Stops in a grid, `step` degrees apart (0.009 is about 680 m). */
const grid = (kind: Kind, first: number, [w, s, e, n]: Bounds, step = 0.009): Stop[] => {
  const stops: Stop[] = [];
  for (let lat = s + 0.004; lat < n; lat += (step * 2) / 3) {
    for (let lng = w + 0.004; lng < e; lng += step) {
      const id = first + stops.length;
      stops.push({ id, name: nameOf(id), lng, lat, kind });
    }
  }
  return stops;
};

const MUSEUMS = [
  osmNode(1, 8.54, 47.37, { tourism: "museum", name: "Kunstmuseum" }),
  osmNode(2, 8.55, 47.38, { tourism: "museum", name: "Landesmuseum" }),
  osmNode(3, 8.52, 47.4, { tourism: "museum", name: "Third" }),
  osmNode(4, 8.65, 47.38, { tourism: "museum", name: "Outer Museum" }),
];
const strip = (w: number, e: number) =>
  `POLYGON((${box(w, 47.35, e, 47.42)
    .map((p) => p.join(" "))
    .join(",")}))`;
const strips = (first: number, name: string, level: string, width: number) =>
  Array.from({ length: Math.round(0.2 / width) }, (_, i) => ({
    ...{ s: `relation/${first + i}`, name: `${name} ${LETTERS[i]}`, level },
    wkt: strip(8.5 + i * width, 8.5 + (i + 1) * width),
  }));
const REGIONS = [...strips(1, "Borough", "8", 0.025), ...strips(20, "Ward", "10", 0.0125)];

/** The services: what they know, which don't answer, and which take their time. */
const world = {
  stops: [] as Stop[],
  /** Without them, only the timetables know stops, under other names. */
  isMapUp: true,
  areTimetablesUp: true,
  hold: {} as Partial<Record<"places" | "stations" | "regions", Promise<void>>>,
};

const TRANSITOUS_MODES: Record<Kind, string> = {
  train: "REGIONAL_RAIL",
  tram: "TRAM",
  bus: "BUS",
};
const TAGS: Record<Kind, Record<string, string>> = {
  train: { railway: "station", train: "yes" },
  tram: { railway: "tram_stop" },
  bus: { highway: "bus_stop" },
};

const isAboutStations = (query: string) => /transitous|tram_stop/.test(query);

function services() {
  stubServices({
    overpass: (query) => {
      if (query.includes("admin_level")) return undefined;
      if (query.includes("tourism")) return { elements: MUSEUMS };
      if (!isAboutStations(query)) return { elements: [] };
      if (!world.isMapUp) return undefined;
      const mapped = world.stops.filter((s) => s.kind !== "bus");
      return {
        elements: mapped.map((s) => osmNode(s.id, s.lng, s.lat, { ...TAGS[s.kind], name: s.name })),
      };
    },
    qlever: (query) =>
      query.includes("tourism") || (isAboutStations(query) && !world.isMapUp)
        ? undefined
        : qlever({ s: "node/0" }),
    other: (url) => {
      if (url.includes("photon")) return { features: [] };
      if (!url.includes("transitous") || !world.areTimetablesUp) return undefined;
      const params = new URL(url).searchParams;
      const [s, w] = params.get("min")!.split(",").map(Number);
      const [n, e] = params.get("max")!.split(",").map(Number);
      const modes = params.get("modes")!.split(",");
      return world.stops
        .filter((stop) => modes.includes(TRANSITOUS_MODES[stop.kind]))
        .filter((stop) => stop.lng > w && stop.lng < e && stop.lat > s && stop.lat < n)
        .map((stop) => ({
          ...{ name: `${stop.name} (Company)`, stopId: `t${stop.id}`, importance: 0.5 },
          ...{ lon: stop.lng, lat: stop.lat, modes: [TRANSITOUS_MODES[stop.kind]] },
        }));
    },
  });
  const working = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    const query = form.get("query") ?? form.get("data") ?? String(input);
    const isAboutRegions = query.includes("admin_level") || query.includes("?border_type");
    const wait = isAboutRegions
      ? world.hold.regions
      : isAboutStations(query)
        ? world.hold.stations
        : query.includes("tourism")
          ? world.hold.places
          : undefined;
    await wait;
    init?.signal?.throwIfAborted();
    if (query.includes("?border_type")) {
      return qlever(...REGIONS.map(({ s, level }) => ({ s, level, area: "4000000", iso: "XX-1" })));
    }
    const level = /admin_level (\d+)/.exec(query)?.[1];
    return level && form.has("query")
      ? qlever(...REGIONS.filter((r) => r.level === level))
      : working(input, init);
  });
}

beforeEach(() => {
  Object.assign(world, {
    stops: grid("tram", 100, [8.5, 47.35, 8.7, 47.42]),
    isMapUp: true,
    areTimetablesUp: true,
    hold: {},
  });
  services();
  $replaced.set(null);
  $rechosen.set(null);
});
afterEach(() => {
  letGo();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const settled = () =>
  vi.waitFor(
    () => {
      expect($openJobs.get()).toBe(0);
      expect($lateJobs.get()).toEqual([]);
    },
    { timeout: 8000 },
  );
const pause = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));
let letGo = () => {};
/** Makes the answers wait until it is called. */
function holdBack(...what: (keyof typeof world.hold)[]): () => void {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  for (const key of what) world.hold[key] = held;
  return (letGo = () => {
    world.hold = {};
    release();
  });
}
const start = async (bounds = CITY) => {
  startMap("Zurich", area(bounds));
  await settled();
};
/** Lets the tries of a service that is down pass. */
async function untilFailed(key: string) {
  for (let i = 0; i < 300 && $jobs.get()[key]?.state !== "failed"; i++) {
    await vi.advanceTimersByTimeAsync(500);
  }
  expect($jobs.get()[key]?.state).toBe("failed");
}
const fakeTimers = () => vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
/** As when the page is closed and opened again, with its steps. */
const reopen = () => {
  const saved = structuredClone($history.get());
  openDoc(saved.doc, saved);
};

const layerOf = (key: string) => $doc.get().layers.find((l) => l.source?.key === key);
const namesIn = (key: string) => layerOf(key)?.items.map((p) => p.name);
const remove = (key: string) => dispatch({ type: "layer/remove", id: layerOf(key)!.id });
const zones = (doc: CreatorDoc = $doc.get()) => doc.stations.filter((s) => s.enabled);
const inCity = () =>
  zones()
    .filter((s) => s.lng < CITY[2])
    .map((s) => s.uid)
    .sort();
const tips = () => {
  const doc = $doc.get();
  return findTips(doc, { game: assembleGame(doc), jobs: $jobs.get() });
};
const tipTexts = () => tips().map((t) => t.text);

// ── Which stations become zones ────────────────────────────────────────────

it("keeps the kinds of transport and the spacing when the area changes, also after another size was chosen", async () => {
  await start();
  const { modes, spacing } = $doc.get().stationRules;
  expect(modes).toContain("tram");
  const before = inCity();
  // Large games draft without trams.
  dispatch({ type: "set", patch: { size: "large" } });
  changeArea(area(WIDER));
  await settled();
  expect($doc.get().stationRules).toMatchObject({ modes, spacing });
  expect(inCity()).toEqual(expect.arrayContaining(before));
  expect(zones().length).toBeGreaterThan(before.length);
  expect($rechosen.get()).toBeNull();
});

it("adds no kinds of transport when an area shrinks: a tip says there are few zones", async () => {
  await start();
  changeArea(area([8.5, 47.35, 8.53, 47.38]));
  await settled();
  expect($doc.get().stationRules.modes).not.toContain("bus");
  expect(zones().length).toBeGreaterThan(5);
  expect(tipTexts()).toContain(`Only ${zones().length} hiding zones`);
});

it("goes on choosing for a first draft whose area changes before it is done", async () => {
  world.stops = [
    ...grid("train", 10, [8.5, 47.35, 8.52, 47.36]),
    ...grid("bus", 100, [8.5, 47.35, 8.7, 47.42]),
  ];
  const release = holdBack("stations");
  startMap("Zurich", area(CITY));
  await pause();
  changeArea(area(WIDER));
  reopen();
  release();
  await settled();
  expect($doc.get().stationRules).toMatchObject({ auto: true });
  expect($doc.get().stationRules.modes).toContain("bus");
  expect(zones().length).toBeGreaterThan(40);
});

it("chooses anew where nothing of the map is left, and says what changed", async () => {
  world.stops = [...grid("tram", 100, CITY), ...grid("bus", 2000, [9.5, 47.35, 9.6, 47.42])];
  await start();
  changeArea(area([9.5, 47.35, 9.6, 47.42]));
  await settled();
  expect(zones().length).toBeGreaterThan(40);
  expect($rechosen.get()).toEqual(["bus stops on"]);
});

it("leaves out buses the app had added where they would become far too many, and says so", async () => {
  const town: Bounds = [8.5, 47.35, 8.54, 47.38];
  const region: Bounds = [8.5, 47.35, 9.1, 47.7];
  world.stops = [...grid("train", 10, region, 0.05), ...grid("bus", 1000, region, 0.012)];
  await start(town);
  expect($doc.get().stationRules.modes).toContain("bus");
  changeArea(area(region));
  await settled();
  expect($doc.get().stationRules.modes).not.toContain("bus");
  expect(zones().length).toBeGreaterThan(60);
  expect(zones().length).toBeLessThanOrEqual(500);
  expect($rechosen.get()).toEqual(["bus stops off"]);
  undo();
  expect($doc.get().stationRules.modes).toContain("bus");
});

it("never changes rules the user chose, whichever step the stations arrive in", async () => {
  const release = holdBack("stations");
  startMap("Zurich", area(CITY));
  await pause();
  dispatch({ type: "stations/rules", patch: { modes: ["metro"], spacing: 900 } });
  undo();
  release();
  await settled();
  expect($doc.get().stationRules).toMatchObject({ auto: true });
  redo();
  expect($doc.get().stationRules).toMatchObject({ modes: ["metro"], spacing: 900 });
  changeArea(area(WIDER));
  await settled();
  expect($doc.get().stationRules).toMatchObject({ modes: ["metro"], spacing: 900 });
});

// ── Sources that don't answer ──────────────────────────────────────────────

it("keeps the stations as they are when their main source fails, until it answers again", async () => {
  await start();
  const [a, b] = zones();
  dispatch({ type: "stations/edit", uids: [a.uid], patch: { name: "Mine" } });
  dispatch({ type: "stations/on", uids: [b.uid], on: false });
  const spots = () => $doc.get().stations.map(({ uid, name, enabled }) => [uid, name, enabled]);
  const before = spots();

  world.isMapUp = false;
  fakeTimers();
  changeArea(area(WIDER));
  await untilFailed("stations");
  expect(spots()).toEqual(before);
  expect(tipTexts()).toContain("The stations didn't load");

  // Still so in a map opened again.
  reopen();
  await untilFailed("stations");
  expect(spots()).toEqual(before);
  expect(tipTexts()).toContain("The stations didn't load");
  expect($missing.get().map((m) => m.key)).not.toContain("stations");

  world.isMapUp = true;
  vi.useRealTimers();
  retryJob("stations");
  await settled();
  const after = $doc.get().stations;
  expect(after.length).toBeGreaterThan(before.length);
  expect(after.every((s) => s.osmId?.startsWith("node/"))).toBe(true);
  expect(after.filter((s) => s.name === "Mine")).toHaveLength(1);
  expect(after.find((s) => s.uid === b.uid)?.enabled).toBe(false);
  expect(new Set(after.map((s) => s.osmId)).size).toBe(after.length);
  expect(tipTexts()).not.toContain("The stations didn't load");
});

it("drafts from the timetables alone, and says so also after a reload, until it was tried again", async () => {
  world.stops = grid("train", 100, [8.5, 47.35, 8.7, 47.42]);
  world.isMapUp = false;
  await start();
  const count = $doc.get().stations.length;
  expect(count).toBeGreaterThan(40);
  dispatch({ type: "stations/on", uids: [zones()[0].uid], on: false });
  const off = $doc.get().stations.find((s) => !s.enabled)!;
  const lacks = "Mapped stations didn't load";
  expect(tipTexts()).toContain(lacks);

  reopen();
  await pause();
  expect($jobs.get().stations).toBeUndefined();
  expect(tipTexts()).toContain(lacks);

  // A larger area does with the timetables, too.
  changeArea(area(WIDER));
  await settled();
  expect($doc.get().stations.length).toBeGreaterThan(count);
  expect(tipTexts()).toContain(lacks);

  world.isMapUp = true;
  reopen();
  const again = tips().find((t) => t.text === lacks)!.fix!.action;
  await (again as () => unknown)();
  await settled();
  expect(tipTexts()).not.toContain(lacks);
  const { stations } = $doc.get();
  expect(new Set(stations.map((s) => `${s.lng} ${s.lat}`)).size).toBe(stations.length);
  expect(stations.filter((s) => s.osmId?.startsWith("transitous")).map((s) => s.uid)).toEqual([
    off.uid,
  ]);
  // The question about them follows.
  expect(layerOf("rail_station")!.items.every((p) => !p.name.includes("Company"))).toBe(true);
});

it("keeps what only the timetables knew when they don't answer for a larger area", async () => {
  await start();
  const { stations } = $doc.get();
  world.areTimetablesUp = false;
  const known = stations.map((s) => [s.uid, s.importance]);
  // One that isn't on the map in OpenStreetMap.
  const only = { ...stations[0], uid: "st-transitous:x", osmId: "transitous:x", name: "Pier" };
  dispatch({
    type: "stations/fetched",
    stations: [...stations, { ...only, lng: 8.503, lat: 47.419 }],
  });
  changeArea(area(WIDER));
  await settled();
  const after = $doc.get().stations;
  const byUid = new Map(after.map((s) => [s.uid, s.importance]));
  expect(known.map(([uid]) => [uid, byUid.get(uid as string)])).toEqual(known);
  expect(after.filter((s) => s.name === "Pier")).toHaveLength(1);
  expect(after.length).toBeGreaterThan(stations.length + 1);
  expect(tipTexts()).toContain("Timetables didn't load");
});

it("doesn't exchange the bus stops on the map for those of another source", async () => {
  world.stops = [...grid("tram", 100, CITY), ...grid("bus", 2000, WIDER)];
  await start();
  setStationModes(["bus"], true);
  await settled();
  const before = $doc.get().stations.map((s) => s.uid);
  world.areTimetablesUp = false;
  fakeTimers();
  changeArea(area(WIDER));
  await untilFailed("stations");
  expect($doc.get().stations.map((s) => s.uid)).toEqual(before);
});

// ── Questions removed while they download ──────────────────────────────────

it("leaves out a question removed while the area changes, and completes it when that is undone", async () => {
  await start();
  const release = holdBack("places");
  changeArea(area(WIDER));
  await pause();
  remove("museum");
  expect($jobs.get().museum).toBeUndefined();
  release();
  await settled();
  expect(layerOf("museum")).toBeUndefined();
  undo();
  expect(namesIn("museum")).toContain("Outer Museum");
  expect(layerOf("museum")!.isOutdated).toBeUndefined();
  redo();
  expect(layerOf("museum")).toBeUndefined();
});

it("completes a question whose removal is undone before its download ends", async () => {
  await start();
  const release = holdBack("places");
  changeArea(area(WIDER));
  await pause();
  remove("museum");
  undo();
  expect($jobs.get().museum?.state).toBe("loading");
  release();
  await settled();
  expect(namesIn("museum")).toContain("Outer Museum");
});

it("leaves out a removed question after a reload, and downloads it when that is undone", async () => {
  await start();
  const release = holdBack("places", "regions");
  changeArea(area(WIDER));
  await pause();
  remove("museum");
  remove("regions:8");
  remove("regions:10");
  reopen();
  release();
  await settled();
  const keys = () => $doc.get().layers.map((l) => l.source?.key);
  expect(keys()).not.toContain("museum");
  expect(keys().filter((key) => key?.startsWith("regions"))).toEqual([]);
  for (let i = 0; i < 3; i++) undo();
  await settled();
  expect(namesIn("museum")).toContain("Outer Museum");
  for (const key of ["museum", "regions:8", "regions:10"]) {
    expect([key, layerOf(key)?.isOutdated ?? false]).toEqual([key, false]);
  }
  expect(namesIn("regions:10")!.length).toBeGreaterThan(10);
});

it("leaves out region questions removed while it is found out which regions there are", async () => {
  await start();
  expect(layerOf("regions:8")).toBeDefined();
  const release = holdBack("regions");
  changeArea(area(WIDER));
  await pause();
  remove("regions:8");
  remove("regions:10");
  // Nor may another change of the area bring them back.
  release();
  await settled();
  expect($doc.get().layers.some((l) => l.source?.key.startsWith("regions"))).toBe(false);
  undo();
  expect(layerOf("regions:10")?.isOutdated).toBeUndefined();
  expect(layerOf("regions:8")).toBeUndefined();
  undo();
  expect(layerOf("regions:8")?.isOutdated).toBeUndefined();
  redo();
  redo();
  changeArea(area([8.5, 47.35, 8.66, 47.42]));
  await settled();
  expect($doc.get().layers.some((l) => l.source?.key.startsWith("regions"))).toBe(false);
});

it("leaves out a question removed while it is downloaded again", async () => {
  await start();
  const release = holdBack("places");
  const done = loadLayer("museum");
  await pause();
  remove("museum");
  release();
  expect(await done).toBeNull();
  await settled();
  expect(layerOf("museum")).toBeUndefined();
  undo();
  expect(namesIn("museum")).toHaveLength(3);
});

it("asks about other regions only as long as the question they replace is there", async () => {
  await start();
  remove("regions:10");
  // Nothing is known about the regions of a map that was opened again.
  reopen();
  const release = holdBack("regions");
  const done = loadLayer("regions:10", { replaces: layerOf("regions:8")!.id });
  await pause();
  remove("regions:8");
  release();
  expect(await done).toBeNull();
  await settled();
  expect($doc.get().layers.some((l) => l.source?.key.startsWith("regions"))).toBe(false);
  undo();
  const [found] = $doc.get().layers.filter((l) => l.source?.key.startsWith("regions"));
  expect(found.source?.key).toBe("regions:10");

  // Also in a map that is opened again meanwhile.
  await start();
  remove("regions:10");
  const saved = structuredClone($doc.get());
  const replaces = saved.layers.find((l) => l.source?.key === "regions:8")!.id;
  openDoc({ ...saved, downloads: [{ key: "regions:10", name: "Ward", replaces }] });
  await settled();
  const keys = $doc.get().layers.flatMap((l) => l.source?.key ?? []);
  expect(keys.filter((key) => key.startsWith("regions"))).toEqual(["regions:10"]);
});

it("brings nothing of a map into the one opened after it", async () => {
  await start();
  const release = holdBack("places");
  const done = loadLayer("museum");
  changeArea(area(WIDER));
  await pause();
  const other = {
    ...structuredClone($doc.get()),
    mapId: "other",
    layers: [],
    downloads: undefined,
  };
  openDoc(other);
  release();
  expect(await done).toBeNull();
  await pause(200);
  expect($doc.get()).toBe(other);
  expect($jobs.get()).toEqual({});
});

it("finds the train stations for an area that isn't on screen any more", async () => {
  world.stops = grid("train", 100, [8.5, 47.35, 8.7, 47.42]);
  const release = holdBack("stations");
  startMap("Zurich", area(CITY));
  await pause();
  changeArea(area([8.5, 47.35, 8.61, 47.42]));
  await pause();
  release();
  await settled();
  undo();
  await settled();
  expect(namesIn("rail_station")).toHaveLength($doc.get().stations.length);
});
