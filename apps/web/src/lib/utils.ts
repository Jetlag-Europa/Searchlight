import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// crypto.randomUUID() requires a secure context (HTTPS/localhost).
// This works on plain HTTP (e.g. local network IP).
export function randomUUID(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * A whole number with its thousands separated, as toLocaleString("en") writes
 * it. That loads the locale's data on its first call, which took the page
 * some 10 ms while it drew its first map.
 */
function groupThousands(value: number): string {
  if (!Number.isSafeInteger(value) || Object.is(value, -0)) return value.toLocaleString("en");
  return String(value).replace(/\B(?=(\d{3})+$)/g, ",");
}

/**
 * A distance for display in the player's unit: "850 m" or "12.345 km" in
 * kilometres, "0.531 mi" or "420 ft" in miles, "12,345 m" in meters.
 */
export function formatDistance(meters: number, unit: "meters" | "kilometers" | "miles"): string {
  if (unit === "miles") {
    const miles = meters / 1609.344;
    if (miles < 0.1) return `${Math.round(meters / 0.3048)} ft`;
    return `${miles.toFixed(3)} mi`;
  }
  const rounded = Math.round(meters);
  if (unit === "meters" || rounded < 1000) {
    return `${groupThousands(rounded)} m`;
  }
  return `${(rounded / 1000).toFixed(3)} km`;
}

/** The first item for each key, in order. */
export function uniqBy<T>(items: T[], key: (item: T) => unknown): T[] {
  const seen = new Set<unknown>();
  return items.filter((item) => {
    const k = key(item);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
