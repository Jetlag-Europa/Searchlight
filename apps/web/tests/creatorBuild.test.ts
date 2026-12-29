import type { PlayAreaFeatureCollection } from "@searchlight/shared";
import { afterEach, beforeAll, expect, it, vi } from "vitest";

import { checkGameQuality } from "@/game-definition/inspect";
import {
  changeArea,
  findNearest,
  keepDownloading,
  knownCount,
  retryJob,
  retryMissing,
  setEnglishNames,
  setStationModes,
  startMap,
  stopBuild,
} from "@/lib/creator/build/build";
import { $missing } from "@/lib/creator/build/missing";
import { chooseStations, newDoc, sizeOf } from "@/lib/creator/build/settings";
import { assembleGame } from "@/lib/creator/derive";
import { showDistance } from "@/lib/creator/distance";
import { $jobs, $lateJobs, $openJobs, $replaced } from "@/lib/creator/jobs";
import { playAreaBounds } from "@/lib/creator/playArea";
import { convertDistanceUnit, type StationTypeId } from "@/lib/creator/presets";
import { fromParts, noteChange } from "@/lib/creator/sources/parts";
import { curateStations } from "@/lib/creator/state/curate";
import { $doc, dispatch, openDoc, undo } from "@/lib/creator/state/store";

import {
  box,
  osmNode,
  qlever,
  rectanglePlayArea,
  station,
  stubServices,
  zurich,
} from "./helpers/creatorFixtures";

beforeAll(keepDownloading);
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const PRIORITY: Partial<Record<StationTypeId, number>> = { rail: 6, metro: 4, tram: 3, bus: 1 };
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
  chooseStations(stations, "medium", zurich(), hasBuses, "meters");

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
    radius: 0.5,
  });
  const { rules } = chooseStations([], "medium", zurich(), true, "miles");
  expect(showDistance(convertDistanceUnit(rules.spacing, "meters", "miles"), "miles")).toMatch(
    /^0\.\d5? mi$/,
  );
});

it("keeps a well-known terminus next to a busier station", () => {
  const line = row("rail", 30, 47.36).map((s) => ({ ...s, importance: 1 }));
  const terminus = { ...line[5], uid: "terminus", importance: 0, wikipedias: 30 };
  const rules = { modes: ["rail" as const], spacing: 5000, keepRail: false };
  const kept = curateStations([...line, terminus], rules, zurich()).filter((s) => s.enabled);
  expect(kept.map((s) => s.uid)).toContain("terminus");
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

it("keeps the metros of a big city: trams go first, and then never the busiest", () => {
  const metro = [
    ...row("metro", 132, 47.351),
    ...row("metro", 132, 47.355).map((s) => ({ ...s, uid: `b${s.uid}` })),
  ];
  const trams = row("tram", 132, 47.39);
  expect(zones([...metro, ...trams]).rules).toMatchObject({
    modes: ["rail", "suburban", "metro"],
    keepRail: true,
  });
  const many = [
    ...metro,
    ...trams.map((s) => ({ ...s, modes: ["metro" as const], modePriority: 4 })),
  ];
  const busiest = many.map((s, i) => ({ ...s, importance: i > 40 && i < 50 ? 1 : 0 }));
  const { rules } = zones(busiest);
  expect(rules.keepRail).toBe(false);
  const chosen = curateStations(busiest, rules, zurich()).filter((s) => s.enabled);
  expect(chosen.filter((s) => s.importance === 1)).toHaveLength(9);
  expect(chosen.length).toBeLessThan(300);
});

it("keeps the busiest tram stops, but not those beside a train station", () => {
  const stop = (uid: string, lng: number, importance: number, mode: "rail" | "tram") => ({
    ...row(mode, 1, 47.38)[0],
    ...{ uid, name: uid, lng, importance },
  });
  // Trams stop at each of them, too.
  const trains = Array.from({ length: 30 }, (_, i) => ({
    ...stop(`rail${i}`, 8.4 + i * 0.01, 99, "rail"),
    modes: ["rail" as const, "tram" as const],
  }));
  const trams = Array.from({ length: 30 }, (_, i) =>
    stop(`tram${i}`, 8.4 + i * 0.01 + 0.006, 1, "tram"),
  );
  const all = [
    ...trains,
    ...trams,
    stop("beside", 8.4005, 50, "tram"),
    stop("busy", 8.4145, 40, "tram"),
  ];
  const rules = { modes: ["rail" as const, "tram" as const], spacing: 600, keepRail: true };
  const chosen = curateStations(all, rules, null).filter(
    (s) => s.enabled && !s.modes?.includes("rail"),
  );
  expect(chosen.map((s) => s.uid)).toContain("busy");
  expect(chosen.map((s) => s.uid)).not.toContain("beside");
});

it("switches zones and train stations between English and local names together", async () => {
  const stops = Array.from({ length: 12 }, (_, i) =>
    osmNode(i, 8.505 + i * 0.007, 47.36 + (i % 4) * 0.015, {
      ...{ railway: "station", train: "yes" },
      ...{ name: `站${"甲乙丙丁戊己庚辛壬癸子丑"[i]}`, "name:en": `Stop ${"abcdefghijkl"[i]}` },
    }),
  );
  stubServices({
    overpass: (query) => ({ elements: query.includes("railway") ? stops : [] }),
    other: (url) => (url.includes("transitous") ? [] : { features: [] }),
  });
  startMap("Zurich", zurich());
  await vi.waitFor(() => expect(stateOf("rail_station")).toBe("done"));
  const names = () => {
    const { stations, layers } = $doc.get();
    return [stations, layers.find((l) => l.source?.key === "rail_station")!.items].map((items) =>
      items.map((s) => s.name).sort(),
    );
  };
  // One switch is one step, however many kinds of trains there are.
  const [before] = names();
  setStationModes(["rail", "suburban"], false);
  expect(zonesNow()).toBe(0);
  undo();
  expect(zonesNow()).toBe(before.length);

  for (const on of [true, false]) {
    await setEnglishNames(on);
    const [zones, trains] = names();
    expect(zones[0]).toBe(on ? "Stop a" : "站丁");
    expect(trains).toEqual(zones);
  }
});

it("asks about all train stations, also when the zones are from a list", async () => {
  const stops = [8.51, 8.53, 8.55].map((lng, i) =>
    osmNode(i, lng, 47.37, { railway: "station", train: "yes", name: `Stop ${"abc"[i]}` }),
  );
  stubServices({
    overpass: (query) => ({ elements: query.includes("railway") ? stops : [] }),
    other: (url) => (url.includes("transitous") ? [] : { features: [] }),
  });
  const own = { uid: "own", name: "Mine", lng: 8.54, lat: 47.36, enabled: true, custom: true };
  startMap("Zurich", zurich(), { stations: [own] });
  await vi.waitFor(() => expect(stateOf("rail_station")).toBe("done"));
  const { stations, layers } = $doc.get();
  expect(stations).toHaveLength(1);
  expect(layers.find((l) => l.source?.key === "rail_station")!.items).toHaveLength(3);
});

it("asks only for what was added to an area, however its border was drawn again", async () => {
  const askedFor = async (area: PlayAreaFeatureCollection) => {
    const boxes: number[][] = [];
    await fromParts(
      area,
      async (part) => {
        boxes.push(playAreaBounds(part).map((n) => Math.round(n * 100) / 100));
        return [];
      },
      String,
    );
    return boxes;
  };
  const wider = rectanglePlayArea([8.5, 47.3503, 8.64, 47.42]);
  noteChange(zurich(), wider);
  expect(await askedFor(wider)).toEqual([
    [8.5, 47.35, 8.6, 47.42],
    [8.6, 47.35, 8.64, 47.42],
  ]);
  const smaller = rectanglePlayArea([8.5, 47.35, 8.62, 47.42]);
  noteChange(wider, smaller);
  expect(await askedFor(smaller)).toHaveLength(2);
  const elsewhere = rectanglePlayArea([8.62, 47.35, 8.9, 47.42]);
  noteChange(wider, elsewhere);
  expect(await askedFor(elsewhere)).toEqual([[8.62, 47.35, 8.9, 47.42]]);
});

const LAKE = box(8.52, 47.4, 8.53, 47.41).map(([lon, lat]) => ({ lon, lat }));
const answers = (overpass: () => unknown[] | undefined) =>
  stubServices({
    overpass: (query) => {
      const elements = query.includes("tourism")
        ? overpass()
        : query.includes("natural=water")
          ? [{ type: "way", id: 9, tags: { natural: "water", name: "Lake" }, geometry: LAKE }]
          : [];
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
  osmNode(1, 8.54, 47.37, { tourism: "museum", name: "Kunstmuseum" }),
  osmNode(2, 8.55, 47.38, { tourism: "museum", name: "Landesmuseum" }),
  osmNode(3, 8.65, 47.38, { tourism: "museum", name: "Further away", website: "x" }),
];
const stateOf = (key: string) => $jobs.get()[key]?.state;
const zonesNow = () => $doc.get().stations.filter((s) => s.enabled).length;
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
  await vi.waitFor(() => expect(stateOf("water")).toBe("done"));
  const built = assembleGame($doc.get());
  if (!built.ok) throw new Error(built.errors.join());
  // Nor would the importer complain, as it did about lakes nobody can stand in.
  const issues = await checkGameQuality(built.definition);
  expect(issues.filter((issue) => issue.level === "error" || issue.strict)).toEqual([]);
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

it("knows which questions are still for the area before, until they are downloaded", async () => {
  let isUp = true;
  answers(() => (isUp ? museums : undefined));
  startMap("Zurich", zurich());
  await vi.waitFor(() => expect($openJobs.get()).toBe(0));
  await vi.waitFor(() => expect($lateJobs.get()).toEqual([]));
  const missing = $missing.get().length;
  isUp = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  changeArea(rectanglePlayArea([8.5, 47.35, 8.7, 47.42]));
  for (let i = 0; i < 300 && stateOf("museum") !== "failed"; i++)
    await vi.advanceTimersByTimeAsync(500);
  const { id } = $doc.get().layers.find((l) => l.name === "Museum")!;
  expect($missing.get()).toContainEqual({ key: "museum", name: "Museum", layerId: id });
  isUp = true;
  retryMissing();
  for (let i = 0; i < 300 && $openJobs.get() > 0; i++) await vi.advanceTimersByTimeAsync(500);
  expect($missing.get()).toHaveLength(missing);
  expect($doc.get().layers.find((l) => l.name === "Museum")?.items).toHaveLength(3);
});

it("goes on with what a saved map still waited for, but not with what was stopped", async () => {
  answers(() => museums);
  startMap("Zurich", zurich());
  // As it is saved when the page closes at once, and read again in another one.
  const saved = structuredClone($doc.get());
  expect(saved.downloads?.length).toBeGreaterThan(5);
  openDoc(saved);
  await vi.waitFor(() => expect(stateOf("museum")).toBe("done"));
  await vi.waitFor(() => expect($doc.get().stations.length).toBe(50));
  await vi.waitFor(() => expect($doc.get().downloads?.every((d) => d.none)).toBe(true));

  startMap("Zurich", zurich());
  stopBuild();
  expect($doc.get().downloads).toEqual([]);
  openDoc(structuredClone($doc.get()));
  expect($jobs.get()).toEqual({});
});

it("chooses stations anew for another area, unless the user chose how", async () => {
  answers(() => museums);
  startMap("Zurich", zurich());
  await vi.waitFor(() => expect($doc.get().stations.length).toBe(50));
  expect($doc.get().stationRules).toMatchObject({ auto: true });
  const small = rectanglePlayArea([8.5, 47.35, 8.53, 47.38]);
  changeArea(small);
  await vi.waitFor(() => expect(stateOf("stations")).toBe("done"));
  // Too few trams there, so more kinds of transport are let in.
  expect($doc.get().stationRules.modes).toContain("bus");

  dispatch({ type: "stations/rules", patch: { modes: ["tram"], spacing: 700 } });
  changeArea(zurich());
  await vi.waitFor(() => expect(stateOf("stations")).toBe("done"));
  expect($doc.get().stationRules).toMatchObject({ modes: ["tram"], spacing: 700 });
});

it("keeps the kinds of transport chosen while the buses still load", async () => {
  answers(() => museums);
  const stop = $doc.listen(({ stations }) => {
    if (stations.length === 0) return;
    stop();
    dispatch({ type: "stations/rules", patch: { modes: ["metro"] } });
  });
  startMap("Zurich", rectanglePlayArea([8.5, 47.35, 8.53, 47.38]));
  await vi.waitFor(() => expect(stateOf("stations")).toBe("done"));
  expect($doc.get().stationRules.modes).toEqual(["metro"]);
});

it("doesn't say there are no train stations when the stations didn't load", async () => {
  let isUp = false;
  answers(() => museums);
  const working = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const isStations = /transitous|railway/.test(`${String(input)} ${String(init?.body)}`);
    return isStations && !isUp ? new Response("busy", { status: 503 }) : working(input, init);
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
  startMap("Zurich", zurich());
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 300 && !done(); i++) await vi.advanceTimersByTimeAsync(500);
  };
  await until(() => stateOf("rail_station") === "failed");
  expect([stateOf("stations"), stateOf("rail_station")]).toEqual(["failed", "failed"]);
  isUp = true;
  retryJob("stations");
  await until(() => stateOf("rail_station") === "none");
  expect([stateOf("stations"), stateOf("rail_station")]).toEqual(["done", "none"]);
});

it("drafts no question nearly everyone answers alike, but adds it when asked to", async () => {
  // One of the two is far from everything.
  const [near] = museums;
  const far = osmNode(4, 8.5995, 47.4195, { tourism: "museum", name: "Far Museum" });
  answers(() => [near, { ...far, lon: 8.59995, lat: 47.41999 }]);
  startMap("Zurich", zurich());
  await vi.waitFor(() => expect(stateOf("museum")).toBe("done"));
  expect($doc.get().layers.find((l) => l.name === "Museum")?.enabledFor).toEqual(["measuring"]);
});

it("is ready without the borders of a whole country, which come when they come", async () => {
  answers(() => []);
  startMap("Country", rectanglePlayArea([6, 46, 8, 47.5]));
  const jobs = $jobs.get();
  expect(Object.keys(jobs).filter((key) => jobs[key].isLate)).toEqual([
    "water",
    "coastline",
    "international-border",
    "high-speed-line",
  ]);
  await vi.waitFor(() => expect($openJobs.get()).toBe(0));
  await vi.waitFor(() => expect($lateJobs.get()).toEqual([]));
});

it("finds the nearest airport outside", async () => {
  const airport = { aeroway: "aerodrome", iata: "ZRH", name: "Zurich Airport" };
  answers(() => []);
  startMap("Zurich", zurich());
  const military = { ...airport, name: "Dübendorf Airport", "aerodrome:type": "military" };
  const elements = [
    osmNode(1, 8.7, 47.38, { ...airport, "aerodrome:type": "military/public" }),
    osmNode(2, 8.65, 47.38, military),
  ];
  stubServices({ overpass: () => ({ elements }) });
  const nearest = await findNearest("airport", new AbortController().signal);
  expect(nearest).toMatchObject({ name: "Zurich Airport", marginKm: 9 });
  expect(nearest?.km).toBeCloseTo(7.5, 1);
});

it("keeps the questions about regions when the area changes, and never adds a double", async () => {
  const strip = (w: number, e: number) =>
    `POLYGON((${box(w, 47.35, e, 47.42)
      .map((p) => p.join(" "))
      .join(",")}))`;
  // The larger area has counties, too, with the borders of the boroughs.
  const boroughs = [8.5, 8.552, 8.604, 8.656].map((w, i) => ({
    ...{ s: `relation/${i + 1}`, name: `Borough ${"ABCD"[i]}`, level: "8" },
    wkt: strip(w, w + 0.052),
  }));
  const wards = Array.from("abcdefghijklmnop", (letter, i) => ({
    ...{ s: `relation/${i + 20}`, name: `Ward ${letter}`, level: "10" },
    wkt: strip(8.5 + i * 0.013, 8.513 + i * 0.013),
  }));
  const counties = boroughs.map((b, i) => ({ ...b, s: `relation/${i + 60}`, level: "6" }));
  answers(() => museums);
  const working = vi.mocked(fetch).getMockImplementation()!;
  let isLarger = false;
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    const form = new URLSearchParams(String(init?.body ?? ""));
    const query = form.get("query") ?? "";
    const all = [...boroughs, ...wards, ...(isLarger ? counties : [])];
    if (query.includes("?border_type")) {
      return qlever(...all.map(({ s, level }) => ({ s, level, area: "4000000", iso: "XX-1" })));
    }
    const level = /admin_level (\d+)/.exec(query)?.[1];
    if (level) return qlever(...all.filter((r) => r.level === level));
    const isAboutRegions = form.get("data")?.includes("admin_level");
    return isAboutRegions ? new Response("busy", { status: 503 }) : working(input, init);
  });
  const regions = () =>
    $doc.get().layers.flatMap((l) => (l.source?.key.startsWith("regions:") ? [l.source.key] : []));

  startMap("Zurich", rectanglePlayArea([8.5, 47.35, 8.656, 47.42]));
  await vi.waitFor(() => expect(regions()).toEqual(["regions:8", "regions:10"]));
  await vi.waitFor(() => expect($openJobs.get()).toBe(0));
  $replaced.set(null);
  isLarger = true;
  changeArea(rectanglePlayArea([8.5, 47.35, 8.708, 47.42]));
  await vi.waitFor(() => expect($doc.get().layers[0].items).toHaveLength(4));
  await vi.waitFor(() => expect($openJobs.get()).toBe(0));
  expect(regions()).toEqual(["regions:8", "regions:10"]);
  expect($replaced.get()).toBeNull();
});
