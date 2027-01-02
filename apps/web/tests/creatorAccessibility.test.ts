import { validateGameDefinition } from "@searchlight/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  type AccessibilityRule,
  classifyStationAccessibility,
  DEFAULT_ACCESSIBILITY_RULE,
  lackOfAccessibility,
  needsAccessibilityReview,
  readAccessibilityRule,
  savedAccessibilityRule,
} from "@/lib/creator/accessibility";
import {
  $accessibilityState,
  $newerAccessibility,
  keepAccessibility,
  prepareAccessibility,
  setAccessibilityRule,
} from "@/lib/creator/build/accessibility";
import { chosenByUser } from "@/lib/creator/build/settings";
import { accessibilityTips } from "@/lib/creator/checks/accessibility";
import { assembleGame } from "@/lib/creator/derive";
import { changesOf, kmlOptions } from "@/lib/creator/exportActions";
import { buildGameKml } from "@/lib/creator/kml";
import { rulesText } from "@/lib/creator/rulesText";
import { lookUpAccessibility } from "@/lib/creator/sources/accessibility";
import {
  resetAccessibilityCache,
  type StationAccessibility,
} from "@/lib/creator/sources/accessibility/service";
import { curateStations } from "@/lib/creator/state/curate";
import { emptyDoc } from "@/lib/creator/state/defaults";
import { type CreatorDoc, reduce, type Station } from "@/lib/creator/state/doc";
import { docFromGame } from "@/lib/creator/state/fromGame";
import { $doc, openDoc, undo } from "@/lib/creator/state/store";
import { stationChoice } from "@/lib/creator/stationChoice";

import { rectanglePlayArea, station, stubServices } from "./helpers/creatorFixtures";

const GB_MODES = ["rail", "suburban", "metro", "tram", "cable"] as const;
const LONDON_AREA = rectanglePlayArea([-0.25, 51.45, 0.05, 51.58], "London");

const FARRINGDON: StationAccessibility = {
  id: "gb:tfl:HUBZFD",
  name: "Farringdon",
  lng: -0.10453,
  lat: 51.52033,
  modes: ["metro", "rail", "suburban"],
  codes: { naptan: ["HUBZFD"] },
  access: "full",
  boarding: "ramp",
  lifts: true,
  toilet: true,
  radarKey: true,
  note: "Elizabeth line, National Rail step-free to train; Circle, Hammersmith & City, Metropolitan step-free to platform (manual ramp)",
  source: "tfl",
  updated: "2026-10-20",
  byScope: [
    {
      modes: ["metro"],
      lines: ["Circle", "Hammersmith & City", "Metropolitan"],
      access: "full",
      boarding: "ramp",
      source: "tfl",
    },
    {
      modes: ["rail", "suburban"],
      lines: ["Elizabeth line"],
      access: "full",
      boarding: "level",
      source: "tfl",
    },
    {
      modes: ["rail"],
      lines: ["National Rail"],
      access: "full",
      boarding: "level",
      source: "tfl",
    },
  ],
};

const EUSTON: StationAccessibility = {
  id: "gb:tfl:HUBEUS",
  name: "Euston",
  lng: -0.13348,
  lat: 51.52799,
  modes: ["rail", "suburban", "metro"],
  access: "partial",
  boarding: "ramp",
  flags: ["partial_platforms"],
  source: "tfl",
  byScope: [
    {
      modes: ["rail", "suburban"],
      lines: ["Lioness"],
      access: "full",
      boarding: "ramp",
      source: "tfl",
    },
    {
      modes: ["metro"],
      lines: ["Northern", "Victoria"],
      access: "none",
      boarding: "step",
      source: "tfl",
    },
  ],
};

const WATERLOO_TUBE: StationAccessibility = {
  id: "gb:tfl:HUBWAT",
  name: "Waterloo",
  lng: -0.11342,
  lat: 51.50332,
  modes: ["metro"],
  access: "partial",
  boarding: "ramp",
  flags: ["partial_platforms"],
  lifts: true,
  source: "tfl",
  byScope: [
    { modes: ["metro"], lines: ["Jubilee"], access: "full", boarding: "level", source: "tfl" },
    {
      modes: ["metro"],
      lines: ["Waterloo & City"],
      access: "partial",
      boarding: "ramp",
      flags: ["partial_platforms"],
      source: "tfl",
    },
    {
      modes: ["metro"],
      lines: ["Bakerloo", "Northern"],
      access: "none",
      boarding: "step",
      source: "tfl",
    },
  ],
};

const BAKER_STREET: StationAccessibility = {
  id: "gb:tfl:940GZZLUBST",
  name: "Baker Street",
  lng: -0.15721,
  lat: 51.52273,
  modes: ["metro"],
  access: "none",
  boarding: "step",
  flags: ["interchange_only"],
  note: "Step-free interchange between platforms only; no step-free access to street",
  source: "tfl",
};

const OSM_RURAL: StationAccessibility = {
  id: "gb:crs:CNF",
  name: "Carnforth",
  lng: -2.769,
  lat: 54.129,
  modes: ["rail"],
  access: "partial",
  boarding: "unknown",
  flags: ["unverified_osm"],
  grade: "yes",
  gradeSystem: "osm",
  note: "Tagged wheelchair=yes on OpenStreetMap — verify before playing",
  source: "osm",
};

const GREEN_PARK: StationAccessibility = {
  id: "gb:tfl:940GZZLUGPK",
  name: "Green Park",
  lng: -0.1428,
  lat: 51.5067,
  modes: ["metro"],
  access: "full",
  boarding: "level",
  lifts: true,
  source: "tfl",
};

afterEach(() => {
  resetAccessibilityCache();
  $newerAccessibility.set(null);
  $accessibilityState.set("idle");
  vi.restoreAllMocks();
});

describe("accessibility classification truth table", () => {
  it("classifies Farringdon accurately across mode combinations and requirements", () => {
    const st: Pick<Station, "modes" | "accessibility"> = {
      modes: ["rail", "suburban", "metro"],
      accessibility: FARRINGDON,
    };
    // Rail/suburban only -> full for both to_platform and to_train.
    expect(classifyStationAccessibility(st, "to_platform", new Set(["rail"]), GB_MODES)).toBe(
      "full",
    );
    expect(classifyStationAccessibility(st, "to_train", new Set(["rail"]), GB_MODES)).toBe("full");
    // Metro only -> full to_platform, none to_train (Circle/H&C/Met need manual ramp).
    expect(classifyStationAccessibility(st, "to_platform", new Set(["metro"]), GB_MODES)).toBe(
      "full",
    );
    expect(classifyStationAccessibility(st, "to_train", new Set(["metro"]), GB_MODES)).toBe("none");
    // Rail + Metro -> full to_platform (all 6 platforms step-free!), partial to_train (Elizabeth/NR level, Tube ramp).
    expect(
      classifyStationAccessibility(st, "to_platform", new Set(["rail", "metro"]), GB_MODES),
    ).toBe("full");
    expect(classifyStationAccessibility(st, "to_train", new Set(["rail", "metro"]), GB_MODES)).toBe(
      "partial",
    );
  });

  it("classifies Euston, Waterloo, Baker Street, buses, and OSM rural stations safely", () => {
    // Euston: unreachable Northern/Victoria must never pass.
    const euston: Pick<Station, "modes" | "accessibility"> = {
      modes: ["rail", "suburban", "metro"],
      accessibility: EUSTON,
    };
    expect(classifyStationAccessibility(euston, "to_platform", new Set(["metro"]), GB_MODES)).toBe(
      "none",
    );
    expect(classifyStationAccessibility(euston, "to_train", new Set(["metro"]), GB_MODES)).toBe(
      "none",
    );
    expect(classifyStationAccessibility(euston, "to_platform", new Set(["rail"]), GB_MODES)).toBe(
      "full",
    );
    expect(classifyStationAccessibility(euston, "to_train", new Set(["rail"]), GB_MODES)).toBe(
      "none",
    );
    expect(
      classifyStationAccessibility(euston, "to_platform", new Set(["rail", "metro"]), GB_MODES),
    ).toBe("partial");
    expect(
      classifyStationAccessibility(euston, "to_train", new Set(["rail", "metro"]), GB_MODES),
    ).toBe("none");

    // Waterloo Tube: mixed lines within a single mode -> partial under both requirements.
    const waterloo: Pick<Station, "modes" | "accessibility"> = {
      modes: ["metro"],
      accessibility: WATERLOO_TUBE,
    };
    expect(
      classifyStationAccessibility(waterloo, "to_platform", new Set(["metro"]), GB_MODES),
    ).toBe("partial");
    expect(classifyStationAccessibility(waterloo, "to_train", new Set(["metro"]), GB_MODES)).toBe(
      "partial",
    );

    // Baker Street: interchange-only -> none for hiding/boarding/alighting.
    const baker: Pick<Station, "modes" | "accessibility"> = {
      modes: ["metro"],
      accessibility: BAKER_STREET,
    };
    expect(classifyStationAccessibility(baker, "to_platform", new Set(["metro"]), GB_MODES)).toBe(
      "none",
    );

    // Bus-only stop: not_assessed (never unknown, never excluded even when includeUnknown=false).
    const bus: Pick<Station, "modes" | "accessibility"> = { modes: ["bus"], accessibility: null };
    expect(
      classifyStationAccessibility(bus, "to_platform", new Set(["bus", "rail"]), GB_MODES),
    ).toBe("not_assessed");
    expect(
      lackOfAccessibility(
        bus,
        { requirement: "to_train", includePartial: false, includeUnknown: false },
        new Set(["bus", "rail"]),
        GB_MODES,
      ),
    ).toBeUndefined();

    // Mixed rail+bus stop with inaccessible rail: bus must NOT make the rail station pass.
    const railBus: Pick<Station, "modes" | "accessibility"> = {
      modes: ["metro", "bus"],
      accessibility: BAKER_STREET,
    };
    expect(
      classifyStationAccessibility(railBus, "to_platform", new Set(["metro", "bus"]), GB_MODES),
    ).toBe("none");

    // OSM rural station: partial under to_platform (unverified_osm), unknown under to_train (never silently none!).
    const rural: Pick<Station, "modes" | "accessibility"> = {
      modes: ["rail"],
      accessibility: OSM_RURAL,
    };
    expect(classifyStationAccessibility(rural, "to_platform", new Set(["rail"]), GB_MODES)).toBe(
      "partial",
    );
    expect(classifyStationAccessibility(rural, "to_train", new Set(["rail"]), GB_MODES)).toBe(
      "unknown",
    );
    expect(
      lackOfAccessibility(
        rural,
        { requirement: "to_train", includePartial: false, includeUnknown: true },
        new Set(["rail"]),
        GB_MODES,
      ),
    ).toBeUndefined();
    expect(
      lackOfAccessibility(
        rural,
        { requirement: "to_train", includePartial: false, includeUnknown: false },
        new Set(["rail"]),
        GB_MODES,
      ),
    ).toBe("unlisted-access");
  });
});

describe("curation, spacing precedence, host verdicts, and state invariants", () => {
  it("excludes inaccessible stations BEFORE spacing so they do not hide nearby step-free stations", () => {
    const rule: AccessibilityRule = {
      requirement: "to_platform",
      includePartial: true,
      includeUnknown: true,
    };
    // Two metro stations 100 m apart: Baker Street (inaccessible, higher importance) and Green Park (step-free).
    const s1 = station("s1", "Baker Street", -0.1572, 51.5227, {
      modes: ["metro"],
      importance: 100,
      accessibility: BAKER_STREET,
    });
    const s2 = station("s2", "Nearby Step-Free", -0.156, 51.5227, {
      modes: ["metro"],
      importance: 10,
      accessibility: GREEN_PARK,
    });
    const curated = curateStations(
      [s1, s2],
      { modes: ["metro"], spacing: 500, keepRail: false, accessibility: rule },
      LONDON_AREA,
      true,
      GB_MODES,
    );
    expect(curated[0].enabled).toBe(false);
    expect(curated[0].off).toBe("accessibility");
    expect(curated[1].enabled).toBe(true);
  });

  it("handles host verdicts (ok/no), spacing gap fill, requirement tightening, and re-download retention", () => {
    const doc: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: {
        modes: ["metro"],
        spacing: 500,
        keepRail: false,
        accessibility: { requirement: "to_platform", includePartial: true, includeUnknown: true },
      },
      accessibilityInfo: { coveredModes: [...GB_MODES], sources: [] },
      stations: [
        station("w", "Waterloo", -0.1134, 51.5033, {
          osmId: "node/1",
          modes: ["metro"],
          importance: 100,
          accessibility: WATERLOO_TUBE,
        }),
        station("g", "Green Park", -0.1125, 51.5033, {
          osmId: "node/2",
          modes: ["metro"],
          importance: 10,
          accessibility: GREEN_PARK,
        }),
      ],
    };

    // Initially Waterloo needs review.
    expect(
      needsAccessibilityReview(
        doc.stations[0],
        doc.stationRules.accessibility,
        new Set(["metro"]),
        GB_MODES,
      ),
    ).toBe(true);

    // Host marks Waterloo as "no" -> excluded as "accessibility" (not "user") and Green Park fills the spacing gap!
    const afterNo = reduce(doc, {
      type: "stations/accessDecision",
      uids: ["w"],
      decision: { verdict: "no", requirement: "to_platform" },
    });
    expect(afterNo.stations[0].enabled).toBe(false);
    expect(afterNo.stations[0].off).toBe("accessibility");
    expect(afterNo.stations[1].enabled).toBe(true);

    // Host marks Waterloo as "ok" with a player note under to_platform.
    const afterOk = reduce(doc, {
      type: "stations/accessDecision",
      uids: ["w"],
      decision: { verdict: "ok", note: "Use Jubilee line only", requirement: "to_platform" },
    });
    expect(
      needsAccessibilityReview(
        afterOk.stations[0],
        afterOk.stationRules.accessibility,
        new Set(["metro"]),
        GB_MODES,
      ),
    ).toBe(false);

    // Tightening requirement to to_train reopens review for an "ok" decision made under to_platform.
    const tightened = reduce(afterOk, {
      type: "stations/accessibility",
      rule: { requirement: "to_train", includePartial: true, includeUnknown: true },
    });
    expect(
      needsAccessibilityReview(
        tightened.stations[0],
        tightened.stationRules.accessibility,
        new Set(["metro"]),
        GB_MODES,
      ),
    ).toBe(true);

    // Re-fetching stations preserves explicit null accessibility and accessDecision.
    const withNull = {
      ...afterOk,
      stations: [
        ...afterOk.stations,
        station("u", "Unmatched", -0.1, 51.5, {
          osmId: "node/3",
          modes: ["metro"],
          accessibility: null,
        }),
      ],
    };
    const refetched = reduce(withNull, {
      type: "stations/fetched",
      stations: [
        station("w2", "Waterloo", -0.1134, 51.5033, { osmId: "node/1", modes: ["metro"] }),
        station("u2", "Unmatched", -0.1, 51.5, { osmId: "node/3", modes: ["metro"] }),
      ],
    });
    expect(refetched.stations.find((s) => s.osmId === "node/1")?.accessDecision?.note).toBe(
      "Use Jubilee line only",
    );
    expect(refetched.stations.find((s) => s.osmId === "node/3")?.accessibility).toBeNull();
  });

  it("preserves accessibility rule in chosenByUser", () => {
    const kept = chosenByUser({
      modes: ["rail"],
      spacing: 0,
      keepRail: true,
      accessibility: DEFAULT_ACCESSIBILITY_RULE,
    });
    expect(kept.accessibility).toEqual(DEFAULT_ACCESSIBILITY_RULE);
  });
});

describe("matching, schema round-trip, changesOf, rulesText, KML, and multi-region extensibility", () => {
  it("matches stations accurately and supports multiple regions (GB + mocked EU region)", async () => {
    stubServices({
      other: (url) => {
        if (!url.includes("/v1/")) return undefined;
        if (url.endsWith("/v1/regions.json")) {
          return {
            regions: [
              {
                id: "gb",
                name: "Great Britain",
                bounds: [-6, 49.9, 2, 59],
                modes: [...GB_MODES],
                stations: 2,
                updated: "2027-01-02",
                sources: [{ id: "tfl", name: "TfL", url: "https://tfl.gov.uk", license: "OGL" }],
              },
              {
                id: "ch",
                name: "Switzerland",
                bounds: [5.9, 45.8, 10.5, 47.8],
                modes: ["rail", "tram"],
                stations: 1,
                updated: "2027-01-02",
                sources: [{ id: "sbb", name: "SBB", url: "https://sbb.ch", license: "Open" }],
              },
            ],
          };
        }
        if (url.endsWith("/regions/gb/stations.json")) {
          return {
            id: "gb",
            name: "Great Britain",
            updated: "2027-01-02",
            modes: [...GB_MODES],
            sources: [{ id: "tfl", name: "TfL", url: "https://tfl.gov.uk", license: "OGL" }],
            stations: [FARRINGDON, BAKER_STREET],
          };
        }
        return undefined;
      },
    });

    const movedFarringdon = station("f1", "My Custom Name", -0.09, 51.53, {
      modes: ["rail", "metro"],
      moved: true,
      nameEdited: true,
      originalName: "Farringdon",
      originalAt: [-0.10453, 51.52033],
    });
    const busNearFarringdon = station("b1", "Farringdon", -0.10453, 51.52033, {
      modes: ["bus"],
    });
    const adjacentUnrelated = station("x1", "Barbican", -0.0978, 51.5204, {
      modes: ["metro"],
    });

    const res = await lookUpAccessibility(
      [movedFarringdon, busNearFarringdon, adjacentUnrelated],
      LONDON_AREA,
      new AbortController().signal,
    );
    expect(res.records.get("f1")?.id).toBe("gb:tfl:HUBZFD");
    // Bus stop never matches rail/metro station.
    expect(res.records.get("b1")).toBeNull();
    // Different-name station >90m away does not cross-match Farringdon.
    expect(res.records.get("x1")).toBeNull();
  });

  it("round-trips game.json cleanly, clears stale metadata when disabled, and detects changesOf", () => {
    const doc: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      name: "London Accessible",
      playArea: LONDON_AREA,
      stationRules: {
        modes: ["metro"],
        spacing: 0,
        keepRail: true,
        accessibility: { requirement: "to_train", includePartial: true, includeUnknown: false },
      },
      accessibilityInfo: { coveredModes: [...GB_MODES], sources: [] },
      stations: [
        station("gp", "Green Park", -0.1428, 51.5067, {
          modes: ["metro"],
          accessibility: GREEN_PARK,
        }),
        station("wt", "Waterloo", -0.1134, 51.5033, {
          modes: ["metro"],
          accessibility: WATERLOO_TUBE,
          accessDecision: { verdict: "ok", note: "Jubilee line only", requirement: "to_train" },
        }),
        station("bs", "Baker Street", -0.1572, 51.5227, {
          modes: ["metro"],
          enabled: false,
          off: "accessibility",
          accessibility: BAKER_STREET,
        }),
      ],
    };

    const assembled = assembleGame(doc);
    expect(assembled.ok).toBe(true);
    if (!assembled.ok) return;
    expect(validateGameDefinition(assembled.definition).valid).toBe(true);
    expect(assembled.definition.hidingZones.accessibility).toEqual({
      requirement: "to_train",
      excludeUnknown: true,
    });
    const wtFeature = assembled.definition.hidingZones.features.features.find(
      (f) => f.properties?.name === "Waterloo",
    );
    expect(wtFeature?.properties?.accessibility).toMatchObject({
      status: "partial",
      hostNote: "Jubilee line only",
      verdict: "ok",
    });

    // Reloading restores rule & host decision while stripping properties.accessibility from originalProperties.
    const reloaded = docFromGame(assembled.definition, {
      gameId: "g1",
      gameName: "London Accessible",
      revisionId: "r1",
    });
    expect(reloaded.stationRules.accessibility).toEqual({
      requirement: "to_train",
      includePartial: true,
      includeUnknown: false,
    });
    const reloadedWt = reloaded.stations.find((s) => s.name === "Waterloo")!;
    expect(reloadedWt.accessDecision).toEqual({
      verdict: "ok",
      note: "Jubilee line only",
      requirement: "to_train",
    });
    expect(reloadedWt.originalProperties?.accessibility).toBeUndefined();

    // Turning off accessibility strips both hidingZones.accessibility and per-station properties.accessibility!
    const cleared = reduce(reloaded, { type: "stations/accessibility", rule: undefined });
    const clearedNoNote = reduce(cleared, {
      type: "stations/accessDecision",
      uids: [reloadedWt.uid],
      decision: undefined,
    });
    const assembledOff = assembleGame(clearedNoNote);
    expect(assembledOff.ok).toBe(true);
    if (!assembledOff.ok) return;
    expect(assembledOff.definition.hidingZones.accessibility).toBeUndefined();
    for (const f of assembledOff.definition.hidingZones.features.features) {
      expect(f.properties?.accessibility).toBeUndefined();
    }

    // changesOf detects accessibility-only edits on hosted games.
    const ruleEdited = reduce(reloaded, {
      type: "stations/accessibility",
      rule: { requirement: "to_platform", includePartial: true, includeUnknown: true },
    });
    expect(changesOf(ruleEdited)).toContain("Step-free accessibility changed");

    // Rules text & station choice reflect step-free criteria, player notes, and lift reminder.
    expect(stationChoice(doc).how).toContain("step-free to train");
    const rules = rulesText(doc);
    expect(rules).toContain("Step-free to train");
    expect(rules).toContain("Waterloo (Jubilee line only)");
    expect(rules).toContain("Check live lift status");

    // KML export includes Blue pins (for full and host-checked!), XML-escaped descriptions, and "Left out (step-free)" folder.
    const { kml } = buildGameKml(assembled.definition, kmlOptions(doc));
    expect(kml).toContain("<name>Left out (step-free)</name>");
    expect(kml).toContain("Baker Street");
    expect(kml).toContain("<description>");
    expect(kml).toContain("Checked by host");
    expect(kml).toContain("Jubilee line only");
    expect(kml).toContain("icon-1739-1565C0");
  });

  it("handles West Hampstead multi-record rail+metro hubs without leaking rail pass onto metro (P0 regression)", async () => {
    const westHampsteadRail: StationAccessibility = {
      id: "gb:tfl:910GWHMPSTD",
      name: "West Hampstead",
      lng: -0.1912,
      lat: 51.5475,
      modes: ["rail", "suburban"],
      access: "full",
      boarding: "level",
      source: "tfl",
    };
    const westHampsteadTube: StationAccessibility = {
      id: "gb:tfl:940GZZLUWHP",
      name: "West Hampstead",
      lng: -0.1906,
      lat: 51.5469,
      modes: ["metro"],
      access: "none",
      boarding: "step",
      source: "tfl",
    };
    stubServices({
      other: (url) => {
        if (url.endsWith("/v1/regions.json")) {
          return {
            regions: [
              {
                id: "gb",
                name: "Great Britain",
                bounds: [-6, 49.9, 2, 59],
                modes: [...GB_MODES],
                stations: 2,
                updated: "2027-01-02",
                sources: [{ id: "tfl", name: "TfL", url: "https://tfl.gov.uk", license: "OGL" }],
              },
            ],
          };
        }
        if (url.endsWith("/regions/gb/stations.json")) {
          return {
            id: "gb",
            name: "Great Britain",
            updated: "2027-01-02",
            modes: [...GB_MODES],
            sources: [{ id: "tfl", name: "TfL", url: "https://tfl.gov.uk", license: "OGL" }],
            stations: [westHampsteadRail, westHampsteadTube],
          };
        }
        return undefined;
      },
    });

    const wh = station("wh", "West Hampstead", -0.1912, 51.5475, { modes: ["rail", "metro"] });
    const res = await lookUpAccessibility([wh], LONDON_AREA, new AbortController().signal);
    const merged = { ...wh, accessibility: res.records.get("wh") };
    // Rail only -> full; Metro only -> none (Jubilee is NOT step-free!); Rail+Metro -> partial!
    expect(classifyStationAccessibility(merged, "to_platform", new Set(["rail"]), GB_MODES)).toBe(
      "full",
    );
    expect(classifyStationAccessibility(merged, "to_platform", new Set(["metro"]), GB_MODES)).toBe(
      "none",
    );
    expect(
      classifyStationAccessibility(merged, "to_platform", new Set(["rail", "metro"]), GB_MODES),
    ).toBe("partial");

    // Even if ONLY the rail record existed in the dataset, metro-only must evaluate to unknown, NEVER full!
    const railOnlyRecord = { ...wh, accessibility: westHampsteadRail };
    expect(
      classifyStationAccessibility(railOnlyRecord, "to_platform", new Set(["metro"]), GB_MODES),
    ).toBe("unknown");
    expect(
      classifyStationAccessibility(
        railOnlyRecord,
        "to_platform",
        new Set(["rail", "metro"]),
        GB_MODES,
      ),
    ).toBe("partial");
  });

  it("handles all P1 edge cases: custom exclude, snapshot preservation offline, host note isolation, rulesText caveats, and no spurious respace", () => {
    // 1. Custom game Exclude verdict turns off the custom station cleanly & reversibly.
    const customDoc: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: {
        modes: [],
        spacing: 0,
        keepRail: true,
        accessibility: DEFAULT_ACCESSIBILITY_RULE,
      },
      stations: [
        station("c1", "Waterloo", -0.1134, 51.5033, { custom: true, accessibility: WATERLOO_TUBE }),
        station("c2", "Green Park", -0.1428, 51.5067, { custom: true, accessibility: GREEN_PARK }),
      ],
    };
    const excludedCustom = reduce(customDoc, {
      type: "stations/accessDecision",
      uids: ["c1"],
      decision: { verdict: "no", requirement: "to_platform" },
    });
    expect(excludedCustom.stations[0].enabled).toBe(false);
    expect(excludedCustom.stations[0].off).toBe("accessibility");

    // 2. Saving before live lookup preserves saved snapshot (no overwrite to "unknown") AND keeps hostNote separate from provider note.
    const withProviderNote: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: {
        modes: ["metro"],
        spacing: 0,
        keepRail: true,
        accessibility: DEFAULT_ACCESSIBILITY_RULE,
      },
      stations: [
        station("f", "Farringdon", -0.1045, 51.5203, {
          modes: ["metro"],
          accessibility: FARRINGDON,
          accessDecision: { verdict: "ok", requirement: "to_platform" }, // no host note!
        }),
      ],
    };
    const firstBuild = assembleGame(withProviderNote);
    expect(firstBuild.ok).toBe(true);
    if (!firstBuild.ok) return;
    const reopened = docFromGame(firstBuild.definition);
    // Provider note was NOT copied into accessDecision.note!
    expect(reopened.stations[0].accessDecision?.note).toBeUndefined();
    // Re-saving immediately (before live lookup runs) preserves saved status "full" rather than erasing to "unknown"!
    const quickResave = assembleGame(reopened);
    expect(quickResave.ok).toBe(true);
    if (!quickResave.ok) return;
    expect(
      quickResave.definition.hidingZones.features.features[0].properties?.accessibility,
    ).toMatchObject({
      status: "full",
      verdict: "ok",
    });

    // 3. rulesText warns when a pinned inaccessible station OR unknown station is enabled.
    const pinnedInaccessibleDoc: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: {
        modes: ["metro"],
        spacing: 0,
        keepRail: true,
        accessibility: DEFAULT_ACCESSIBILITY_RULE,
      },
      stations: [
        station("gp", "Green Park", -0.1428, 51.5067, {
          modes: ["metro"],
          accessibility: GREEN_PARK,
        }),
        station("bs", "Baker Street", -0.1572, 51.5227, {
          modes: ["metro"],
          pinned: true,
          accessibility: BAKER_STREET,
        }),
      ],
    };
    expect(rulesText(pinnedInaccessibleDoc)).toContain("some enabled stations don't meet this");

    // 4. Turning on accessibility rule when all stations already pass does NOT respace/drop passing stations.
    const twoClosePass: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: { modes: ["metro"], spacing: 500, keepRail: false },
      stations: [
        station("a", "Green Park", -0.1428, 51.5067, {
          modes: ["metro"],
          pinned: true,
          accessibility: GREEN_PARK,
        }),
        station("b", "Nearby Step-Free", -0.142, 51.5067, {
          modes: ["metro"],
          accessibility: GREEN_PARK,
        }),
      ],
    };
    const afterRule = reduce(twoClosePass, {
      type: "stations/accessibility",
      rule: DEFAULT_ACCESSIBILITY_RULE,
    });
    expect(afterRule.stations.every((s) => s.enabled)).toBe(true);
  });

  it("validates saved/read accessibility rules defensively and produces tips for custom games", () => {
    expect(readAccessibilityRule(savedAccessibilityRule(DEFAULT_ACCESSIBILITY_RULE))).toEqual(
      DEFAULT_ACCESSIBILITY_RULE,
    );
    expect(readAccessibilityRule(undefined)).toBeUndefined();

    const customDoc: CreatorDoc = {
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: {
        modes: [],
        spacing: 0,
        keepRail: true,
        accessibility: DEFAULT_ACCESSIBILITY_RULE,
      },
      stations: [
        station("b", "Baker Street", -0.1572, 51.5227, {
          custom: true,
          accessibility: BAKER_STREET,
        }),
        station("w", "Waterloo", -0.1134, 51.5033, {
          custom: true,
          accessibility: WATERLOO_TUBE,
        }),
      ],
    };
    const tips = accessibilityTips(customDoc, null);
    expect(tips.some((t) => t.id.startsWith("accessibility-custom:"))).toBe(true);
    expect(tips.some((t) => t.id.startsWith("accessibility-review:"))).toBe(true);
  });

  it("loads lazily via prepareAccessibility and supports undo cleanly", async () => {
    stubServices({
      other: (url) => {
        if (url.endsWith("/v1/regions.json")) {
          return {
            regions: [
              {
                id: "gb",
                name: "Great Britain",
                bounds: [-6, 49.9, 2, 59],
                modes: [...GB_MODES],
                stations: 2,
                updated: "2027-01-02",
                sources: [{ id: "tfl", name: "TfL", url: "https://tfl.gov.uk", license: "OGL" }],
              },
            ],
          };
        }
        if (url.endsWith("/regions/gb/stations.json")) {
          return {
            id: "gb",
            name: "Great Britain",
            updated: "2027-01-02",
            modes: [...GB_MODES],
            sources: [{ id: "tfl", name: "TfL", url: "https://tfl.gov.uk", license: "OGL" }],
            stations: [GREEN_PARK, BAKER_STREET],
          };
        }
        return undefined;
      },
    });

    openDoc({
      ...emptyDoc("small", "meters"),
      playArea: LONDON_AREA,
      stationRules: { modes: ["metro"], spacing: 0, keepRail: true },
      stations: [
        station("gp", "Green Park", -0.1428, 51.5067, { modes: ["metro"] }),
        station("bs", "Baker Street", -0.1572, 51.5227, { modes: ["metro"] }),
      ],
    });
    const stop = keepAccessibility();
    await prepareAccessibility();
    expect($accessibilityState.get()).toBe("idle");
    expect($doc.get().stations[0].accessibility?.id).toBe("gb:tfl:940GZZLUGPK");
    expect($doc.get().stations[1].accessibility?.id).toBe("gb:tfl:940GZZLUBST");

    setAccessibilityRule(DEFAULT_ACCESSIBILITY_RULE);
    expect(
      $doc
        .get()
        .stations.filter((s) => s.enabled)
        .map((s) => s.name),
    ).toEqual(["Green Park"]);

    undo();
    expect($doc.get().stationRules.accessibility).toBeUndefined();
    expect($doc.get().stations.filter((s) => s.enabled)).toHaveLength(2);
    stop();
  });
});
