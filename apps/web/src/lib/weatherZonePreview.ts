import { MAX_WEATHER_ZONE_CHARS } from "@searchlight/shared";

export type WeatherZone = { lat: number; lng: number; lower: boolean; higher: boolean };

// Each coordinate and one eligibility flag fit in 24 bits. Eight URL-safe
// characters per zone keeps a 152-zone Randstad lookup under 2 KB for wind.
// Only the marker is rounded (within 3 m per axis). Eligibility uses the full geometry.
const scale = 20000;
function pack(value: number, eligible: boolean) {
  const n = Math.round((value + 180) * scale) * 2 + Number(eligible);
  return String.fromCharCode(n >>> 16, (n >>> 8) & 255, n & 255);
}

export function encodeWeatherZones(zones: WeatherZone[]) {
  if (zones.length * 8 > MAX_WEATHER_ZONE_CHARS) return undefined;
  return btoa(zones.map((z) => pack(z.lat, z.lower) + pack(z.lng, z.higher)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_");
}

export function decodeWeatherZones(encoded?: string): WeatherZone[] | undefined {
  if (
    encoded === undefined ||
    encoded.length > MAX_WEATHER_ZONE_CHARS ||
    encoded.length % 8 ||
    /[^a-zA-Z0-9_-]/.test(encoded)
  )
    return;
  const raw = atob(encoded.replaceAll("-", "+").replaceAll("_", "/"));
  const unpack = (i: number) =>
    (raw.charCodeAt(i) << 16) | (raw.charCodeAt(i + 1) << 8) | raw.charCodeAt(i + 2);
  const zones: WeatherZone[] = [];
  for (let i = 0; i < raw.length; i += 6) {
    const a = unpack(i),
      b = unpack(i + 3);
    const lat = (a >>> 1) / scale - 180,
      lng = (b >>> 1) / scale - 180;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || !((a | b) & 1)) return;
    zones.push({ lat, lng, lower: !!(a & 1), higher: !!(b & 1) });
  }
  return zones;
}
