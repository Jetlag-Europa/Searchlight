import type { Bounds } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";
import { areaBox } from "@/lib/creator/sources/areaShape";
import { ask, SourceError } from "@/lib/creator/sources/net";
import type { Stop } from "@/lib/creator/sources/stations/source";
import type { FetchContext } from "@/lib/creator/sources/types";

const TRANSITOUS_URL = "https://api.transitous.org/api/v6/map/stops";

const TIMETABLE_MODES: Record<string, StationTypeId> = {
  HIGHSPEED_RAIL: "rail",
  LONG_DISTANCE: "rail",
  NIGHT_RAIL: "rail",
  REGIONAL_FAST_RAIL: "rail",
  REGIONAL_RAIL: "rail",
  SUBURBAN: "suburban",
  SUBWAY: "metro",
  TRAM: "tram",
  FERRY: "ferry",
  FUNICULAR: "cable",
  AERIAL_LIFT: "cable",
  BUS: "bus",
};

interface TransitousStop {
  name?: string;
  stopId?: string;
  lat: number;
  lon: number;
  importance?: number;
  modes?: string[];
}

/** Signals and test tracks in the timetables of railways: "Praha HN Lc105-Lc102", "V01435 …". */
const TECHNICAL = /\b\p{Lu}\d{4,}\b|\bLc?\d{3}|\b\d{4}\/\d{4}\b/u;
const RAILWAYS: readonly StationTypeId[] = ["rail", "suburban"];

/** Enough for a large country, in quarters of quarters. */
const MAX_SPLITS = 3;

/** Stops from timetables. It refuses boxes with too many stops, so those are asked for in quarters. */
async function stopsFromTimetables(
  [w, s, e, n]: Bounds,
  buses: boolean,
  signal: AbortSignal,
  splits = 0,
): Promise<Stop[]> {
  const wanted = Object.keys(TIMETABLE_MODES).filter((m) => (m === "BUS") === buses);
  const params = new URLSearchParams({
    min: `${s},${w}`,
    max: `${n},${e}`,
    grouped: "true",
    modes: wanted.join(","),
  });
  let stops: TransitousStop[];
  try {
    stops = await ask(`${TRANSITOUS_URL}?${params}`, {
      signal,
      timeoutMs: 20_000,
      read: (text) => JSON.parse(text) as TransitousStop[],
    });
  } catch (err) {
    if (!(err instanceof SourceError && /too many/i.test(err.message)) || splits === MAX_SPLITS) {
      throw err;
    }
    const x = (w + e) / 2;
    const y = (s + n) / 2;
    const quarters: Bounds[] = [
      [w, s, x, y],
      [x, s, e, y],
      [w, y, x, n],
      [x, y, e, n],
    ];
    const parts = quarters.map((box) => stopsFromTimetables(box, buses, signal, splits + 1));
    return (await Promise.all(parts)).flat();
  }
  return stops.flatMap(({ name, stopId, lat, lon, importance = 0, modes = [] }) => {
    const known = [
      ...new Set(modes.flatMap((m) => (wanted.includes(m) ? TIMETABLE_MODES[m] : []))),
    ];
    if (!name?.trim() || known.length === 0) return [];
    if (TECHNICAL.test(name) && known.some((mode) => RAILWAYS.includes(mode))) return [];
    return [
      {
        ref: `transitous:${stopId}`,
        name: name.trim(),
        lng: lon,
        lat,
        modes: known,
        isScheduled: true,
        importance,
      },
    ];
  });
}

/** Transitous, which joins the timetables that transport companies publish. */
export const timetables = {
  load: async (ctx: FetchContext) => ({
    stops: await stopsFromTimetables(areaBox(ctx.playArea), false, ctx.signal),
  }),
  loadBuses: (ctx: FetchContext) => stopsFromTimetables(areaBox(ctx.playArea), true, ctx.signal),
};
