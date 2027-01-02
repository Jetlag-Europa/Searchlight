import { validWeatherScale, type WeatherSettings } from "@searchlight/shared";
import { z } from "zod";

export const metrics = {
  temperature: { label: "Temperature", unit: "°C", field: "temperature_2m" },
  wind: { label: "Wind speed", unit: " km/h", field: "wind_speed_10m" },
  air: { label: "Air quality", unit: " US AQI", field: "us_aqi" },
  rain: { label: "Chance of rain today", unit: "%", field: "rain_sum" },
  humidity: { label: "Relative humidity", unit: "%", field: "relative_humidity_2m" },
};
export const metricSchema = z.enum(["temperature", "wind", "air", "rain", "humidity"]);
export type Metric = z.infer<typeof metricSchema>;
export const WEATHER_SIDE = 7;
const side = WEATHER_SIDE;
const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-85).max(85);
export const snapshotSchema = z
  .object({
    version: z.literal(1),
    step: z.number(),
    temperatureUnit: z.enum(["C", "F"]).optional(),
    metric: metricSchema,
    askedAt: z.number().int().min(0).max(8640000000000000),
    bounds: z.tuple([longitude, latitude, longitude, latitude]),
    values: z.array(z.number().min(-200).max(5000)).length(side * side),
    seeker: z.number().min(-200).max(5000),
  })
  .strict()
  .refine(validWeatherScale)
  .refine(({ bounds: [w, s, e, n] }) => e > w && n > s);
export type Snapshot = z.infer<typeof snapshotSchema>;
type Bounds = Snapshot["bounds"];

export function weatherUnit(metric: Metric, temperatureUnit?: "C" | "F") {
  return metric === "temperature" && temperatureUnit === "F" ? "°F" : metrics[metric].unit;
}

// Round once, after interpolation. Decimal cleanup keeps half-steps and ties
// stable even for negative readings or a non-binary increment like 0.1.
export function roundWeather(value: number, step: number) {
  return Number((Math.round(Number((value / step).toFixed(8))) * step).toFixed(2));
}

// A single surface for both teams. Round only after interpolating so adjacent
// positions don't jump between readings at the edge of a grid cell.
export function reading(
  snapshot: Pick<Snapshot, "bounds" | "values" | "step">,
  lat: number,
  lng: number,
) {
  const value = rawReading(snapshot, lat, lng);
  return value === undefined ? undefined : roundWeather(value, snapshot.step);
}

export function rawReading(
  { bounds: [w, s, e, n], values }: Pick<Snapshot, "bounds" | "values">,
  lat: number,
  lng: number,
) {
  if (!(lng >= w && lng <= e && lat >= s && lat <= n)) return undefined;
  const x = ((lng - w) / (e - w)) * (side - 1);
  const y = ((lat - s) / (n - s)) * (side - 1);
  const i = Math.min(Math.floor(x), side - 2);
  const j = Math.min(Math.floor(y), side - 2);
  const row = (k: number) =>
    values[k * side + i] * (1 - (x - i)) + values[k * side + i + 1] * (x - i);
  return row(j) * (1 - (y - j)) + row(j + 1) * (y - j);
}

// Sample at pixel centers in Web Mercator, the projection Leaflet uses.
// Both maps compare the same rounded surface as the private lookup.
export function weatherDeltas(s: Snapshot, size: number) {
  const [w, south, e, north] = s.bounds;
  const project = (lat: number) => Math.asinh(Math.tan((lat * Math.PI) / 180));
  const top = project(north),
    bottom = project(south);
  const deltas = new Float64Array(size * size);
  for (let y = 0; y < size; y++) {
    const lat = (Math.atan(Math.sinh(top + ((bottom - top) * (y + 0.5)) / size)) * 180) / Math.PI;
    for (let x = 0; x < size; x++) {
      deltas[y * size + x] = reading(s, lat, w + ((e - w) * (x + 0.5)) / size)! - s.seeker;
    }
  }
  return deltas;
}

const incomplete = "Weather data is incomplete. Try again in a moment.";
function dailyChance(daily: Record<string, number[]>) {
  // Each ICON ensemble member forecasts a whole local day of rain and showers.
  const members = Object.keys(daily)
    .filter((k) => /^rain_sum(_member\d+)?$/.test(k))
    .filter(
      (k) =>
        Number.isFinite(daily[k]?.[0]) && Number.isFinite(daily[k.replace("rain", "showers")]?.[0]),
    );
  if (members.length < 10) throw new Error(incomplete);
  const wet = members.filter((key) => {
    const rain = daily[key]?.[0],
      showers = daily[key.replace("rain", "showers")]?.[0];
    return rain + showers >= 0.1;
  });
  return (100 * wet.length) / members.length;
}

export async function captureWeather(
  metric: Metric,
  bounds: Bounds,
  lat: number,
  lng: number,
  settings?: WeatherSettings,
): Promise<Snapshot> {
  const step = settings?.[metric] ?? 1;
  const temperatureUnit = metric === "temperature" ? (settings?.temperatureUnit ?? "C") : undefined;
  const [w, s, e, n] = bounds;
  if (
    !(
      w <= lng &&
      lng <= e &&
      s <= lat &&
      lat <= n &&
      e > w &&
      n > s &&
      s >= -85 &&
      n <= 85 &&
      w >= -180 &&
      e <= 180
    )
  )
    throw new Error("Place the seeker inside the game's map bounds.");
  const points = Array.from({ length: side * side }, (_, i) => [
    (s + ((n - s) * Math.floor(i / side)) / (side - 1)).toFixed(5),
    (w + ((e - w) * (i % side)) / (side - 1)).toFixed(5),
  ]);
  const url = new URL(
    metric === "air"
      ? "https://air-quality-api.open-meteo.com/v1/air-quality"
      : metric === "rain"
        ? "https://ensemble-api.open-meteo.com/v1/ensemble"
        : "https://api.open-meteo.com/v1/forecast",
  );
  url.searchParams.set("latitude", points.map((p) => p[0]).join(","));
  url.searchParams.set("longitude", points.map((p) => p[1]).join(","));
  if (metric === "rain") {
    url.searchParams.set("daily", "rain_sum,showers_sum");
    url.searchParams.set("models", "icon_seamless");
    url.searchParams.set("timezone", "auto");
    url.searchParams.set("forecast_days", "1");
  } else {
    url.searchParams.set("current", metrics[metric].field);
  }
  const askedAt = Date.now();
  async function fetchRows() {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(20000),
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
    if (!response.ok) throw new Error("Weather service unavailable. Please try again.");
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length !== points.length) throw new Error(incomplete);
    return rows;
  }
  let rows = await fetchRows();
  // Use the same calendar day across a time-zone boundary. Usually every
  // location has the same offset, so there is no need for a second call.
  if (metric === "rain") {
    const center = rows[Math.floor(rows.length / 2)];
    if (
      center?.timezone &&
      rows.some((row) => row?.utc_offset_seconds !== center.utc_offset_seconds)
    ) {
      url.searchParams.set("timezone", center.timezone);
      rows = await fetchRows();
    }
  }
  const values = rows.map((row, i) => {
    if ((row?.location_id ?? 0) !== i) throw new Error(incomplete);
    const value =
      metric === "rain" ? dailyChance(row.daily ?? {}) : row.current?.[metrics[metric].field];
    if (!Number.isFinite(value)) throw new Error(incomplete);
    // The provider returns Celsius. Store the grid in the chosen unit so
    // the same interpolation works in previews, rooms and standalone links.
    return temperatureUnit === "F" ? Number((value * 1.8 + 32).toFixed(6)) : (value as number);
  });
  return snapshotSchema.parse({
    version: 1,
    step,
    temperatureUnit,
    metric,
    askedAt,
    bounds,
    values,
    seeker: reading({ bounds, values, step }, lat, lng),
  });
}

export function weatherLink(snapshot: Snapshot, zones?: string) {
  const value = btoa(JSON.stringify(snapshotSchema.parse(snapshot)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
  return (
    location.origin + "/hider/#weather=" + value + (zones === undefined ? "" : "&zones=" + zones)
  );
}
export function readWeatherLink(value: string) {
  if (value.length > 4096) return null;
  try {
    return snapshotSchema.parse(JSON.parse(atob(value.replaceAll("-", "+").replaceAll("_", "/"))));
  } catch {
    return null;
  }
}
export function advice(snapshot: Snapshot, lat: number, lng: number) {
  const value = reading(snapshot, lat, lng);
  if (value === undefined) return "Outside this snapshot. Check your coordinates.";
  const result =
    value === snapshot.seeker
      ? "Tie · choose Higher or Lower"
      : value > snapshot.seeker
        ? "Higher"
        : "Lower";
  return value + weatherUnit(snapshot.metric, snapshot.temperatureUnit) + " · " + result;
}
