import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  chooseFareZones,
  findStations,
  fitAreaToFareZones,
  keepDownloading,
  setEnglishNames,
  setStationModes,
} from "@/lib/creator/build/build";
import { newDoc } from "@/lib/creator/build/settings";
import { fareZonesOf, fareZonesText } from "@/lib/creator/fareZones";
import { $jobs } from "@/lib/creator/jobs";
import { playAreaBounds } from "@/lib/creator/playArea";
import { fareNetworksIn, lookUpFareZones, stopsInZones } from "@/lib/creator/sources/fareZones";
import { type FareZone, loadFareStops } from "@/lib/creator/sources/fareZones/service";
import { curateStations } from "@/lib/creator/state/curate";
import { type CreatorDoc, reduce } from "@/lib/creator/state/doc";
import { $doc, dispatch, openDoc, undo } from "@/lib/creator/state/store";
import { stationChoice } from "@/lib/creator/stationChoice";

import {
  type FareNetworkStub,
  fetchContext,
  rectanglePlayArea,
  station,
  stubFetch,
  stubServices,
  ZURICH_BOUNDS,
  zurich,
} from "./helpers/creatorFixtures";

afterEach(() => vi.restoreAllMocks());

const { signal } = new AbortController();
const zone = (network: string, code: string): FareZone => ({
  id: `${network.toLowerCase()}:${code}`,
  network,
  code,
});

/** Zones 1 and 2 of ZVV with these stops. */
const zvv = (stops: FareNetworkStub["stops"], more: Partial<FareNetworkStub> = {}) => ({
  ...{
    id: "zvv",
    name: "ZVV",
    zones: [
      { id: "1", code: "1", name: "Zürich" },
      { id: "2", code: "2" },
    ],
    stops,
  },
  ...more,
});

describe("the service", () => {
  it("has the stops of a network with their zones, in the order of the network", async () => {
    const zones = [
      { id: "p", code: "+" },
      { id: "2b", code: "2B'" },
      { id: "core", name: "Core" },
    ];
    stubServices({
      fareZones: [zvv([["Stettbach", 8.5961, 47.3972, ["p", "core"], ["rail"]]], { zones })],
    });
    expect(await loadFareStops("zvv", "stations", signal)).toMatchObject({
      zones: [
        { id: "zvv:p", network: "ZVV", code: "+" },
        { id: "zvv:2b", network: "ZVV", code: "2B'" },
        { id: "zvv:core", network: "ZVV", name: "Core" },
      ],
      stops: [{ name: "Stettbach", lng: 8.5961, lat: 47.3972, zones: ["zvv:p", "zvv:core"] }],
    });
  });

  it("is only asked for the networks in the play area", async () => {
    const calls = stubServices({
      fareZones: [zvv([]), zvv([], { id: "london", bounds: [-0.6, 51.2, 0.3, 51.7] })],
    });
    expect((await fareNetworksIn(zurich(), signal)).map((n) => n.id)).toEqual(["zvv"]);
    expect(await fareNetworksIn(rectanglePlayArea([2.2, 48.8, 2.4, 48.9]), signal)).toEqual([]);
    await lookUpFareZones(fetchContext())(Promise.resolve([]));
    expect(calls.filter((c) => c.url.includes("london"))).toEqual([]);
  });

  it("has all stops of some zones, also outside the play area", async () => {
    const calls = stubServices({
      fareZones: [
        zvv([
          ["In both", 8.5, 47.4, ["1", "2"]],
          ["Far", 8.9, 47.9, ["1"]],
          ["Other", 8.5, 47.4, ["2"]],
        ]),
      ],
    });
    const stops = await stopsInZones(["zvv:1"], false, signal);
    expect(stops.map((s) => s.name)).toEqual(["In both", "Far"]);
    expect(calls).toHaveLength(1);
  });

  it("has the stops of buses for zones without any others", async () => {
    stubServices({
      fareZones: [
        zvv([
          ["Village", 8.5, 47.4, ["1"], ["bus"]],
          ["Town", 8.6, 47.4, ["2"], ["rail"]],
          ["Other bus", 8.7, 47.4, ["2"], ["bus"]],
        ]),
      ],
    });
    expect((await stopsInZones(["zvv:1"], false, signal)).map((s) => s.name)).toEqual(["Village"]);
    const mixed = await stopsInZones(["zvv:1", "zvv:2"], false, signal);
    expect(mixed.map((s) => s.name)).toEqual(["Town", "Village"]);
    const all = await stopsInZones(["zvv:1", "zvv:2"], true, signal);
    expect(all.map((s) => s.name)).toEqual(["Town", "Village", "Other bus"]);
  });

  it("doesn't fit just part of the selection when a zone disappears", async () => {
    stubServices({ fareZones: [zvv([["Town", 8.6, 47.4, ["2"], ["rail"]]])] });
    await expect(stopsInZones(["zvv:1", "zvv:2"], false, signal)).rejects.toThrow("Missing stops");
  });
});

describe("the zones of stations", () => {
  const zonesFor = (stations: ReturnType<typeof station>[]) =>
    lookUpFareZones(fetchContext())(Promise.resolve(stations));

  it("are those of the stop with its name, rather than of a closer one", async () => {
    stubServices({
      fareZones: [
        zvv([
          ["Zürich, Central", 8.5437, 47.377, ["1"]],
          ["Bahnhofquai/HB", 8.5412, 47.3775, ["2"]],
        ]),
      ],
    });
    const { stations, fareZones } = await zonesFor([
      station("a", "Central", 8.5414, 47.3775),
      station("b", "Other name", 8.5414, 47.3775),
      station("c", "Far away", 8.56, 47.3775),
    ]);
    expect(stations.map((s) => s.fareZones)).toEqual([["zvv:1"], ["zvv:2"], []]);
    expect(fareZones!.map((z) => z.id)).toEqual(["zvv:1", "zvv:2"]);
  });

  it("are those of every network that stops there", async () => {
    const stops: FareNetworkStub["stops"] = [["Rapperswil", 8.55, 47.38, ["1"]]];
    stubServices({ fareZones: [zvv(stops), zvv(stops, { id: "ostwind", name: "Ostwind" })] });
    const { stations } = await zonesFor([station("a", "Rapperswil", 8.55, 47.38)]);
    expect(stations[0].fareZones).toEqual(["zvv:1", "ostwind:1"]);
  });

  it("are only for the kinds of transport that have any", async () => {
    stubServices({ fareZones: [zvv([["Central", 8.54, 47.37, ["1"]]], { modes: ["metro"] })] });
    const { stations } = await zonesFor([
      station("a", "Central", 8.54, 47.37, { modes: ["metro", "bus"] }),
      station("b", "Central", 8.54, 47.37, { modes: ["bus"] }),
    ]);
    expect(stations.map((s) => s.fareZones)).toEqual([["zvv:1"], []]);
  });

  it("are also found for a stop just outside the play area", async () => {
    // The play area ends at 8.6.
    stubServices({ fareZones: [zvv([["Central", 8.6002, 47.37, ["1"]]])] });
    const { stations } = await zonesFor([station("a", "Central", 8.5999, 47.37)]);
    expect(stations[0].fareZones).toEqual(["zvv:1"]);
  });

  it("are those of the same kind of transport, however close a bus stop is", async () => {
    const calls = stubServices({
      fareZones: [
        zvv([
          ["Hinwil", 8.5405, 47.37, ["1"], ["rail"]],
          ["Hinwil", 8.54, 47.37, ["2"], ["bus"]],
          ["Wald", 8.55, 47.37, ["2"], ["bus"]],
          ["Forch", 8.56, 47.37, ["2"], ["tram"]],
          ["Tram stop", 8.57, 47.37, ["2"], ["tram"]],
          ["Later", 8.58, 47.37, ["2"], ["hovercraft"]],
        ]),
      ],
    });
    const stations = [
      station("train", "Hinwil", 8.54, 47.37, { modes: ["suburban", "bus"] }),
      station("bus", "Hinwil", 8.54, 47.37, { modes: ["bus"] }),
      station("unlisted", "Wald", 8.55, 47.37, { modes: ["rail"] }),
      // Some call the same trains trams, and some lists lack a station.
      station("light rail", "Forch", 8.56, 47.37, { modes: ["suburban"] }),
      station("beside a tram", "Station", 8.57, 47.37, { modes: ["rail"] }),
      station("beside the unknown", "Later", 8.58, 47.37, { modes: ["rail"] }),
    ];
    const zonesWith = async (buses: boolean) => {
      const found = lookUpFareZones(fetchContext(), buses)(Promise.resolve(stations));
      return (await found).stations.map((s) => s.fareZones);
    };
    expect(await zonesWith(false)).toEqual([["zvv:1"], [], [], ["zvv:2"], ["zvv:2"], []]);
    expect(calls.some((c) => c.url.includes("buses"))).toBe(false);
    const withBuses = [["zvv:1"], ["zvv:2"], [], ["zvv:2"], ["zvv:2"], []];
    expect(await zonesWith(true)).toEqual(withBuses);
  });

  it("are none where there is no network", async () => {
    stubServices({});
    expect((await zonesFor([station("a", "Central", 8.54, 47.37)])).fareZones).toEqual([]);
  });

  it("are unknown rather than none when the service fails", async () => {
    stubFetch(new Response("down", { status: 503 }));
    const result = await zonesFor([station("a", "Central", 8.54, 47.37)]);
    expect(result.fareZones).toBeUndefined();
    expect(result.stations[0].fareZones).toBeUndefined();
  });

  it("don't hold back the stations when the service hangs", async () => {
    vi.spyOn(globalThis, "fetch").mockReturnValue(new Promise(() => {}));
    vi.useFakeTimers();
    const result = zonesFor([station("a", "Central", 8.54, 47.37)]);
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    expect((await result).stations).toHaveLength(1);
  });
});

describe("choosing zones", () => {
  const modes = { modes: ["rail" as const] };
  const rules = { ...modes, spacing: 0, keepRail: true };
  const stations = [
    station("one", "One", 8.51, 47.36, { ...modes, fareZones: ["zvv:1"] }),
    station("border", "Border", 8.52, 47.36, { ...modes, fareZones: ["zvv:1", "zvv:2"] }),
    station("two", "Two", 8.53, 47.36, { ...modes, fareZones: ["zvv:2"] }),
    station("none", "None", 8.54, 47.36, { ...modes, fareZones: [] }),
    station("unknown", "Unknown", 8.55, 47.36, modes),
    station("pinned", "Pinned", 8.56, 47.36, { ...modes, fareZones: ["zvv:2"], pinned: true }),
    station("own", "Own", 8.57, 47.36, { custom: true }),
  ];
  const inGame = (fareZones: string[], area = zurich()) =>
    curateStations(stations, { ...rules, fareZones }, area)
      .filter((s) => s.enabled)
      .map((s) => s.uid);

  it("keeps their stations, those on a border, and what was put in by hand", () => {
    expect(inGame(["zvv:1"])).toEqual(["one", "border", "unknown", "pinned", "own"]);
    expect(inGame(["zvv:1", "zvv:2"])).not.toContain("none");
    expect(inGame([])).toHaveLength(stations.length);
    const left = curateStations(stations, { ...rules, fareZones: ["zvv:1"] }, zurich());
    expect(left.find((s) => s.uid === "two")?.off).toBe("fare");
  });

  it("doesn't count one that no train stops at as left out by them", () => {
    const closed = station("closed", "Closed", 8.53, 47.37, { ...modes, fareZones: ["zvv:2"] });
    const all = [...stations, { ...closed, unserved: true }];
    const left = curateStations(all, { ...rules, fareZones: ["zvv:1"] }, zurich());
    expect(left.at(-1)?.off).toBe("unserved");
  });

  it("chooses nothing by the zones of another area", () => {
    expect(inGame(["london:1"])).toHaveLength(stations.length);
    // Only "Two" and what comes behind it are in this area, none of them in zone 1.
    expect(inGame(["zvv:1"], rectanglePlayArea([8.525, 47.35, 8.6, 47.42]))).toContain("two");
  });

  it("keeps the zones it knew when they can't be found out", () => {
    const doc: CreatorDoc = {
      ...newDoc("Zürich", zurich(), "meters"),
      stations: stations.map((s) => ({ ...s, osmId: s.uid })),
      fareZones: [zone("ZVV", "1"), zone("ZVV", "2")],
    };
    const fetched = doc.stations.map(({ fareZones: _, ...s }) => s);
    const after = reduce(doc, { type: "stations/fetched", stations: fetched });
    expect(after.stations.find((s) => s.uid === "two")?.fareZones).toEqual(["zvv:2"]);
    expect(after.fareZones).toHaveLength(2);
    const none = reduce(doc, { type: "stations/fetched", stations: fetched, fareZones: [] });
    expect(none.stations.find((s) => s.uid === "two")?.fareZones).toBeUndefined();
    expect(none.fareZones).toEqual([]);
  });

  it("keeps a selected zone visible when only its old station survives a partial download", () => {
    const one = { ...stations[0], osmId: "one" };
    const two = { ...stations[2], osmId: "two" };
    const doc = {
      ...newDoc("Zürich", zurich(), "meters"),
      stations: [one, two],
      stationRules: { ...rules, fareZones: ["zvv:1"] },
      fareZones: [zone("ZVV", "1"), zone("ZVV", "2")],
    };
    const updated = { ...zone("ZVV", "2"), name: "New name" };
    const refresh = { type: "stations/fetched" as const, stations: [two], fareZones: [updated] };
    const partial = reduce(doc, { ...refresh, isPartial: true });
    expect(partial.stations.find((s) => s.uid === "two")?.off).toBe("fare");
    expect(fareZonesOf(partial)).toEqual([zone("ZVV", "1")]);
    expect(partial.fareZones?.filter((z) => z.id === updated.id)).toEqual([updated]);
    const complete = reduce(partial, refresh);
    expect(complete.fareZones).toEqual([updated]);
    expect(complete.stations[0].enabled).toBe(true);
  });

  it("says which they are", () => {
    const zonesOf = (...codes: string[]) => codes.map((code) => zone("ZVV", code));
    expect(fareZonesText([zone("London", "1")])).toBe("London zone 1");
    expect(fareZonesText(["1", "2", "3"].map((c) => zone("London", c)))).toBe("London zones 1–3");
    const named = { id: "vienna:core", network: "Vienna", name: "Core zone" };
    expect(fareZonesText([named])).toBe("Vienna zone Core zone");
    const several = [...zonesOf("110", "121"), zone("Ostwind", "210")];
    expect(fareZonesText(several)).toBe("ZVV zones 110, 121 or Ostwind zone 210");
    expect(fareZonesText(several, "and")).toBe("ZVV zones 110, 121 and Ostwind zone 210");
    expect(fareZonesText(zonesOf("110", "120", "130", "140", "150"))).toBe("5 ZVV zones");
    const choice = stationChoice({
      stations: curateStations(stations.slice(0, 3), { ...rules, fareZones: ["zvv:1"] }, null),
      stationRules: { ...rules, fareZones: ["zvv:1"] },
      fareZones: zonesOf("1", "2"),
      unit: "meters",
    });
    expect(choice).toMatchObject({
      how: "all train stations, only in ZVV zone 1",
      ...{ used: 2, found: 3 },
    });
  });
});

describe("in a map", () => {
  beforeAll(keepDownloading);

  /** Metro stations 220 m apart, more than a map should have; the first 60 are in zone 1. */
  const many = Array.from({ length: 330 }, (_, i) =>
    station(`m${i}`, `Metro ${i}`, 8.501 + (i % 33) * 0.003, 47.352 + Math.floor(i / 33) * 0.006, {
      modes: ["metro"],
      modePriority: 4,
      fareZones: [i < 60 ? "zvv:1" : "zvv:2"],
    }),
  );
  const zones = () => $doc.get().stations.filter((s) => s.enabled);

  beforeEach(() => {
    const doc = newDoc("Zürich", zurich(), "meters");
    openDoc({ ...doc, stations: many, fareZones: [zone("ZVV", "1"), zone("ZVV", "2")] });
    dispatch({ type: "stations/rules", patch: { keepRail: false, spacing: 900, auto: true } });
  });

  it("keeps zero spacing when returning to all fare zones", () => {
    expect(zones().length).toBeLessThan(100);
    chooseFareZones(["zvv:1"]);
    expect(zones()).toHaveLength(60);
    chooseFareZones([]);
    expect(zones()).toHaveLength(many.length);
  });

  it("closes the gaps in a zone with few stations, without buses that aren't there", () => {
    const few = many.map((s, i) => ({ ...s, fareZones: [i < 20 ? "zvv:1" : "zvv:2"] }));
    const trams = few.map((s) => ({ ...s, modes: ["tram" as const], modePriority: 3 }));
    const { stationRules, ...doc } = $doc.get();
    openDoc({ ...doc, stations: trams, stationRules: { ...stationRules, spacing: 600 } });
    chooseFareZones(["zvv:1"]);
    expect($doc.get().stationRules.spacing).toBe(0);
    expect($doc.get().stationRules.modes).not.toContain("bus");
  });

  it("gives each step its own rules when the stations come again", async () => {
    const stops = many.map((s) => ({
      ...{ name: s.name, stopId: s.uid, lat: s.lat, lon: s.lng },
      ...{ modes: ["SUBWAY"], importance: 1 },
    }));
    stubServices({
      overpass: () => ({ elements: [] }),
      qlever: () => new Response("?s"),
      fareZones: [
        zvv(
          many.map((s) => [s.name, s.lng, s.lat, [s.fareZones![0].slice(4)]]),
          { bounds: ZURICH_BOUNDS },
        ),
      ],
      other: (url) => (url.includes("SUBWAY") ? stops : []),
    });
    const { spacing, keepRail } = $doc.get().stationRules;
    chooseFareZones(["zvv:1"]);
    expect($doc.get().stationRules.spacing).toBeLessThan(spacing);
    await findStations();
    expect($doc.get().stationRules.fareZones).toEqual(["zvv:1"]);
    undo();
    expect($doc.get().stationRules).toMatchObject({ spacing, keepRail });
    expect(zones().length).toBeLessThan(100);
  });

  it("doesn't fit the area to zones that were given up meanwhile", async () => {
    stubServices({
      fareZones: [zvv([["Stop", 8.6, 47.4, ["1"]]])],
    });
    chooseFareZones(["zvv:1"]);
    const { playArea } = $doc.get();
    const fitting = fitAreaToFareZones();
    chooseFareZones([]);
    await fitting;
    expect($doc.get().playArea).toBe(playArea);
  });

  it("leaves the spacing alone once the user chose it", () => {
    dispatch({ type: "stations/rules", patch: { spacing: 900 } });
    chooseFareZones(["zvv:1"]);
    expect($doc.get().stationRules).toMatchObject({ spacing: 900, fareZones: ["zvv:1"] });
    expect(zones().length).toBeLessThan(60);
  });

  it("makes the zones the play area, and keeps them chosen", async () => {
    stubServices({
      fareZones: [
        zvv([
          ["Stop", 8.6, 47.4, ["1"]],
          ["Stop", 8.7, 47.4, ["1"]],
          ["Stop", 8.65, 47.45, ["1"]],
        ]),
      ],
      other: () => [],
    });
    chooseFareZones(["zvv:1"]);
    await fitAreaToFareZones();
    const { playArea, stationRules } = $doc.get();
    const [west, south, east, north] = playAreaBounds(playArea!);
    expect(playArea!.features[0].properties?.name).toBe("Zurich");
    expect([west, east].map((lng) => Math.round(lng * 100) / 100)).toEqual([8.59, 8.71]);
    expect([south, north].map((lat) => Math.round(lat * 100) / 100)).toEqual([47.39, 47.46]);
    expect(stationRules.fareZones).toEqual(["zvv:1"]);
  });

  it("keeps a bus-only zone selected after fitting and refreshing with buses off", async () => {
    const village = station("v", "Village", 8.51, 47.4, { modes: ["bus"], fareZones: ["zvv:1"] });
    const town = station("t", "Town", 8.58, 47.4, { modes: ["rail"], fareZones: ["zvv:2"] });
    stubServices({
      overpass: () => ({ elements: [] }),
      qlever: () => new Response("?s"),
      fareZones: [
        zvv([
          ["Village", village.lng, village.lat, ["1"], ["bus"]],
          ["Town", town.lng, town.lat, ["2"], ["rail"]],
        ]),
      ],
      other: (url) => {
        if (!url.includes("transitous")) return;
        const bus = url.includes("BUS");
        const { name, uid, lng, lat } = bus ? village : town;
        return [
          {
            name,
            stopId: uid,
            lon: lng,
            lat,
            modes: [bus ? "BUS" : "REGIONAL_RAIL"],
            importance: 1,
          },
        ];
      },
    });
    openDoc({ ...$doc.get(), stations: [village, town] });
    setStationModes(["bus"], true);
    chooseFareZones(["zvv:1", "zvv:2"]);
    setStationModes(["bus"], false);
    await fitAreaToFareZones();
    await vi.waitFor(() => expect($jobs.get().stations?.state).toBe("done"));
    expect(playAreaBounds($doc.get().playArea!)[0]).toBeLessThan(village.lng);
    expect(fareZonesOf($doc.get())).toHaveLength(2);
    expect(zones().map((s) => s.name)).toEqual(["Town"]);
    expect(await setEnglishNames(true)).toEqual([]);
    expect(fareZonesOf($doc.get())).toHaveLength(2);
    expect(zones().map((s) => s.name)).toEqual(["Town"]);
  });

  it("says when they didn't load, but not when only the first round lacked them", async () => {
    /** Builds a map with so few trains that buses are asked for in a second round. */
    const lackingWhen = async (comeInSecondRound: boolean) => {
      const stopsOf = (mode: string) =>
        [1, 2, 3].map((i) => ({
          ...{ name: `${mode} ${i}`, stopId: `${mode}${i}`, lat: 47.36 + i * 0.005, lon: 8.55 },
          ...{ modes: [mode], importance: 1 },
        }));
      stubServices({
        overpass: () => ({ elements: [] }),
        qlever: () => new Response("?s"),
        fareZones: [zvv([["BUS 1", 8.55, 47.365, ["1"], ["bus"]]])],
        other: (url) =>
          url.includes("transitous")
            ? stopsOf(url.includes("BUS") ? "BUS" : "REGIONAL_RAIL")
            : undefined,
      });
      const working = vi.mocked(fetch).getMockImplementation()!;
      let answer = () => {};
      const held = new Promise<void>((resolve) => (answer = resolve));
      vi.mocked(fetch).mockImplementation(async (input, init) => {
        const url = String(input);
        if (url.includes("BUS") && comeInSecondRound) answer();
        if (url.includes("fare-zones")) await held;
        return working(input, init);
      });
      vi.useFakeTimers();
      openDoc(newDoc("Zürich", zurich(), "meters"));
      const done = findStations();
      await vi.advanceTimersByTimeAsync(20_000);
      vi.useRealTimers();
      await done;
      expect($doc.get().stations.some((s) => s.modes?.includes("bus"))).toBe(true);
      return $doc.get().downloads?.find((d) => d.key === "stations")?.lacking ?? [];
    };
    expect(await lackingWhen(true)).not.toContain("Fare zones");
    expect($doc.get().fareZones?.map((z) => z.id)).toEqual(["zvv:1"]);
    vi.restoreAllMocks();
    expect(await lackingWhen(false)).toContain("Fare zones");
  });

  it("finds the zones of a map from before there were any", async () => {
    const old = many.slice(0, 3).map(({ fareZones: _, ...s }) => s);
    openDoc({ ...newDoc("Old", zurich(), "meters"), stations: old });
    const [{ name, lng, lat }] = old;
    stubServices({
      overpass: () => ({ elements: [] }),
      qlever: () => new Response("?s"),
      fareZones: [zvv([[name, lng, lat, ["1"]]])],
      other: (url) =>
        url.includes("transitous")
          ? [{ name, stopId: "x", lat, lon: lng, modes: ["SUBWAY"], importance: 1 }]
          : undefined,
    });
    expect($doc.get().fareZones).toBeUndefined();
    await findStations();
    expect($doc.get().fareZones?.map((z) => z.id)).toEqual(["zvv:1"]);
    expect($doc.get().stations.some((s) => s.fareZones?.includes("zvv:1"))).toBe(true);
  });
});
