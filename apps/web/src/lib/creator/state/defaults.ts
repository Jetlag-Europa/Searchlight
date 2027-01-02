import type { DistanceUnit } from "@searchlight/shared";

import { MY_MAPS_MOBILE_MAX_LAYERS } from "@/lib/creator/kmlPlan";
import { convertDistanceUnit, type GameScale } from "@/lib/creator/presets";
import type { StationRules } from "@/lib/creator/state/curate";
import type { CreatorDoc } from "@/lib/creator/state/doc";

interface SizeDefaults {
  label: string;
  /** Meters. */
  radius: number;
  radars: number[];
  /** What the rulebook uses in miles, as converted meters aren't round. */
  miles: { radius: number; radars: number[] };
  stationRules: StationRules;
}

/** Starting points by game size, from the rulebook and from the maps people played. */
export const SIZE_DEFAULTS: Record<GameScale, SizeDefaults> = {
  small: {
    label: "Small",
    radius: 400,
    radars: [500, 1000, 2000, 5000],
    miles: { radius: 0.25, radars: [0.25, 0.5, 1, 3] },
    stationRules: { modes: ["rail", "suburban", "metro", "tram"], spacing: 0, keepRail: true },
  },
  medium: {
    label: "Medium",
    radius: 400,
    radars: [500, 1000, 2000, 5000, 10000, 15000],
    miles: { radius: 0.25, radars: [0.25, 0.5, 1, 3, 5, 10] },
    stationRules: { modes: ["rail", "suburban", "metro", "tram"], spacing: 0, keepRail: true },
  },
  large: {
    label: "Large",
    radius: 500,
    radars: [500, 1000, 2000, 5000, 10000, 15000, 40000, 80000],
    miles: { radius: 0.5, radars: [0.25, 0.5, 1, 3, 5, 10, 25, 50] },
    stationRules: { modes: ["rail", "suburban", "metro"], spacing: 0, keepRail: true },
  },
};

/** What pins put on the map are called until they get a name. */
export const NEW_STATION = "New station";
export const NEW_PLACE = "New place";
export const NEW_QUESTION = "New question";
/** Whether a pin placed by hand still waits for its name. */
export const isUnnamed = ({ name }: { name: string }) => name === NEW_STATION || name === NEW_PLACE;

/** "Graz (Copy)", then "Graz (Copy 2)" */
export function copyName(name: string): string {
  const copy = /^(.*) \(Copy(?: (\d+))?\)$/.exec(name);
  return copy ? `${copy[1]} (Copy ${Number(copy[2] ?? 1) + 1})` : `${name} (Copy)`;
}

export const newMapId = () => crypto.randomUUID();

/** An empty map with a size's settings. */
export function emptyDoc(size: GameScale = "medium", unit: DistanceUnit = "meters"): CreatorDoc {
  const { stationRules, miles, ...meters } = SIZE_DEFAULTS[size];
  const { radius, radars } =
    unit === "miles"
      ? miles
      : {
          radius: convertDistanceUnit(meters.radius, "meters", unit),
          radars: meters.radars.map((m) => convertDistanceUnit(m, "meters", unit)),
        };
  return {
    mapId: newMapId(),
    name: "",
    customId: "",
    size,
    unit,
    radius,
    tiers: {},
    radars: [...radars],
    thermometer: true,
    weather: false,
    stationNameLength: true,
    playArea: null,
    stations: [],
    stationRules,
    extraZones: [],
    layers: [],
    englishNames: false,
    kml: { maxLayers: MY_MAPS_MOBILE_MAX_LAYERS, playArea: true, circles: true },
    preserved: null,
    replaces: null,
  };
}
