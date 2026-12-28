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

/** Reads "600", "600 m" or "1.5km" into the map's unit; null when it isn't a distance. */
export function readDistance(text: string, unit: DistanceUnit): number | null {
  const match = /^\s*(\d*[.,]?\d+)\s*(km|mi|m)?\s*$/i.exec(text);
  if (!match) return null;
  const value = Number(match[1].replace(",", "."));
  if (!(value > 0)) return null;
  const typed = match[2] && TYPED_UNITS[match[2].toLowerCase()];
  return typed ? convertDistanceUnit(value, typed, unit) : value;
}

/** "3.4 km²", "92 km²", "1,729 km²" */
export const showArea = (km2: number): string =>
  `${(km2 < 10 ? Number(km2.toPrecision(2)) : Math.round(km2)).toLocaleString("en")} km²`;
