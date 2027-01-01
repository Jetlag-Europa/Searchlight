import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Departures } from "@/components/creator/map/Departures";
import { startMap } from "@/lib/creator/build/build";
import {
  $chosenTime,
  $departuresState,
  $newerDepartures,
  keepDepartures,
  limitDepartures,
  prepareDepartures,
  retryDepartures,
  timeDepartures,
} from "@/lib/creator/build/departures";
import { departureTips } from "@/lib/creator/checks/departures";
import {
  readRule,
  savedRule,
  showCount,
  showLimit,
  showMinutes,
  substitutesByDay,
  usualWindow,
} from "@/lib/creator/departures";
import { assembleGame } from "@/lib/creator/derive";
import { countDepartures, departuresAt, ordinaryDay } from "@/lib/creator/sources/departures";
import type { DepartureFile } from "@/lib/creator/sources/departures/service";
import {
  type DepartureCounts,
  type DepartureRule,
  type DepartureWindow,
  lackOfDepartures,
} from "@/lib/creator/state/curate";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorAction, type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { $doc, dispatch, openDoc, undo } from "@/lib/creator/state/store";
import { stationChoice } from "@/lib/creator/stationChoice";

import { pageText, render, unmountAll } from "./helpers/fakeDom";
import { rectanglePlayArea, station, stubServices, zurich } from "./helpers/creatorFixtures";

const SATURDAYS = ["2027-03-13", "2027-03-20", "2027-03-27", "2027-04-03"];
const DAY = SATURDAYS[1];
const WINDOW = { date: DAY, from: 600, until: 1080 };
const rule = (more: Partial<DepartureRule> = {}): DepartureRule => ({
  ...WINDOW,
  every: 60,
  ...more,
});

type Service = DepartureFile["stops"][number][3][number];
/** Something every so many minutes between 10:00 and 18:00, on all of the file's days. */
const every = (minutes: number, to = 0, days = 0): Service[2] => [
  to,
  [days, 600, ...Array.from({ length: 480 / minutes - 1 }, () => minutes)],
];

/** So many departures at the same distance in those eight hours. */
const evenly = (count: number) => ({ count, longestWait: 480 / Math.max(1, count) });

const file = (stops: DepartureFile["stops"], states = "2222"): Omit<DepartureFile, "region"> => ({
  dates: SATURDAYS,
  operators: [["SBB", states]],
  days: ["1111", "0100"],
  names: ["Thalwil", "Oerlikon"],
  stops,
});

const SQUARE = "8_47";
const BUS_SQUARES = ["16_94", "17_94"];

let countries = 0;

/** The timetables of a country of its own, as files are kept, with the same ones on every day. */
function stubDepartures(
  stations: ReturnType<typeof file>,
  buses: ReturnType<typeof file> = file([]),
  other?: (url: string) => unknown,
  squares: { stations?: string[]; buses?: string[] } = {},
) {
  const id = `country${++countries}`;
  return stubServices({
    other: (url) => {
      if (!url.includes("frequencies")) return other?.(url);
      if (url.endsWith("/regions.json")) {
        const region = { id, name: "Switzerland", bounds: [5.9, 45.8, 10.5, 47.8] };
        return { regions: [{ ...region, stations: [SQUARE], buses: BUS_SQUARES, ...squares }] };
      }
      if (url.includes("/stations/")) return stations;
      return url.includes("16_94") ? file([]) : buses;
    },
  });
}

const signal = new AbortController().signal;
const train = (uid: string, name: string, lng = 8.54, lat = 47.38, more: Partial<Station> = {}) =>
  station(uid, name, lng, lat, { osmId: uid, modes: ["rail"], ...more });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-01T12:00:00") });
  $newerDepartures.set(null);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("whether enough leaves", () => {
  const ALL = new Set(["rail", "suburban", "bus", "tram"] as const);
  const lack = (
    departures: DepartureCounts | undefined,
    r = rule(),
    modes: Station["modes"] = ["rail"],
  ) => lackOfDepartures({ modes, departures }, r, ALL);

  it("counts departures on average, without asking for more than fit", () => {
    expect(lack({ rail: evenly(8) })).toBeUndefined();
    expect(lack({ rail: evenly(7) })).toBe("rare");
    expect(lack({ rail: evenly(7) }, rule({ until: 1050 }))).toBeUndefined();
    expect(lack({ rail: evenly(1) }, rule({ from: 600, until: 630 }))).toBeUndefined();
    expect(lack({ rail: evenly(0) }, rule({ from: 600, until: 630 }))).toBe("rare");
  });

  it("counts the longest wait when no wait may be longer", () => {
    const strict = (every: number) => rule({ every, strict: true });
    const uneven = { rail: { count: 12, longestWait: 61 } };
    expect(lack(uneven)).toBeUndefined();
    expect(lack(uneven, strict(60))).toBe("rare");
    expect(lack(uneven, strict(61))).toBeUndefined();
    expect(lack({ rail: evenly(0) }, strict(480)), "nothing at all").toBe("rare");
    expect(lack({ rail: evenly(0) }, strict(0))).toBeUndefined();
  });

  it("is enough with any kind of transport that is chosen", () => {
    expect(lack({ rail: evenly(2), bus: evenly(32) }, rule(), ["rail", "bus"])).toBeUndefined();
    expect(
      lackOfDepartures(
        { modes: ["rail", "bus"], departures: { rail: evenly(2), bus: evenly(32) } },
        rule(),
        new Set(["rail"] as const),
      ),
    ).toBe("rare");
    expect(
      lack({ rail: evenly(2), bus: evenly(9) }, rule({ everyBy: { bus: 30 } }), ["rail", "bus"]),
    ).toBe("rare");
    expect(lack({ rail: evenly(2) }, rule({ everyBy: { rail: 0 } }))).toBeUndefined();
    expect(lack({ rail: evenly(0) }, rule({ every: 0, onlyListed: true }))).toBeUndefined();
    expect(lack({ rail: null }, rule({ every: 0, onlyListed: true }))).toBe("unlisted");
  });

  it("tells what is in no timetable from what wasn't looked up", () => {
    expect(lack(undefined)).toBeUndefined();
    expect(lack({ rail: null })).toBe("unlisted");
    expect(lack({ rail: null, bus: evenly(2) }, rule(), ["rail", "bus"])).toBe("unlisted");
    expect(
      lack({ rail: evenly(2) }, rule(), ["rail", "bus"]),
      "buses still to come",
    ).toBeUndefined();
    const unknownKinds = (departures: DepartureCounts) =>
      lackOfDepartures({ departures }, rule(), ALL);
    expect(unknownKinds({})).toBe("unlisted");
    expect(unknownKinds({ bus: evenly(3) })).toBe("rare");
  });
});

describe("departures at the map's stations", () => {
  const count = (stations: Station[], window: DepartureWindow = WINDOW, withBuses = false) =>
    countDepartures(stations, zurich(), window, withBuses, signal);

  it("are those in the best direction, at the time of the game", async () => {
    stubDepartures(file([["Zürich HB", 8.54, 47.378, [["rail", 0, every(30), every(60, 1)]]]]));
    const hb = train("hb", "Zürich HB");
    expect((await count([hb])).counts.get("hb")).toEqual({ rail: evenly(16) });
    const short = await count([hb], { ...WINDOW, from: 660, until: 720 });
    expect(short.counts.get("hb")).toEqual({ rail: { count: 2, longestWait: 30 } });
  });

  it("have the longest wait, also before the first and after the last one", async () => {
    const at = (...minutes: number[]): Service[2] => [
      0,
      [0, ...minutes.map((minute, i) => minute - (minutes[i - 1] ?? 0))],
    ];
    stubDepartures(file([["Hub", 8.54, 47.38, [["rail", 0, at(590, 640, 700, 1100)]]]]));
    const wait = async (from: number, until: number) =>
      (await count([train("hub", "Hub")], { ...WINDOW, from, until })).counts.get("hub")?.rail;
    expect(await wait(600, 710)).toEqual({ count: 2, longestWait: 60 });
    expect(await wait(500, 650)).toEqual({ count: 2, longestWait: 90 });
    expect(await wait(600, 1080)).toEqual({ count: 2, longestWait: 380 });
    expect(await wait(710, 800)).toEqual({ count: 0, longestWait: 90 });
  });

  it("go by the name first, then by what is right there, and by the kind of transport", async () => {
    stubDepartures(
      file([
        ["Enge", 8.53, 47.364, [["rail", 0, every(15)]]],
        ["Zürich, Bahnhof Enge", 8.531, 47.3645, [["tram", 0, every(10)]]],
        ["Elsewhere", 8.55, 47.37, [["rail", 0, every(120)]]],
      ]),
    );
    const { counts } = await count([
      train("enge", "Enge", 8.531, 47.3645),
      train("tram", "Bahnhof Enge", 8.531, 47.3645, { modes: ["tram"] }),
      train("near", "Another name", 8.5505, 47.37),
      train("far", "Another name", 8.556, 47.37),
      train("light", "Enge", 8.53, 47.364, { modes: ["metro"] }),
      train("moved", "Mine", 8.59, 47.41, { originalName: "Enge", originalAt: [8.53, 47.364] }),
    ]);
    expect(Object.fromEntries(counts)).toEqual({
      enge: { rail: evenly(32) },
      tram: { tram: evenly(48) },
      near: { rail: evenly(4) },
      far: { rail: null },
      light: { metro: evenly(32) },
      moved: { rail: evenly(32) },
    });
  });

  it("ask for buses only where they count", async () => {
    const calls = stubDepartures(
      file([["Hub", 8.54, 47.38, [["rail", 0, every(60)]]]]),
      file([
        ["Hub", 8.54, 47.38, [["bus", 0, every(10)]]],
        ["Dorf", 8.55, 47.38, [["bus", 0]]],
      ]),
    );
    const hub = train("hub", "Hub", 8.54, 47.38, { modes: ["rail", "bus"] });
    expect((await count([hub])).counts.get("hub")).toEqual({ rail: evenly(8) });
    expect(calls.some(({ url }) => url.includes("/buses/"))).toBe(false);
    const stop = train("dorf", "Dorf", 8.55, 47.38, { modes: ["bus"] });
    const all = await count([hub, stop], WINDOW, true);
    expect(all.counts.get("hub")).toEqual({ rail: evenly(8), bus: evenly(48) });
    expect(all.counts.get("dorf"), "listed, but not on that day").toEqual({ bus: evenly(0) });
    // Nobody knows what stops at the stations of a loaded game.
    const loaded = [hub, stop].map((s) => ({ ...s, modes: undefined, custom: true }));
    const { counts } = await count(loaded);
    expect([counts.get("hub"), counts.get("dorf")]).toEqual([
      { rail: evenly(8), bus: evenly(48) },
      { bus: evenly(0) },
    ]);
  });

  it("go by the latest ordinary day where the timetable isn't out yet", async () => {
    const late = { ...WINDOW, date: "2027-04-03" };
    stubDepartures(file([["Hub", 8.54, 47.38, [["rail", 0, every(60, 0, 1)]]]], "2210"));
    const hub = train("hub", "Hub");
    const counted = await count([hub], late);
    expect(counted.substitutes).toEqual([{ operator: "SBB", date: "2027-03-20" }]);
    expect(counted.counts.get("hub")).toEqual({ rail: evenly(8) });
    const chosen = await count([hub], { ...late, basedOn: "2027-03-27" });
    expect(chosen.substitutes).toEqual([{ operator: "SBB", date: "2027-03-27" }]);
    expect(chosen.counts.get("hub")).toEqual({ rail: evenly(0) });
    expect((await count([hub], { ...WINDOW, date: "2027-03-27" })).unusual).toEqual(["SBB"]);
  });

  it("are unknown where no day of the timetable tells", async () => {
    stubDepartures(file([["Hub", 8.54, 47.38, [["rail", 0, every(60)]]]], "0000"));
    expect((await count([train("hub", "Hub")])).counts.get("hub")).toEqual({ rail: null });
  });

  it("are listed by direction, the best one first", async () => {
    stubDepartures(file([["Hub", 8.54, 47.38, [["rail", 0, every(120, 1), every(30)]]]]));
    const found = await departuresAt(train("hub", "Hub"), zurich(), WINDOW, ["rail"], signal);
    expect(found.map(({ to, minutes }) => [to, minutes.length])).toEqual([
      ["Thalwil", 16],
      ["Oerlikon", 4],
    ]);
    expect(showMinutes(found[0].minutes, WINDOW)).toBe(":00 :30");
    expect(
      showMinutes(
        Array.from({ length: 96 }, (_, i) => 600 + i * 5),
        WINDOW,
      ),
    ).toBe("Every 5 min");
    expect(showMinutes(found[1].minutes, WINDOW)).toBe("10:00 12:00 14:00 16:00");
  });

  it("start with an ordinary Saturday", async () => {
    stubDepartures(file([["Hub", 8.54, 47.38, [["rail", 0, every(60)]]]], "1122"));
    expect(usualWindow("2027-03-01")).toEqual({ date: "2027-03-13", from: 600, until: 1080 });
    expect(await ordinaryDay(zurich(), "2027-03-13", signal)).toBe("2027-03-27");
  });
});

describe("the map", () => {
  const often = file([
    ["Busy", 8.53, 47.37, [["rail", 0, every(15)]]],
    ["Quiet", 8.55, 47.39, [["rail", 0, every(120)]]],
  ]);
  const withStations = (more: Partial<CreatorDoc> = {}): CreatorDoc => ({
    ...emptyDoc("medium", "meters"),
    playArea: zurich(),
    stations: [
      train("busy", "Busy", 8.53, 47.37),
      train("quiet", "Quiet", 8.55, 47.39),
      train("lost", "Lost", 8.57, 47.4),
    ],
    ...more,
  });
  const on = () => $doc.get().stations.flatMap((s) => (s.enabled ? s.uid : []));
  const offs = () => Object.fromEntries($doc.get().stations.map((s) => [s.uid, s.off]));
  let stop = () => {};
  beforeEach(() => {
    openDoc(withStations());
    stop = keepDepartures();
  });
  afterEach(() => stop());

  const open = async () => {
    await prepareDepartures();
    expect($departuresState.get()).toBe("idle");
  };

  it("leaves out stations with too few departures, and keeps those in no timetable", async () => {
    stubDepartures(often);
    await open();
    expect($doc.get().stationRules.departures).toEqual({ ...WINDOW, date: SATURDAYS[0], every: 0 });
    expect(on()).toHaveLength(3);
    limitDepartures({ every: 60 });
    expect(offs()).toEqual({ busy: undefined, quiet: "rare", lost: undefined });
    expect(stationChoice($doc.get()).how).toBe(
      "all train stations, with a departure every 60 min on Sat 13 Mar, 10:00–18:00",
    );
    limitDepartures({ onlyListed: true });
    expect(offs().lost).toBe("unlisted");
    undo();
    undo();
    expect(on()).toHaveLength(3);
  });

  it("doesn't touch the map when it is opened, or when no station comes or goes", async () => {
    stubDepartures(
      file([
        ["Busy", 8.53, 47.37, [["rail", 0, every(15)]]],
        ["Quiet", 8.532, 47.37, [["rail", 0, every(120)]]],
      ]),
    );
    const stations = [
      train("busy", "Busy", 8.53, 47.37, { importance: 1, enabled: false, off: "spacing" }),
      train("quiet", "Quiet", 8.532, 47.37, { importance: 9 }),
    ];
    const stationRules = { modes: ["rail" as const], spacing: 1000, keepRail: false };
    const thinned = withStations({ stations, stationRules });
    openDoc(reduce(thinned, { type: "stations/on", uids: ["busy"], on: true }));
    await open();
    expect(on(), "side by side, as chosen").toEqual(["busy", "quiet"]);
    limitDepartures({ every: 120 });
    await timeDepartures({ from: 660 });
    expect(on()).toEqual(["busy", "quiet"]);
    limitDepartures({ every: 60 });
    expect(on()).toEqual(["busy"]);
  });

  it("counts again for stations that come back into the area", async () => {
    stubDepartures({ ...often, days: ["1010", "0100"] });
    await open();
    limitDepartures({ every: 60 });
    dispatch({ type: "area", playArea: rectanglePlayArea([8.54, 47.38, 8.59, 47.41]) });
    expect(offs().busy).toBe("area");
    await timeDepartures({ date: DAY });
    dispatch({ type: "area", playArea: zurich() });
    await vi.waitFor(() => expect(offs().busy, "nothing on that day").toBe("rare"));
  });

  it("keeps what was added by hand", async () => {
    stubDepartures(often);
    await open();
    limitDepartures({ every: 60 });
    openDoc(reduce($doc.get(), { type: "stations/on", uids: ["quiet"], on: true }));
    limitDepartures({ every: 10 });
    expect(on()).toEqual(["quiet", "lost"]);
  });

  it("checks departures before the spacing, so that a better station takes the place", async () => {
    stubDepartures(often);
    openDoc(
      withStations({
        stations: [
          train("busy", "Busy", 8.53, 47.37, { importance: 1 }),
          train("quiet", "Quiet", 8.532, 47.37, { importance: 9 }),
        ],
        stationRules: { modes: ["rail"], spacing: 1000, keepRail: false },
      }),
    );
    const counts = new Map([
      ["busy", { rail: evenly(32) }],
      ["quiet", { rail: evenly(4) }],
    ]);
    const counted = { counts, substitutes: [], unusual: [] };
    const next = reduce($doc.get(), { type: "stations/departures", rule: rule(), counted });
    expect(next.stations.map((s) => s.off)).toEqual([undefined, "rare"]);
  });

  it("changes the time in one step, once it was counted", async () => {
    stubDepartures({ ...often, days: ["1010", "0100"] });
    await open();
    limitDepartures({ every: 60 });
    expect(offs().busy).toBeUndefined();
    await timeDepartures({ date: DAY });
    expect(offs().busy, "nothing on that day").toBe("rare");
    undo();
    expect($doc.get().stationRules.departures?.date).toBe(SATURDAYS[0]);
    expect(offs().busy).toBeUndefined();
  });

  it("counts for stations that come later, also in other steps", async () => {
    stubDepartures(often);
    openDoc(withStations({ stations: [train("busy", "Busy", 8.53, 47.37)] }));
    await open();
    limitDepartures({ every: 60 });
    const { stations } = withStations();
    openDoc(reduce($doc.get(), { type: "stations/fetched", stations }));
    await vi.waitFor(() => expect(offs().quiet).toBe("rare"));
    expect($doc.get().stations.find((s) => s.uid === "busy")?.departures).toEqual({
      rail: evenly(32),
    });
  });

  it("stays as it is when timetables don't load, and tries again when asked", async () => {
    stubServices({});
    await prepareDepartures();
    expect($departuresState.get()).toBe("failed");
    expect(on()).toHaveLength(3);
    const saved = withStations();
    openDoc({ ...saved, stationRules: { ...saved.stationRules, departures: rule() } });
    await vi.waitFor(() => expect($departuresState.get()).toBe("failed"));
    vi.restoreAllMocks();
    stubDepartures(often);
    retryDepartures();
    await vi.waitFor(() => expect(offs().quiet).toBe("rare"));
  });

  it("tries a chosen day again that didn't load, rather than the one before", async () => {
    const calls = stubDepartures(often);
    await open();
    limitDepartures({ every: 60 });
    vi.restoreAllMocks();
    stubServices({});
    await timeDepartures({ date: "2027-03-21" });
    expect($departuresState.get()).toBe("failed");
    expect($doc.get().stationRules.departures?.date).toBe(SATURDAYS[0]);
    vi.restoreAllMocks();
    stubDepartures({ ...often, dates: ["2027-03-14", "2027-03-21", "2027-03-28", "2027-04-04"] });
    // The list of countries is kept by now, so files of the same one are asked for.
    retryDepartures();
    await vi.waitFor(() => expect($doc.get().stationRules.departures?.date).toBe("2027-03-21"));
    expect($departuresState.get()).toBe("idle");
    expect(calls.length).toBeGreaterThan(0);
  });

  it("takes a day and a time that are chosen right after one another", async () => {
    stubDepartures(often);
    await open();
    const both = [timeDepartures({ date: DAY }), timeDepartures({ from: 660 })];
    expect($chosenTime.get(), "shown while it counts").toEqual({ date: DAY, from: 660 });
    await Promise.all(both);
    expect($doc.get().stationRules.departures).toMatchObject({ date: DAY, from: 660 });
    expect($chosenTime.get()).toBeNull();
  });

  it("doesn't bring back a day that was undone while another time is counted", async () => {
    stubDepartures(often);
    await open();
    await timeDepartures({ date: DAY });
    const choosing = timeDepartures({ from: 660 });
    undo();
    expect($chosenTime.get(), "shows what is applied").toBeNull();
    await choosing;
    const undone = { date: SATURDAYS[0], from: 600 };
    expect($doc.get().stationRules.departures).toMatchObject(undone);
    await timeDepartures({ until: 1020 });
    expect($doc.get().stationRules.departures).toMatchObject({ ...undone, until: 1020 });
    // Undoing something else is no reason to drop it.
    limitDepartures({ every: 60 });
    const other = timeDepartures({ from: 660 });
    undo();
    await other;
    expect($doc.get().stationRules.departures).toMatchObject({ from: 660, every: 0 });
  });

  it("goes back to the old day and time when neither loads, and tries both again", async () => {
    stubDepartures(often);
    await open();
    vi.restoreAllMocks();
    stubServices({});
    await Promise.all([timeDepartures({ date: "2027-03-21" }), timeDepartures({ from: 660 })]);
    expect($departuresState.get()).toBe("failed");
    expect($chosenTime.get()).toBeNull();
    expect($doc.get().stationRules.departures).toMatchObject({ date: SATURDAYS[0], from: 600 });
    vi.restoreAllMocks();
    stubDepartures({ ...often, dates: ["2027-03-14", "2027-03-21", "2027-03-28", "2027-04-04"] });
    retryDepartures();
    await vi.waitFor(() =>
      expect($doc.get().stationRules.departures).toMatchObject({ date: "2027-03-21", from: 660 }),
    );
  });

  it("isn't kept from a chosen day by stations that come meanwhile", async () => {
    stubDepartures(often);
    openDoc(withStations({ stations: [train("busy", "Busy", 8.53, 47.37)] }));
    await open();
    limitDepartures({ every: 60 });
    const choosing = timeDepartures({ date: DAY });
    const { stations } = withStations();
    dispatch({ type: "stations/fetched", stations }, { silent: true });
    await choosing;
    expect($doc.get().stationRules.departures?.date).toBe(DAY);
    await vi.waitFor(() => expect(offs().quiet).toBe("rare"));
  });

  it("keeps what is known of buses in steps that have them", () => {
    const modes = { spacing: 0, keepRail: true, modes: ["rail", "bus"] as Station["modes"] & {} };
    const doc = withStations({
      stations: [
        train("hub", "Hub", 8.54, 47.38, {
          modes: ["rail", "bus"],
          departures: { rail: evenly(2), bus: evenly(4) },
        }),
      ],
      stationRules: { ...modes, departures: rule() },
    });
    const counted = {
      counts: new Map([["hub", { rail: evenly(3) }]]),
      substitutes: [],
      unusual: [],
    };
    const next = reduce(doc, { type: "stations/counted", rule: rule({ every: 30 }), counted });
    expect(next.stations[0]).toMatchObject({
      departures: { rail: evenly(3), bus: evenly(4) },
      off: "rare",
    });
    expect(next.stationRules.departures).toEqual(rule());
    const before = { ...doc, stationRules: modes };
    expect(reduce(before, { type: "stations/counted", rule: rule(), counted })).toBe(before);
  });

  it("says when there is no timetable for the area, and goes by buses where there is nothing else", async () => {
    stubDepartures(often, often, undefined, { stations: [], buses: [] });
    await prepareDepartures();
    expect($departuresState.get()).toBe("none");
    expect($doc.get().stationRules.departures).toBeUndefined();
    stubDepartures(often, often, undefined, { stations: [] });
    openDoc({ ...withStations(), mapId: "buses" });
    await open();
    expect($doc.get().stationRules.departures?.date).toBe(SATURDAYS[0]);
  });

  it("tells when a newer timetable changes stations, and changes them only when asked", async () => {
    stubDepartures(often);
    const counted = { counts: new Map(), substitutes: [], unusual: [] };
    const before = withStations();
    const stations = before.stations.map((s) => ({ ...s, departures: { rail: evenly(20) } }));
    const old = reduce(
      { ...before, stations, stationRules: { ...before.stationRules, departures: rule() } },
      {
        type: "stations/departures",
        rule: rule(),
        counted: { ...counted, substitutes: [{ operator: "SBB", date: SATURDAYS[0] }] },
      },
    );
    openDoc({ ...old, mapId: "saved" });
    await vi.waitFor(() => expect($newerDepartures.get()).not.toBeNull());
    expect(on()).toHaveLength(3);
    const [tip] = departureTips($doc.get(), $newerDepartures.get());
    expect(tip.text).toBe("There are new timetables for Sat 20 Mar: 1 station changes");
    openDoc(reduce($doc.get(), tip.fix!.action as Parameters<typeof reduce>[1]));
    expect(offs()).toEqual({ busy: undefined, quiet: "rare", lost: undefined });
    expect(departureTips($doc.get(), $newerDepartures.get())).toEqual([]);
  });

  /** A map from when something left every 24 min everywhere. */
  const savedMap = (mapId: string, more: Station[] = []): CreatorDoc => {
    const map = withStations({ mapId });
    return {
      ...map,
      stationRules: { ...map.stationRules, departures: rule() },
      stations: [...map.stations.map((s) => ({ ...s, departures: { rail: evenly(20) } })), ...more],
    };
  };
  const counted = (uid: string) =>
    vi.waitFor(() =>
      expect($doc.get().stations.find((s) => s.uid === uid)?.departures).toBeDefined(),
    );
  const update = () => {
    const [{ text, fix }] = departureTips($doc.get(), $newerDepartures.get());
    expect(text).toBe("Timetables changed for Sat 20 Mar: 1 station changes");
    dispatch(fix!.action as CreatorAction);
  };

  it("counts an added station without taking the newer timetable for the others", async () => {
    stubDepartures(often);
    openDoc(savedMap("pending"));
    await vi.waitFor(() => expect($newerDepartures.get()?.mapId).toBe("pending"));
    const added = station("new", "New", 8.54, 47.38, { custom: true });
    dispatch({ type: "stations/add", stations: [added] });
    await counted("new");
    expect(on()).toEqual(["busy", "quiet", "lost", "new"]);
    undo();
    expect(on()).toEqual(["busy", "quiet", "lost"]);
    update();
    expect(on()).toEqual(["busy", "lost"]);
    undo();
    expect(on()).toEqual(["busy", "quiet", "lost"]);
  });

  it("counts what a reopened map lacks, and asks before it changes the rest", async () => {
    stubDepartures(often);
    openDoc(savedMap("partial", [train("new", "New", 8.54, 47.38)]));
    await counted("new");
    expect(on()).toEqual(["busy", "quiet", "lost", "new"]);
    update();
    expect(offs()).toEqual({ busy: undefined, quiet: "rare", lost: undefined, new: undefined });
  });

  it("asks before a newer timetable changes a step to go back to", async () => {
    stubDepartures(often);
    const strict = savedMap("steps");
    const departures = rule({ every: 120 });
    const doc = { ...strict, stationRules: { ...strict.stationRules, departures } };
    openDoc(doc, { doc, past: [{ doc: strict }], future: [] });
    await vi.waitFor(() => expect($departuresState.get()).toBe("idle"));
    expect(departureTips($doc.get(), $newerDepartures.get()), "nothing changes here").toEqual([]);
    undo();
    expect(on()).toEqual(["busy", "quiet", "lost"]);
    update();
    expect(on()).toEqual(["busy", "lost"]);
  });

  it("fills gaps in the spacing when counts come, without moving others", () => {
    const at = (uid: string, lng: number, more: Partial<Station>) =>
      train(uid, uid, lng, 47.37, { departures: { rail: evenly(32) }, ...more });
    const doc = withStations({
      stations: [
        at("new", 8.53, { importance: 9, departures: undefined }),
        at("next", 8.532, { enabled: false, off: "spacing" }),
        at("chosen", 8.56, { pinned: true }),
        at("beside", 8.562, {}),
      ],
      stationRules: { modes: ["rail"], spacing: 1000, keepRail: false, departures: rule() },
    });
    const counts = new Map([["new", { rail: evenly(2) }]]);
    const more = { counts, substitutes: [], unusual: [] };
    const action = { type: "stations/counted", rule: rule(), counted: more } as const;
    const { stations } = reduce(doc, { ...action, onlyMissing: true });
    expect(stations.map((s) => s.off)).toEqual(["rare", undefined, undefined, undefined]);
  });

  it("keeps the rule in the game, to check its stations again later", async () => {
    stubDepartures(often);
    await open();
    await timeDepartures({ date: DAY, until: 1440 });
    limitDepartures({ every: 60, everyBy: { bus: 15 } });
    openDoc({ ...$doc.get(), name: "Zurich" });
    const game = assembleGame($doc.get());
    if (!game.ok) throw new Error(game.errors.join());
    expect(game.definition.hidingZones.departures).toEqual({
      ...{ date: DAY, from: "10:00", to: "24:00", everyMinutes: 60, everyMinutesBy: { bus: 15 } },
    });
    // By then, less leaves.
    vi.restoreAllMocks();
    stubDepartures(file([["Busy", 8.53, 47.37, [["rail", 0, every(240)]]]]));
    openDoc(docFromGame(game.definition));
    await vi.waitFor(() =>
      expect($doc.get().stations[0].departures).toMatchObject({ rail: { count: 2 } }),
    );
    expect(on(), "its maker chose them").toHaveLength(2);
    const [tip] = departureTips($doc.get(), null);
    expect(tip.text).toBe("1 station has too few departures on Sat 20 Mar");
  });

  it("keeps the day to go by that was chosen for a timetable that isn't out yet", async () => {
    stubDepartures(file([["Busy", 8.53, 47.37, [["rail", 0, every(30, 0, 1)]]]], "2220"));
    await open();
    await timeDepartures({ date: SATURDAYS[3], basedOn: DAY });
    limitDepartures({ every: 60 });
    expect($doc.get().stations[0].departures).toEqual({ rail: evenly(16) });
    const game = assembleGame({ ...$doc.get(), name: "Zurich" });
    if (!game.ok) throw new Error(game.errors.join());
    expect(game.definition.hidingZones.departures).toMatchObject({ basedOn: DAY });
    openDoc(docFromGame(JSON.parse(JSON.stringify(game.definition))));
    await vi.waitFor(() => expect($doc.get().stations[0].departures).toEqual({ rail: evenly(16) }));
    expect(departureTips($doc.get(), null).map(({ fix }) => fix?.label)).not.toContain("Remove");
  });

  it("isn't asked about departures by maps without a rule", async () => {
    const calls = stubDepartures(often);
    startMap("Zurich", zurich(), { stations: withStations().stations });
    await Promise.resolve();
    expect(calls.some(({ url }) => url.includes("frequencies"))).toBe(false);
  });
});

describe("a station's card", () => {
  afterEach(unmountAll);

  /** What it says: closed, and then each direction. */
  const show = async (shown: Station, more: Partial<DepartureRule> = {}) => {
    const map = { ...emptyDoc("medium", "meters"), playArea: zurich() };
    openDoc({ ...map, stationRules: { ...map.stationRules, departures: rule(more) } });
    await render(createElement(Departures, { station: shown }));
    return pageText();
  };
  const showLoaded = async (...shown: Parameters<typeof show>) => {
    await show(...shown);
    await vi.waitFor(() => expect(pageText()).toMatch(/longest wait|not used yet/));
    return pageText();
  };
  /** As in Neuhausen: more trains to Oerlikon, at less even times. */
  const uneven = () =>
    stubDepartures(
      file([
        [
          "Hub",
          8.54,
          47.38,
          [["rail", 0, every(30), [1, [0, 600, ...Array(8).fill([13, 43]).flat()]]]],
        ],
      ]),
    );
  const hub = (count: number, longestWait: number) =>
    train("hub", "Hub", 8.54, 47.38, { departures: { rail: { count, longestWait } } });

  it("says how often and how long for the same direction, the one the limit goes by", async () => {
    uneven();
    const often = await showLoaded(hub(17, 30));
    expect(often).toContain("Every 30 min to OerlikonSat 20 Mar, 10:00–18:00Longest wait 43 min");
    expect(often).toContain("Oerlikon 17, longest wait 43 min");
    expect(often).toContain("Thalwil 16, longest wait 30 min");
    await unmountAll();
    const strict = await showLoaded(hub(17, 30), { strict: true });
    expect(strict).toContain("Every 30 min to ThalwilSat 20 Mar, 10:00–18:00Longest wait 30 min");
    expect(strict).not.toContain("Newer");
  });

  it("tells a newer timetable from what the map goes by", async () => {
    uneven();
    const text = await showLoaded(hub(20, 24));
    expect(text).toMatch(/^Every 25 minSat 20 Mar, 10:00–18:00Newer timetable, not used yet: /);
    expect(text).toContain("not used yet: Every 30 min to Oerlikon. Longest wait 43 min");
    await unmountAll();
    expect(await showLoaded(hub(20, 24), { strict: true })).toMatch(
      /^Longest wait 24 minSat .* to Thalwil/,
    );
    await unmountAll();
    const unlisted = train("hub", "Hub", 8.54, 47.38, { departures: { rail: null } });
    expect(await showLoaded(unlisted)).toMatch(
      /^In no timetableSat .*not used yet: Every 30 min to Oer/,
    );
    await unmountAll();
    const gone = train("gone", "Gone", 8.58, 47.4, { departures: { rail: evenly(8) } });
    expect(await showLoaded(gone)).toMatch(/^Every 60 minSat .*not used yet: In no timetable$/);
  });

  it("only says what the limit goes by when the times don't load", async () => {
    stubServices({});
    expect(await show(hub(17, 30))).toBe("Every 30 minSat 20 Mar, 10:00–18:00");
    await unmountAll();
    const strict = await show(hub(17, 30), { strict: true });
    expect(strict).toBe("Longest wait 30 minSat 20 Mar, 10:00–18:00");
  });
});

describe("words", () => {
  it("say how often", () => {
    expect(showCount(16, WINDOW)).toBe("Every 30 min");
    expect(showCount(144, WINDOW)).toBe("Every 3 min");
    expect(showCount(3, WINDOW)).toBe("3 departures");
    expect(showCount(0, WINDOW)).toBe("No departures");
    expect(showLimit(rule({ every: 120 }))).toBe("every 2 h");
    expect(showLimit(rule({ everyBy: { bus: 15 } }))).toBe("mixed");
  });

  it("name the days to go by instead", () => {
    const substitutes = [
      { operator: "STIB", date: "2027-01-16" },
      { operator: "TEC", date: "2027-02-20" },
      { operator: "De Lijn", date: "2027-01-16" },
    ];
    expect(substitutesByDay({ substitutes })).toEqual([
      { date: "2027-01-16", operators: ["STIB", "De Lijn"] },
      { date: "2027-02-20", operators: ["TEC"] },
    ]);
  });

  it("leave out a rule that asks for nothing, or makes no sense", () => {
    expect(savedRule(rule({ every: 0 }))).toBeUndefined();
    const full = rule({ basedOn: SATURDAYS[0], strict: true, onlyListed: true });
    const saved = savedRule(full)!;
    expect(readRule(saved)).toEqual(full);
    expect(readRule({ ...saved, from: "19:00" })).toBeUndefined();
    expect(readRule({ ...saved, date: "2027-19-99" })).toBeUndefined();
    expect(readRule({ ...saved, date: "2027-02-30" })).toBeUndefined();
    expect(readRule({ ...saved, everyMinutes: -1 })).toBeUndefined();
    const older = { ...saved, basedOn: undefined };
    expect(readRule(older)).toEqual(rule({ strict: true, onlyListed: true }));
    for (const day of ["2027-02-30", "2027-03-14", "soon"]) {
      expect(readRule({ ...saved, basedOn: day }), day).toEqual(readRule(older));
    }
    expect(readRule({ ...saved, everyMinutesBy: { helicopter: 5 } })?.everyBy).toBeUndefined();
  });
});
