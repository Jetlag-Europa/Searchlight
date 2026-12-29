import type { DistanceUnit } from "@searchlight/shared";

import { convertDistanceUnit } from "@/lib/creator/presets";

/** "400 m", "1.5 km" or "0.25 mi", for a distance in the map's unit. */
export function showDistance(value: number, unit: DistanceUnit): string {
  if (unit === "miles") return `${round(value)} mi`;
  const meters = convertDistanceUnit(value, unit, "meters");
  return meters < 1000 ? `${round(meters)} m` : `${round(meters / 1000)} km`;
}

const round = (value: number) => Number(value.toPrecision(3)).toLocaleString("en");

const TYPED_UNITS: Record<string, DistanceUnit> = { m: "meters", km: "kilometers", mi: "miles" };

/** Reads "600", "1.5 km", "1,5 km" or "1,500 m" into the map's unit; null when it isn't a distance. */
export function readDistance(text: string, unit: DistanceUnit): number | null {
  const match = /^\s*(\d*[.,]?\d+)\s*(km|mi|m)?\s*$/i.exec(text);
  if (!match) return null;
  const isThousands = /^[1-9]\d{0,2},\d{3}$/.test(match[1]);
  const value = Number(match[1].replace(",", isThousands ? "" : "."));
  if (match[2]) return convertDistanceUnit(value, TYPED_UNITS[match[2].toLowerCase()], unit);
  if (unit === "miles") return value;
  // Meters, also for a game that counts in kilometers; but nobody means one and a half meters.
  return convertDistanceUnit(value, Number.isInteger(value) ? "meters" : "kilometers", unit);
}

type Steps = Record<DistanceUnit, readonly number[]>;
const stepsOf = (meters: readonly number[], miles: readonly number[]): Steps => ({
  meters,
  kilometers: meters.map((m) => m / 1000),
  miles,
});
/** Usual zone sizes. */
export const ZONE_STEPS = stepsOf(
  [
    100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1200, 1500, 2000, 2500,
    3000, 4000, 5000,
  ],
  [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.75, 1, 1.25, 1.5, 2, 2.5, 3],
);
/** The radar sizes on the cards. */
export const RADAR_STEPS = stepsOf(
  [500, 1000, 2000, 3000, 5000, 10000, 15000, 40000, 80000, 160000],
  [0.25, 0.5, 1, 3, 5, 10, 25, 50, 100],
);

/** A size in another unit: the usual one if there is one within `share` of it, else as exact as it gets. */
export function toUsual(
  value: number,
  from: DistanceUnit,
  to: DistanceUnit,
  steps: Steps,
  share: number,
): number {
  const exact = convertDistanceUnit(value, from, to);
  const off = (step: number) => Math.abs(step - exact);
  const nearest = steps[to].reduce((best, step) => (off(step) < off(best) ? step : best));
  return off(nearest) <= exact * share ? nearest : exact;
}

/** Least and most, in meters. */
export type Limits = readonly [min: number, max: number];
const ZONE_SIZES: Limits = [50, 50_000];
export const SPACINGS: Limits = [0, 50_000];
export const RADAR_SIZES: Limits = [50, 500_000];

/** A typed distance in the map's unit, or why it can't be used. */
export function checkDistance(
  text: string,
  unit: DistanceUnit,
  limits: Limits = ZONE_SIZES,
): { value: number } | { problem: string } {
  const value = readDistance(text, unit);
  // Round ones also in miles.
  const [min, max] = limits.map((meters) =>
    Number(convertDistanceUnit(meters, "meters", unit).toPrecision(1)),
  );
  if (value !== null && value >= min && value <= max) return { value };
  const isNumber = value !== null || /^\s*-\s*[\d.,]+/.test(text);
  return {
    problem: isNumber
      ? `Use ${showDistance(min, unit)} to ${showDistance(max, unit)}`
      : `Write it like ${unit === "miles" ? "0.25 mi" : "400 m"} or 1.5 km`,
  };
}

const KM2_PER_MI2 = 2.589988;

/** "3.4 km²", "1,729 km²", or square miles on a map in miles. */
export function showArea(km2: number, unit?: DistanceUnit): string {
  const area = unit === "miles" ? km2 / KM2_PER_MI2 : km2;
  const rounded = area < 10 ? Number(area.toPrecision(2)) : Math.round(area);
  return `${rounded.toLocaleString("en")} ${unit === "miles" ? "mi²" : "km²"}`;
}
