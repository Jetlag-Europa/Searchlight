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

/** Without a unit, fewer meters than this are taken for kilometers. */
const FEWEST_BARE_METERS = 50;

/** Reads "600", "1.5 km", "1,5 km" or "1,500 m" into the map's unit; null when it isn't a distance. */
export function readDistance(text: string, unit: DistanceUnit): number | null {
  const match = /^\s*(\d*[.,]?\d+)\s*(km|mi|m)?\s*$/i.exec(text);
  if (!match) return null;
  const isThousands = /^[1-9]\d{0,2},\d{3}$/.test(match[1]);
  const value = Number(match[1].replace(",", isThousands ? "" : "."));
  if (match[2]) return convertDistanceUnit(value, TYPED_UNITS[match[2].toLowerCase()], unit);
  return unit === "meters" && value < FEWEST_BARE_METERS ? value * 1000 : value;
}

/** Least and most, in meters. */
type Limits = readonly [min: number, max: number];
export const ZONE_SIZES: Limits = [50, 50_000];
export const RADAR_SIZES: Limits = [50, 500_000];

/** A typed distance in the map's unit, or why it can't be used. */
export function checkDistance(
  text: string,
  unit: DistanceUnit,
  limits: Limits = ZONE_SIZES,
): { value: number } | { problem: string } {
  const value = readDistance(text, unit);
  const [min, max] = limits.map((meters) => convertDistanceUnit(meters, "meters", unit));
  if (value !== null && value >= min && value <= max) return { value };
  return { problem: `Use ${showDistance(min, unit)} to ${showDistance(max, unit)}` };
}

const KM2_PER_MI2 = 2.589988;

/** "3.4 km²", "1,729 km²", or square miles on a map in miles. */
export function showArea(km2: number, unit?: DistanceUnit): string {
  const area = unit === "miles" ? km2 / KM2_PER_MI2 : km2;
  const rounded = area < 10 ? Number(area.toPrecision(2)) : Math.round(area);
  return `${rounded.toLocaleString("en")} ${unit === "miles" ? "mi²" : "km²"}`;
}
