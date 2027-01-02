import type { DistanceUnit, PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { showDistance } from "@/lib/creator/distance";
import { MODE_GROUPS, stopsOf } from "@/lib/creator/modes";
import { playAreaBounds } from "@/lib/creator/playArea";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import { sideOf } from "@/lib/creator/sources/areaShape";
import { curateStations, type StationRules } from "@/lib/creator/state/curate";
import { emptyDoc, SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";

const MEDIUM_FROM_KM2 = 30;
const LARGE_FROM_KM2 = 1500;
/** Zones of 500 m get lost in a whole country; half a mile is wide enough. */
const COUNTRY_FROM_KM2 = 10_000;
const COUNTRY_RADIUS_METERS = 1000;

export const sizeOf = (area: PlayAreaFeatureCollection): GameScale => {
  const km2 = sideOf(area) ** 2 / 1e6;
  return km2 < MEDIUM_FROM_KM2 ? "small" : km2 < LARGE_FROM_KM2 ? "medium" : "large";
};

/** Radars up to half the map's diagonal, as a larger one always says yes. */
function radarsFor(
  radars: readonly number[],
  unit: DistanceUnit,
  area: PlayAreaFeatureCollection,
): number[] {
  const [west, south, east, north] = playAreaBounds(area);
  const half = turf.distance([west, south], [east, north], { units: "meters" }) / 2;
  const fitting = radars.filter((r) => convertDistanceUnit(r, unit, "meters") <= half);
  return fitting.length > 0 ? fitting : radars.slice(0, 1);
}

/** A new map with the settings that suit the area and the size of the game. */
export function newDoc(
  name: string,
  playArea: PlayAreaFeatureCollection,
  unit: DistanceUnit,
  size = sizeOf(playArea),
): CreatorDoc {
  const doc = emptyDoc(size, unit);
  const isCountry = sideOf(playArea) ** 2 / 1e6 >= COUNTRY_FROM_KM2;
  return {
    ...doc,
    name,
    playArea,
    radius:
      isCountry && unit !== "miles"
        ? convertDistanceUnit(COUNTRY_RADIUS_METERS, "meters", unit)
        : doc.radius,
    stationRules: { ...doc.stationRules, auto: true },
    radars: radarsFor(doc.radars as number[], unit, playArea),
  };
}

/** How many zones a map of each size should have; maps people played have up to 480. */
const ZONE_TARGETS: Record<GameScale, { least: number; most: number }> = {
  small: { least: 40, most: 100 },
  medium: { least: 40, most: 300 },
  large: { least: 60, most: 420 },
};

const zonesWith = (stations: Station[], rules: StationRules, area: PlayAreaFeatureCollection) =>
  curateStations(stations, rules, area).filter((s) => s.enabled).length;

/** Leave out buses, then trams, when enough stations remain without them. */
function limitModes(
  chosen: StationRules,
  stations: Station[],
  area: PlayAreaFeatureCollection,
  { least, most }: { least: number; most: number },
  leftOut: StationRules["modes"] = ["bus", "tram"],
): StationRules {
  const count = (rules: StationRules) => zonesWith(stations, rules, area);
  let rules = chosen;
  for (const mode of leftOut) {
    if (!rules.modes.includes(mode)) continue;
    if (count(rules) <= most) return rules;
    const without = { ...rules, modes: rules.modes.filter((m) => m !== mode) };
    if (count(without) >= least) rules = without;
  }
  return rules;
}

/** Fills up with more kinds of transport until there are enough zones. */
const FILLERS: readonly StationRules["modes"][] = [["tram"], ["ferry", "cable"], ["bus"]];

interface StationChoice {
  rules: StationRules;
  /** There are too few stations without buses, which have to be downloaded first. */
  needsBuses: boolean;
}

/** From here on it is a lot of zones; those of played maps have up to 480. */
export const MOST_ZONES = 500;

/** What the app never chooses by itself. */
export const chosenByUser = ({
  fareZones,
  departures,
  spacingBy,
  modeOrder,
  keepHubs,
}: StationRules): Pick<
  StationRules,
  "fareZones" | "departures" | "spacingBy" | "modeOrder" | "keepHubs"
> => ({
  ...(fareZones && { fareZones }),
  ...(departures && { departures }),
  ...(spacingBy && { spacingBy }),
  ...(modeOrder && { modeOrder }),
  ...(keepHubs !== undefined && { keepHubs }),
});

/** Temporarily drop buses when a larger area would have too many zones. */
export function rulesForMore(
  rules: StationRules,
  stations: Station[],
  size: GameScale,
  area: PlayAreaFeatureCollection,
): StationRules {
  const { unthinned = rules } = rules;
  const { modes, spacing, keepRail } = unthinned;
  const usual: StationRules = {
    modes,
    spacing,
    keepRail,
    auto: rules.auto,
    ...chosenByUser(rules),
  };
  const { least } = ZONE_TARGETS[size];
  const next = limitModes(usual, stations, area, { least, most: MOST_ZONES }, ["bus"]);
  if (next === usual) return usual;
  return {
    ...next,
    unthinned: { modes, spacing, keepRail },
  };
}

/** What is different with other rules, for the user: "bus stops off". */
export function rulesChanged(
  before: StationRules,
  after: StationRules,
  stations: readonly Station[],
  unit: DistanceUnit,
): string[] {
  const has = ({ modes }: StationRules, group: (typeof MODE_GROUPS)[number]) =>
    group.modes.some((mode) => modes.includes(mode));
  const switched = MODE_GROUPS.filter(
    (group) =>
      has(before, group) !== has(after, group) &&
      stations.some((s) => s.off !== "area" && s.modes?.some((m) => group.modes.includes(m))),
  ).map((group) => `${stopsOf(group)} ${has(after, group) ? "on" : "off"}`);
  const apart = showDistance(convertDistanceUnit(after.spacing, "meters", unit), unit);
  return [
    ...switched,
    ...(before.spacing !== after.spacing ? [`stations at least ${apart} apart`] : []),
  ];
}

/** Which stations become zones: enough of them, not too many, and trains rather than buses. */
export function chooseStations(
  stations: Station[],
  size: GameScale,
  area: PlayAreaFeatureCollection,
  hasBuses: boolean,
  kept: ReturnType<typeof chosenByUser> = {},
): StationChoice {
  const target = ZONE_TARGETS[size];
  let rules: StationRules = {
    ...SIZE_DEFAULTS[size].stationRules,
    ...{ auto: true, ...kept },
  };
  const count = (some: StationRules) => zonesWith(stations, some, area);
  for (const more of FILLERS) {
    if (count(rules) >= target.least) break;
    if (more.includes("bus") && !hasBuses) return { rules, needsBuses: true };
    const next = { ...rules, modes: [...new Set([...rules.modes, ...more])] };
    // Thousands of bus stops are no use when none is in the chosen fare zones.
    if (more.includes("bus") && count(next) <= count(rules)) break;
    rules = next;
  }
  rules = limitModes(rules, stations, area, target);
  return { rules, needsBuses: false };
}
