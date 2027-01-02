import { describe, expect, it } from "vitest";

import { rulesForMore } from "@/lib/creator/build/settings";
import { spaceOut, zoneTips } from "@/lib/creator/checks/zones";
import {
  DEFAULT_MODE_ORDER,
  hasCustomSpacingRules,
  isKindExempt,
  isSpacingActive,
  spacingFor,
  thinStationsBySpacing,
  withKindSpacing,
} from "@/lib/creator/spacing";
import { curateStations, type StationRules } from "@/lib/creator/state/curate";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorAction, type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { spacingSummary, stationChoice } from "@/lib/creator/stationChoice";

import { rectanglePlayArea, station } from "./helpers/creatorFixtures";

const area = rectanglePlayArea([8.5, 47.35, 8.6, 47.42]);

const mk = (
  uid: string,
  lng: number,
  lat: number,
  modes: NonNullable<Station["modes"]>,
  extra: Partial<Station> = {},
): Station =>
  station(uid, uid, lng, lat, {
    osmId: `node/${uid}`,
    modes,
    modePriority:
      modes[0] === "rail"
        ? 6
        : modes[0] === "suburban"
          ? 5
          : modes[0] === "metro"
            ? 4
            : modes[0] === "tram"
              ? 3
              : modes[0] === "ferry" || modes[0] === "cable"
                ? 2
                : 1,
    ...extra,
  });

const docWith = (stations: Station[], rules: Partial<StationRules> = {}): CreatorDoc => ({
  ...emptyDoc(),
  playArea: area,
  stations,
  stationRules: {
    modes: ["rail", "suburban", "metro", "tram", "bus"],
    spacing: 0,
    keepRail: true,
    ...rules,
  },
});

const enabledUids = (stations: readonly Station[]) =>
  stations.filter((s) => s.enabled).map((s) => s.uid);

describe("configurable spacing rules", () => {
  it("can exempt only trains while applying spacing to metros", () => {
    // ~150 m apart horizontally at lat 47.37 (0.002 deg lng ≈ 150 m)
    const stations = [
      mk("train-1", 8.53, 47.37, ["rail"]),
      mk("train-2", 8.532, 47.37, ["rail"]),
      mk("metro-1", 8.531, 47.37, ["metro"]),
      mk("metro-2", 8.56, 47.37, ["metro"]),
      mk("metro-3", 8.562, 47.37, ["metro"]),
    ];
    // Default keepRail: true keeps both trains and all metros.
    const defaultRules: StationRules = {
      modes: ["rail", "metro"],
      spacing: 500,
      keepRail: true,
    };
    expect(enabledUids(curateStations(stations, defaultRules, area))).toEqual([
      "train-1",
      "train-2",
      "metro-1",
      "metro-2",
      "metro-3",
    ]);

    // Exempt only rail (`train`), space metros at 500 m.
    const trainOnlyExempt: StationRules = {
      ...defaultRules,
      ...withKindSpacing(defaultRules, "metro", undefined),
    };
    expect(isKindExempt(trainOnlyExempt, "rail")).toBe(true);
    expect(isKindExempt(trainOnlyExempt, "metro")).toBe(false);
    // train-1 & train-2 stay (exempt), metro-1 is dropped (150 m from train-1),
    // metro-2 stays, metro-3 is dropped (150 m from metro-2).
    expect(enabledUids(curateStations(stations, trainOnlyExempt, area))).toEqual([
      "train-1",
      "train-2",
      "metro-2",
    ]);
  });

  it("respects custom precedence order when stations compete for space", () => {
    const close = [
      mk("train-a", 8.53, 47.37, ["rail"]),
      mk("metro-a", 8.531, 47.37, ["metro"]),
      mk("tram-a", 8.5315, 47.37, ["tram"]),
      mk("bus-a", 8.532, 47.37, ["bus"]),
    ];
    const base: StationRules = {
      modes: ["rail", "metro", "tram", "bus"],
      spacing: 500,
      keepRail: false,
    };

    // Default order: Train > Metro > Tram > Boat > Cable > Bus -> Train wins.
    expect(enabledUids(curateStations(close, base, area))).toEqual(["train-a"]);

    // Metro first -> Metro wins.
    expect(
      enabledUids(
        curateStations(close, { ...base, modeOrder: ["metro", "rail", "tram", "bus"] }, area),
      ),
    ).toEqual(["metro-a"]);

    // Bus first -> Bus wins.
    expect(
      enabledUids(
        curateStations(close, { ...base, modeOrder: ["bus", "tram", "metro", "rail"] }, area),
      ),
    ).toEqual(["bus-a"]);
  });

  it("does not let a lower-precedence exempt mode eliminate a higher-precedence spaced mode", () => {
    const pair = [mk("train-a", 8.53, 47.37, ["rail"]), mk("metro-a", 8.531, 47.37, ["metro"])];
    const rules: StationRules = {
      modes: ["rail", "metro"],
      spacing: 500,
      keepRail: false,
      spacingBy: { rail: 0 }, // Train is Keep all, Metro is Spaced (500 m)
      modeOrder: ["metro", "rail"], // Metro has higher priority than Train
    };
    // Metro is checked first (stays), Train is checked second and is exempt (also stays).
    expect(enabledUids(curateStations(pair, rules, area))).toEqual(["train-a", "metro-a"]);

    // Contrast: when Train is above Metro, Train is placed first and blocks nearby Metro.
    const trainFirst: StationRules = { ...rules, modeOrder: ["rail", "metro"] };
    expect(enabledUids(curateStations(pair, trainFirst, area))).toEqual(["train-a"]);
  });

  it("supports custom per-type distances even when base spacing is 0", () => {
    // 0.004 deg lng ≈ 300 m, 0.009 deg lng ≈ 680 m at lat 47.37
    const stations = [
      mk("metro-1", 8.53, 47.37, ["metro"]),
      mk("metro-2", 8.534, 47.37, ["metro"]), // ~300 m from metro-1
      mk("bus-1", 8.55, 47.37, ["bus"]),
      mk("bus-2", 8.554, 47.37, ["bus"]), // ~300 m from bus-1
      mk("bus-3", 8.565, 47.37, ["bus"]), // ~1100 m from bus-1
    ];
    const rules: StationRules = {
      modes: ["metro", "bus"],
      spacing: 0,
      keepRail: false,
      spacingBy: { bus: 600 },
    };
    expect(isSpacingActive(rules)).toBe(true);
    expect(spacingFor(rules, "metro")).toBe(0);
    expect(spacingFor(rules, "bus")).toBe(600);
    // Metros stay (0 m), bus-2 is dropped (300 m < 600 m), bus-3 stays.
    expect(enabledUids(curateStations(stations, rules, area))).toEqual([
      "metro-1",
      "metro-2",
      "bus-1",
      "bus-3",
    ]);
  });

  it("handles multi-modal stations using only active chosen modes", () => {
    const stations = [
      mk("hub", 8.53, 47.37, ["rail", "tram"]),
      mk("tram-near", 8.531, 47.37, ["tram"]),
    ];
    // When only tram is active, `hub` is treated as tram (not exempt via rail).
    const tramOnly: StationRules = {
      modes: ["tram"],
      spacing: 500,
      keepRail: true,
    };
    const both: StationRules = {
      modes: ["rail", "tram"],
      spacing: 500,
      keepRail: true,
    };
    // With tram only, hub and tram-near compete as trams (hub wins alphabetically/importance, tram-near off).
    expect(enabledUids(curateStations(stations, tramOnly, area))).toEqual(["hub"]);
    // With metro also active and metro > tram, a rail+tram station with rail OFF does not beat metro!
    const withMetro = [
      mk("rail-tram", 8.53, 47.37, ["rail", "tram"]),
      mk("metro-1", 8.531, 47.37, ["metro"]),
    ];
    const metroAndTram: StationRules = {
      modes: ["metro", "tram"],
      spacing: 500,
      keepRail: true,
    };
    // rail is not chosen, so rail-tram is purely a tram and loses to exempt metro-1!
    expect(enabledUids(curateStations(withMetro, metroAndTram, area))).toEqual(["metro-1"]);
    expect(enabledUids(curateStations(stations, both, area))).toEqual(["hub"]);
  });

  it("allows disabling the busiest-hubs exception with keepHubs: false", () => {
    // 20 trams so top 10% (2) qualify as hubs; put two very busy trams 100 m apart.
    const trams: Station[] = [
      mk("hub-1", 8.53, 47.37, ["tram"], { importance: 100 }),
      mk("hub-2", 8.531, 47.37, ["tram"], { importance: 90 }),
      ...Array.from({ length: 18 }, (_, i) =>
        mk(`t-${i}`, 8.54 + i * 0.003, 47.38 + (i % 3) * 0.01, ["tram"], { importance: 1 }),
      ),
    ];
    const base: StationRules = { modes: ["tram"], spacing: 500, keepRail: true };
    // Default (keepHubs undefined -> true): both hub-1 and hub-2 stay despite being 100 m apart.
    const withHubs = curateStations(trams, base, area);
    expect(withHubs.find((s) => s.uid === "hub-1")?.enabled).toBe(true);
    expect(withHubs.find((s) => s.uid === "hub-2")?.enabled).toBe(true);

    // With keepHubs: false: hub-2 is spaced out by hub-1.
    const withoutHubs = curateStations(trams, { ...base, keepHubs: false }, area);
    expect(withoutHubs.find((s) => s.uid === "hub-1")?.enabled).toBe(true);
    expect(withoutHubs.find((s) => s.uid === "hub-2")?.enabled).toBe(false);
  });

  it("guards against 0 spacing without looping in Grid", () => {
    const stations = [mk("a", 8.53, 47.37, ["tram"]), mk("b", 8.5301, 47.37, ["tram"])];
    expect(enabledUids(thinStationsBySpacing(stations, { spacing: 0 }))).toEqual(["a", "b"]);
  });

  it("materializes legacy keepRail cleanly in withKindSpacing and detects custom rules", () => {
    const defaults: StationRules = {
      modes: ["rail", "metro", "tram"],
      spacing: 600,
      keepRail: true,
    };
    expect(hasCustomSpacingRules(defaults)).toBe(false);

    const onlyTrain = { ...defaults, ...withKindSpacing(defaults, "metro", undefined) };
    expect(onlyTrain).toMatchObject({ keepRail: false, spacingBy: { rail: 0 } });
    expect(hasCustomSpacingRules(onlyTrain)).toBe(true);

    const noneExempt = { ...onlyTrain, ...withKindSpacing(onlyTrain, "rail", undefined) };
    expect(noneExempt).toMatchObject({ keepRail: false, spacingBy: undefined });

    expect(
      hasCustomSpacingRules({
        ...defaults,
        modeOrder: ["metro", "rail", "tram", "ferry", "cable", "bus"],
      }),
    ).toBe(true);
    expect(hasCustomSpacingRules({ ...defaults, modeOrder: [...DEFAULT_MODE_ORDER] })).toBe(false);
    expect(hasCustomSpacingRules({ ...defaults, keepHubs: false })).toBe(true);
  });
});

describe("spacingSummary and stationChoice", () => {
  const stations = [
    mk("t1", 8.52, 47.37, ["rail"]),
    mk("m1", 8.53, 47.37, ["metro"]),
    mk("tr1", 8.54, 47.37, ["tram"]),
    mk("b1", 8.55, 47.37, ["bus"]),
  ];

  it("produces concise positive-first chip labels for every configuration", () => {
    expect(spacingSummary(docWith(stations, { spacing: 0 }))).toEqual({
      label: "Off",
      active: false,
    });
    expect(
      spacingSummary(docWith(stations, { modes: ["rail", "metro"], spacing: 600, keepRail: true })),
    ).toEqual({
      label: "600 m · none",
      active: false,
    });
    expect(spacingSummary(docWith(stations, { spacing: 600, keepRail: false }))).toEqual({
      label: "600 m · all",
      active: true,
    });
    expect(spacingSummary(docWith(stations, { spacing: 600, keepRail: true }))).toEqual({
      label: "600 m · Tram, Bus",
      active: true,
    });
    expect(
      spacingSummary(docWith(stations, { spacing: 600, keepRail: false, spacingBy: { rail: 0 } })),
    ).toEqual({
      label: "600 m · except Train",
      active: true,
    });
    expect(
      spacingSummary(docWith(stations, { spacing: 0, keepRail: false, spacingBy: { bus: 800 } })),
    ).toEqual({
      label: "800 m · Bus",
      active: true,
    });
    expect(
      spacingSummary(
        docWith(stations, {
          spacing: 600,
          keepRail: false,
          spacingBy: { rail: 0, metro: 300, bus: 1000 },
        }),
      ),
    ).toEqual({
      label: "300 m–1 km · except Train",
      active: true,
    });
  });

  it("leaves out kinds without a station the spacing could take out", () => {
    const withoutBus = stations.map((s) =>
      s.uid === "b1" ? { ...s, enabled: false, off: "fare" as const } : s,
    );
    const rules = { modes: ["rail", "bus"] as StationRules["modes"], spacing: 600 };
    expect(spacingSummary(docWith(withoutBus, rules)).label).toBe("600 m · none");
  });

  it("gives one distance where two look the same", () => {
    const rules = { spacing: 1001, keepRail: false, spacingBy: { bus: 1004 } };
    expect(spacingSummary(docWith(stations, rules)).label).toBe("1 km · all");
  });

  it("describes per-type spacing and disabled hubs in stationChoice", () => {
    const doc = docWith(stations, {
      spacing: 600,
      keepRail: false,
      spacingBy: { rail: 0, metro: 300 },
      keepHubs: false,
    });
    expect(stationChoice(doc).how).toBe(
      "all train stations, metro stations at least 300 m apart, tram and bus stops at least 600 m apart",
    );
  });
});

describe("integration with rulesForMore and spaceOut", () => {
  it("preserves spacingBy, modeOrder and keepHubs when rulesForMore adjusts buses", () => {
    const rules: StationRules = {
      modes: ["rail", "metro", "tram", "bus"],
      spacing: 600,
      keepRail: false,
      spacingBy: { rail: 0, bus: 1000 },
      modeOrder: ["metro", "rail", "tram", "ferry", "cable", "bus"],
      keepHubs: false,
    };
    const next = rulesForMore(rules, [], "medium", area);
    expect(next.spacingBy).toEqual({ rail: 0, bus: 1000 });
    expect(next.modeOrder).toEqual(["metro", "rail", "tram", "ferry", "cable", "bus"]);
    expect(next.keepHubs).toBe(false);
  });

  it("allows closer stations, with only the custom distances that still differ", () => {
    const line = (mode: "rail" | "tram", lat: number) =>
      Array.from({ length: 8 }, (_, i) => mk(`${mode}-${i}`, 8.51 + i * 0.006, lat, [mode]));
    const stations = [
      ...line("rail", 47.36),
      ...line("tram", 47.4),
      mk("bus", 8.55, 47.38, ["bus"]),
    ];
    const closer = (rules: Partial<StationRules>) => {
      const doc = docWith(stations, { modes: ["rail", "tram", "bus"], ...rules });
      const spaced = reduce(
        { ...doc, radius: 400, unit: "meters" },
        { type: "stations/rules", patch: {} },
      );
      const fix = zoneTips(spaced).find(({ fix }) => fix?.label.startsWith("Allow closer"))!.fix!;
      const { spacing, spacingBy } = reduce(spaced, fix.action as CreatorAction).stationRules;
      return { spacing, spacingBy };
    };
    // Trains would all be kept without one of their own.
    expect(closer({ spacing: 1000, spacingBy: { tram: 1500, rail: 2000 } })).toEqual({
      spacing: 400,
      spacingBy: { rail: 400 },
    });
    // "Keep all" stays, also while there is no distance for the others.
    expect(closer({ spacing: 0, keepRail: false, spacingBy: { rail: 0, tram: 1500 } })).toEqual({
      spacing: 0,
      spacingBy: { rail: 0, tram: 400 },
    });
  });

  it("keeps mixed distances, whichever is the widest", () => {
    const at = (uid: string, meters: number, mode: "tram" | "bus") =>
      mk(uid, 8.53 + meters / 75_390, 47.37, [mode]);
    const stations = [
      ...[0, 900, 1100].map((m) => at(`tram-${m}`, m, "tram")),
      ...[90, 200, 250, 2000].map((m) => at(`bus-${m}`, m, "bus")),
    ];
    const kept = thinStationsBySpacing(stations, { spacing: 100, spacingBy: { tram: 1000 } });
    expect(enabledUids(kept as Station[])).toEqual(["tram-0", "tram-1100", "bus-200", "bus-2000"]);
  });

  it("spaceOut prunes looser overrides, preserves stricter overrides, and respects modeOrder", () => {
    const close = [
      mk("train-a", 8.53, 47.37, ["rail"]),
      mk("metro-a", 8.531, 47.37, ["metro"]),
      mk("bus-a", 8.55, 47.37, ["bus"]),
      mk("bus-b", 8.558, 47.37, ["bus"]), // ~600 m from bus-a
    ];
    const doc = docWith(close, {
      modes: ["rail", "metro", "bus"],
      spacing: 200,
      keepRail: false,
      spacingBy: { rail: 0, bus: 1000 },
      modeOrder: ["metro", "rail", "tram", "ferry", "cable", "bus"],
    });
    const after = reduce(doc, spaceOut(doc, 500));
    expect(after.stationRules.spacing).toBe(500);
    expect(after.stationRules.spacingBy).toEqual({ bus: 1000 });
    // Metro beat Train because modeOrder puts Metro first; bus-b stays out under 1000 m bus rule.
    expect(enabledUids(after.stations)).toEqual(["metro-a", "bus-a"]);
  });
});
