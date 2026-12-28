import type { DistanceUnit } from "@searchlight/shared";

import { MY_MAPS_MOBILE_MAX_LAYERS } from "@/lib/creator/kml";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import type { StationRules } from "@/lib/creator/state/curate";
import type { CreatorDoc } from "@/lib/creator/state/doc";

interface SizeDefaults {
  label: string;
  /** Meters. */
  radius: number;
  radars: number[];
  stationRules: StationRules;
}

/** Starting points by game size, from the rulebook and from the maps people played. */
export const SIZE_DEFAULTS: Record<GameScale, SizeDefaults> = {
  small: {
    label: "Small",
    radius: 400,
    radars: [500, 1000, 2000, 5000],
    stationRules: { modes: ["rail", "suburban", "metro", "tram"], spacing: 400, keepRail: true },
  },
  medium: {
    label: "Medium",
    radius: 400,
    radars: [500, 1000, 2000, 5000, 10000, 15000],
    stationRules: { modes: ["rail", "suburban", "metro", "tram"], spacing: 600, keepRail: true },
  },
  large: {
    label: "Large",
    radius: 500,
    radars: [500, 1000, 2000, 5000, 10000, 15000, 40000, 80000],
    stationRules: { modes: ["rail", "suburban", "metro"], spacing: 750, keepRail: false },
  },
};

export const newMapId = () => crypto.randomUUID();

/** An empty map with a size's settings. */
export function emptyDoc(size: GameScale = "medium", unit: DistanceUnit = "meters"): CreatorDoc {
  const { radius, radars, stationRules } = SIZE_DEFAULTS[size];
  const convert = (m: number) => convertDistanceUnit(m, "meters", unit);
  return {
    mapId: newMapId(),
    name: "",
    customId: "",
    size,
    unit,
    radius: convert(radius),
    tiers: {},
    radars: radars.map(convert),
    thermometer: true,
    stationNameLength: true,
    playArea: null,
    stations: [],
    stationRules,
    extraZones: [],
    layers: [],
    englishNames: false,
    customEndpoint: "",
    kml: { maxLayers: MY_MAPS_MOBILE_MAX_LAYERS, playArea: true, circles: true },
    preserved: null,
    replaces: null,
  };
}
