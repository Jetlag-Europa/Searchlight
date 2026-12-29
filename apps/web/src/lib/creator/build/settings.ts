import type { DistanceUnit, PlayAreaFeatureCollection } from "@searchlight/shared";
import * as turf from "@turf/turf";

import { playAreaBounds } from "@/lib/creator/playArea";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import { sideOf } from "@/lib/creator/sources/areaShape";
import { curateStations, type StationRules } from "@/lib/creator/state/curate";
import { emptyDoc, SIZE_DEFAULTS } from "@/lib/creator/state/defaults";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";

const MEDIUM_FROM_KM2 = 30;
const LARGE_FROM_KM2 = 1500;
/** Zones of 500 m get lost in a whole country. */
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

/** A new map with the settings that suit the area. */
export function newDoc(
  name: string,
  playArea: PlayAreaFeatureCollection,
  unit: DistanceUnit,
): CreatorDoc {
  const doc = emptyDoc(sizeOf(playArea), unit);
  const isCountry = sideOf(playArea) ** 2 / 1e6 >= COUNTRY_FROM_KM2;
  return {
    ...doc,
    name,
    playArea,
    radius: isCountry ? convertDistanceUnit(COUNTRY_RADIUS_METERS, "meters", unit) : doc.radius,
    stationRules: { ...doc.stationRules, auto: true },
    radars: radarsFor(doc.radars as number[], unit, playArea),
  };
}

/** How many zones a map of each size should have. */
const ZONE_TARGETS: Record<GameScale, { least: number; most: number }> = {
  small: { least: 40, most: 100 },
  medium: { least: 40, most: 250 },
  large: { least: 60, most: 400 },
};

const zonesWith = (stations: Station[], rules: StationRules, area: PlayAreaFeatureCollection) =>
  curateStations(stations, rules, area).filter((s) => s.enabled).length;

const WIDEST_SPACING_METERS = 20_000;

/** The size's own rules, or the first ones wider apart that don't leave too many zones. */
function widened(
  rules: StationRules,
  stations: Station[],
  area: PlayAreaFeatureCollection,
  most: number,
): StationRules {
  if (zonesWith(stations, rules, area) <= most) return rules;
  let wider = { ...rules, keepRail: false };
  // The limit is for stations no spacing takes out, such as those added by hand.
  while (zonesWith(stations, wider, area) > most && wider.spacing < WIDEST_SPACING_METERS) {
    const spacing = wider.spacing * 1.25;
    wider = { ...wider, spacing: Math.round(spacing / 50) * 50 };
  }
  return wider;
}

/** Fills up with more kinds of transport until there are enough zones. */
const FILLERS: readonly StationRules["modes"][] = [["tram"], ["ferry", "cable"], ["bus"]];

interface StationChoice {
  rules: StationRules;
  /** There are too few stations without buses, which have to be downloaded first. */
  needsBuses: boolean;
}

/** Which stations become zones: enough of them, not too many, and trains rather than buses. */
export function chooseStations(
  stations: Station[],
  size: GameScale,
  area: PlayAreaFeatureCollection,
  hasBuses: boolean,
): StationChoice {
  const { least, most } = ZONE_TARGETS[size];
  let rules: StationRules = { ...SIZE_DEFAULTS[size].stationRules, auto: true };
  for (const more of FILLERS) {
    if (zonesWith(stations, rules, area) >= least) break;
    if (more.includes("bus") && !hasBuses) return { rules, needsBuses: true };
    rules = { ...rules, modes: [...new Set([...rules.modes, ...more])] };
  }
  return { rules: widened(rules, stations, area, most), needsBuses: false };
}
