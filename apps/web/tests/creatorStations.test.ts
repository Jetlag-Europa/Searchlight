// Joining what OpenStreetMap and the timetables have, with stops as they had them in December 2026.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { StationTypeId } from "@/lib/creator/presets";
import { loadStations } from "@/lib/creator/sources/stations";
import { addLines, mergeStops, modesOf } from "@/lib/creator/sources/stations/merge";
import { withoutPlatforms } from "@/lib/creator/sources/stations/names";
import type { Line, StationSource, Stop } from "@/lib/creator/sources/stations/source";
import { timetables } from "@/lib/creator/sources/stations/timetables";

import { fetchContext, stubServices } from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

type Row = [name: string, lng: number, lat: number, modes: StationTypeId[], more?: Partial<Stop>];
const { signal } = new AbortController();

/** The names of the stops that became one station, for each station. */
async function merged(town: string, mapped: Row[], scheduled: Row[]) {
  const toStops = (rows: Row[], isScheduled: boolean) =>
    withoutPlatforms(
      rows.map(
        ([name, lng, lat, modes, more], i): Stop => ({
          ref: `${isScheduled ? "T" : "O"}${i}`,
          ...{ name, lng, lat, modes, isScheduled, ...more },
        }),
      ),
    );
  const stations = await mergeStops(
    [toStops(mapped, false), toStops(scheduled, true)],
    [town],
    signal,
  );
  return stations.map((s) => ({ names: s.members.map((m) => m.name), modes: modesOf(s) }));
}
const namesIn = (stations: Awaited<ReturnType<typeof merged>>) => stations.map((s) => s.names);

describe("one station from several stops", () => {
  it("Taipei: railway, high-speed and metro halls with names in two spellings", async () => {
    const stations = await merged(
      "臺北市",
      [
        ["臺北", 121.517, 25.04793, ["rail"], { wikidata: "Q700588" }],
        ["台北", 121.51705, 25.04755, ["rail"], { wikidata: "Q700588" }],
        ["台北車站", 121.51747, 25.04624, ["metro"], { wikidata: "Q700588" }],
      ],
      [
        ["台北", 121.51698, 25.04767, ["rail"]],
        ["台北車站", 121.51742, 25.04631, ["metro"]],
        ["臺北", 121.51711, 25.04775, ["rail"]],
      ],
    );
    expect(stations).toHaveLength(1);
    expect(stations[0].modes).toEqual(["rail", "metro"]);
  });

  it("Tokyo: Shinjuku in two scripts, but not its neighbour", async () => {
    const stations = await merged(
      "東京",
      [
        ["新宿", 139.70051, 35.69026, ["rail"], { altNames: ["Shinjuku"] }],
        ["新宿", 139.7006, 35.69223, ["metro"], { altNames: ["Shinjuku"] }],
        ["新宿三丁目", 139.70409, 35.6912, ["metro"], { altNames: ["Shinjuku-sanchome"] }],
      ],
      [["新宿 Shinjuku", 139.69972, 35.68998, ["rail", "metro"]]],
    );
    expect(namesIn(stations)).toEqual([["新宿", "新宿", "新宿 Shinjuku"], ["新宿三丁目"]]);
  });

  it("London: a terminus and its Underground, but Bank and Cannon Street are two", async () => {
    const stations = await merged(
      "London",
      [
        ["Bank", -0.08938, 51.5131, ["suburban", "metro"], { wikidata: "Q806704" }],
        ["Cannon Street", -0.09036, 51.51138, ["metro"], { wikidata: "Q800615" }],
      ],
      [
        ["Cannon Street Underground Station", -0.09043, 51.51151, ["metro"]],
        ["Bank DLR Station", -0.08851, 51.51323, ["metro"]],
        ["London Cannon Street", -0.09029, 51.51138, ["rail"]],
      ],
    );
    expect(namesIn(stations).map((names) => names.sort())).toEqual([
      ["Bank", "Bank DLR Station"],
      ["Cannon Street", "Cannon Street Underground Station", "London Cannon Street"],
    ]);
  });

  it("London, Oslo, Paris: stations of one name that are a walk apart, and two metros of one", async () => {
    const stations = await merged(
      "",
      [
        ["Bethnal Green", -0.0596, 51.5239, ["rail"], { wikidata: "Q2700931" }],
        ["Bethnal Green", -0.0548, 51.5272, ["metro"], { wikidata: "Q831397" }],
        ["Nydalen", 10.7717, 59.9518, ["rail"], { wikidata: "Q3915455" }],
        ["Nydalen", 10.7662, 59.9493, ["metro"], { wikidata: "Q7071036" }],
        ["23rd Street", -73.98929, 40.74111, ["metro"], { wikidata: "Q1" }],
        ["23rd Street", -73.98659, 40.73986, ["metro"], { wikidata: "Q2" }],
        // Two items, but one station.
        ["Invalides", 2.313837, 48.862826, ["rail"], { wikidata: "Q2208443" }],
        ["Invalides", 2.314497, 48.860172, ["metro"], { wikidata: "Q1528456" }],
      ],
      [
        ["Bethnal Green Underground Station", -0.0555, 51.5272, ["metro"]],
        ["Bethnal Green", -0.0596, 51.5239, ["rail"]],
      ],
    );
    expect(namesIn(stations).map((names) => names.sort())).toEqual([
      ["Nydalen"],
      ["Nydalen"],
      ["Invalides", "Invalides"],
      ["23rd Street"],
      ["23rd Street"],
      ["Bethnal Green", "Bethnal Green"],
      ["Bethnal Green", "Bethnal Green Underground Station"],
    ]);
  });

  it("Paris: Montparnasse with its far metro, but not the two Michel-Ange", async () => {
    const stations = await merged(
      "Paris",
      [
        ["Paris Montparnasse", 2.3191, 48.8401, ["rail"], { wikidata: "Q631114" }],
        ["Montparnasse-Bienvenüe", 2.3241, 48.8439, ["metro"], { wikidata: "Q764465" }],
        ["Montparnasse-Bienvenüe", 2.3203, 48.8421, ["metro"], { wikidata: "Q764465" }],
        [
          "Michel-Ange - Molitor",
          2.2611,
          48.845,
          ["metro"],
          { altNames: ["米歇尔-昂热-莫利托站"] },
        ],
        [
          "Michel-Ange - Auteuil",
          2.2642,
          48.848,
          ["metro"],
          { altNames: ["米歇尔-昂热-欧特伊站"] },
        ],
      ],
      [["Gare Montparnasse", 2.3193, 48.8407, ["rail", "metro"]]],
    );
    expect(stations.map((s) => s.names.length).sort()).toEqual([1, 1, 4]);
  });

  it("Kraków: the poles of a stop", async () => {
    const others = Array.from(
      "abcdefghij",
      (letter, i): Row => [`Stop ${letter} 01`, 19.9 + i / 100, 50, ["tram"]],
    );
    const stations = await merged(
      "Kraków",
      [
        ["Białucha 02", 19.9773, 50.06763, ["tram"]],
        ["Białucha 01", 19.97792, 50.06782, ["tram"]],
        ...others,
      ],
      [["Białucha", 19.97799, 50.06784, ["tram"]]],
    );
    expect(namesIn(stations)).toContainEqual(["Białucha", "Białucha", "Białucha"]);
  });

  it.each([
    ["light rail on the map, a tram in the timetable", "suburban", "tram"],
    ["the other way round", "tram", "suburban"],
  ] as const)("Boston: %s", async (_, mapped, scheduled) => {
    const stations = await merged(
      "Boston",
      [["BU East", -71.10431, 42.34973, [mapped]]],
      [["Boston University East", -71.10389, 42.34974, [scheduled]]],
    );
    expect(namesIn(stations).map((names) => names.sort())).toEqual([
      ["BU East", "Boston University East"],
    ]);
  });
});

it("counts the traffic for the station the stop is in front of, not for another of its name", async () => {
  const stop = (name: string, lng: number, extra: Partial<Stop>): Stop => ({
    ...{ ref: name, name, lng, lat: 51.4925, modes: ["metro"], ...extra },
  });
  // Hammersmith's two stations are 250 m apart, the timetable has one stop for both.
  const mapped = [
    stop("Hammersmith (District line)", -0.2236, { wikidata: "Q1" }),
    stop("Hammersmith (Circle line)", -0.2272, { wikidata: "Q2" }),
  ];
  const scheduled = [stop("Hammersmith Bus Station", -0.2231, { importance: 1 })];
  const stations = await mergeStops([mapped, scheduled], [], signal);
  expect(stations.map((s) => s.members.map((m) => m.name)).sort()).toEqual([
    ["Hammersmith (Circle line)"],
    ["Hammersmith (District line)", "Hammersmith Bus Station"],
  ]);
});

it("notes lines on the station of their kind rather than on a closer one", async () => {
  const stop = (name: string, lng: number, mode: StationTypeId): Stop => ({
    ...{ ref: name, name, lng, lat: 47, modes: [mode] },
  });
  const stations = await mergeStops(
    [[stop("Hall", 8.5, "metro"), stop("Kerb", 8.5012, "tram")]],
    [],
    signal,
  );
  await addLines(
    stations,
    [{ names: ["4"], mode: "tram", stops: [{ lng: 8.5005, lat: 47 }] }],
    signal,
  );
  const lines = Object.fromEntries(stations.map((s) => [s.members[0].name, [...s.lines]]));
  expect(lines).toEqual({ Hall: [], Kerb: ["4"] });
});

it("leaves out steam trains and junctions, where the map and the timetables have the other trains", async () => {
  const stop = (name: string, lng: number, isScheduled = false): Stop => ({
    ...{ ref: `${name} ${isScheduled}`, name, lng, lat: 47.38, modes: ["rail"], isScheduled },
  });
  const line = (lng: number, isUnnumbered: boolean): Line => ({
    ...{ names: [], isUnnumbered, mode: "rail", stops: [{ lng, lat: 47.38 }] },
  });
  const stops = [stop("Main", 8.51), stop("Hill", 8.53), stop("Steam", 8.55), stop("New", 8.57)];
  const lines = [line(8.51, true), line(8.53, true), line(8.55, true), line(8.57, false)];
  const unserved = async (...scheduled: Stop[]) => {
    const mapped: StationSource = { name: "Mapped", load: async () => ({ stops, lines }) };
    const timetable: StationSource = { name: "T", load: async () => ({ stops: scheduled }) };
    const found = await loadStations(fetchContext(), false, [mapped, timetable]);
    return found.flatMap((s) => (s.unserved ? [s.name] : []));
  };
  const [main, hill] = stops.map((s) => stop(s.name, s.lng, true));
  expect(await unserved(main, hill, stop("Km 11,000", 8.59, true))).toEqual(["Km 11,000", "Steam"]);
  expect(await unserved(main)).toEqual([]);
});

it("takes a stop without a timetable for what the others on its light rail line are", async () => {
  const kinds = async (scheduled: StationTypeId) => {
    const stop = (name: string, lng: number, mode: StationTypeId, isScheduled = false): Stop => ({
      ...{ ref: `${name} ${isScheduled}`, name, lng, lat: 47.38, modes: [mode], isScheduled },
    });
    const mapped = [8.51, 8.53, 8.55].map((lng, i) => stop("ABC"[i], lng, "suburban"));
    const stations = await mergeStops(
      [mapped, [stop("A", 8.51, scheduled, true), stop("B", 8.53, scheduled, true)]],
      [],
      signal,
    );
    await addLines(stations, [{ names: ["E"], mode: "suburban", stops: mapped }], signal);
    return stations.map((s) => modesOf(s).join());
  };
  expect(await kinds("tram")).toEqual(["tram", "tram", "tram"]);
  expect(await kinds("metro")).toEqual(["metro", "metro", "metro"]);
  expect(await kinds("suburban")).toEqual(["suburban", "suburban", "suburban"]);
});

it("ranks trams the same whether buses are loaded or not", async () => {
  const stop = (name: string, lng: number, mode: StationTypeId, importance?: number): Stop => ({
    ...{ ref: `${name} ${mode} ${importance}`, name, lng, lat: 47.38, modes: [mode] },
    ...(importance && { importance, isScheduled: true }),
  });
  const mapped = [stop("Hall", 8.51, "tram"), stop("Zoo", 8.53, "tram")];
  const source: StationSource = {
    name: "Mapped",
    load: async () => ({ stops: [...mapped, stop("Hall", 8.51, "tram", 0.1)] }),
    // Buses run instead of the trams to the zoo.
    buses: {
      priority: 1,
      load: async () => [stop("Hall", 8.51, "bus", 0.9), stop("Zoo", 8.53, "bus", 0.9)],
    },
  };
  const lines: Line[] = [{ names: ["4"], mode: "tram", stops: [{ lng: 8.51, lat: 47.38 }] }];
  const trams = async (withBuses: boolean) => {
    const known: StationSource = { name: "Lines", load: async () => ({ stops: [], lines }) };
    const found = await loadStations(fetchContext(), withBuses, [source, known]);
    return found
      .filter((s) => s.modes?.includes("tram") && !s.unserved)
      .map((s) => [s.name, s.importance]);
  };
  expect(await trams(false)).toEqual([["Hall", 0.1]]);
  expect(await trams(true)).toEqual([["Hall", 0.1]]);
});

it("takes the buses of the first source that has any, and bus stations of the others", async () => {
  const stops = (ref: string, lng: number): Promise<Stop[]> =>
    Promise.resolve([{ ref, name: ref, lng, lat: 47.38, modes: ["bus"], isScheduled: true }]);
  const city: StationSource = {
    name: "City buses",
    buses: { priority: 1, load: () => stops("City", 8.52) },
  };
  const mapped: StationSource = {
    name: "Mapped",
    load: async () => ({ stops: [] }),
    buses: {
      priority: 2,
      load: () => stops("Pole", 8.54),
      loadStations: () => stops("Terminal", 8.56),
    },
  };
  const down: StationSource = {
    name: "Timetables",
    buses: { priority: 0, load: () => Promise.reject(new Error("down")) },
  };
  const lacks = vi.fn();
  const names = async (...sources: StationSource[]) =>
    (await loadStations(fetchContext({ lacks }), true, sources)).map((s) => s.name);
  expect(await names(mapped, city)).toEqual(["City", "Terminal"]);
  expect(await names(mapped)).toEqual(["Pole"]);
  expect(lacks).not.toHaveBeenCalled();
  expect(await names(mapped, down, city)).toEqual(["City", "Terminal"]);
  expect(lacks).toHaveBeenCalledWith("Timetables");
});

describe("timetables", () => {
  const load = async (...stops: object[]) => {
    stubServices({ other: () => stops });
    return (await timetables.load(fetchContext())).stops;
  };
  const at = { lat: 47.38, lon: 8.54 };

  it("reads what stops where", async () => {
    const stops = await load(
      {
        ...at,
        name: " Zürich HB ",
        stopId: "a",
        modes: ["REGIONAL_RAIL", "BUS"],
        importance: 0.07,
      },
      { ...at, name: "Frente Al 7401", stopId: "d", modes: ["TRAM"] },
      { ...at, name: "Only a bus", stopId: "e", modes: ["BUS"] },
      { ...at, stopId: "nameless", modes: ["TRAM"] },
    );
    expect(stops.map((s) => [s.ref, s.name, s.modes.join(), s.importance])).toEqual([
      ["transitous:a", "Zürich HB", "rail", 0.07],
      ["transitous:d", "Frente Al 7401", "tram", 0],
    ]);
  });
  it("isn't waited for twice when it hangs", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() - 60_000);
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    const fetched = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("aborted"));
    await expect(timetables.load(fetchContext())).rejects.toThrow("no answer");
    await expect(timetables.buses.load(fetchContext())).rejects.toThrow("still no answer");
    expect(fetched).toHaveBeenCalledTimes(1);
    clock.mockRestore();
    expect(await load({ ...at, name: "City", stopId: "a", modes: ["TRAM"] })).toHaveLength(1);
  });

  it("names bus stops after their crossing when their name says too little", async () => {
    const rows = [
      ["TRES CRUCES", "Daniel Munoz y Acevedo Diaz"],
      ["C.MA. RAMIREZ", "Nuevos Accesos y Carlos Ma. Ramirez"],
      ["GARIBALDI", "Gral. Flores y Garibaldi"],
      ["GARIBALDI", "8 de Octubre y Garibaldi"],
      ["P.7 R.102", undefined],
    ];
    const stops = rows.map(([name, description], i) => ({
      ...{ ...at, name, description, stopId: `${i}`, modes: ["BUS"] },
    }));
    stubServices({ other: () => stops });
    const found = await timetables.buses.load(fetchContext());
    expect(found.map((s) => s.name)).toEqual([
      "TRES CRUCES",
      "Nuevos Accesos y Carlos Ma. Ramirez",
      "Gral. Flores y Garibaldi",
      "8 de Octubre y Garibaldi",
      "P.7 R.102",
    ]);
  });
});
