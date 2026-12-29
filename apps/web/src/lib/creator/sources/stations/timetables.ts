import type { Bounds } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";
import { areaBox, isWide } from "@/lib/creator/sources/areaShape";
import { ask, SourceError } from "@/lib/creator/sources/net";
import type { StationSource, Stop } from "@/lib/creator/sources/stations/source";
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
  /** Whatever a company writes there, such as the two streets that cross. */
  description?: string;
  stopId?: string;
  lat: number;
  lon: number;
  importance?: number;
  modes?: string[];
}

/** Signals and test tracks in the timetables of railways: "Praha HN Lc105-Lc102", "V01435 …". */
const TECHNICAL = /\b\p{Lu}\d{4,}\b|\bLc?\d{3}|\b\d{4}\/\d{4}\b/u;
const RAILWAYS: readonly StationTypeId[] = ["rail", "suburban"];

/** "Arenal Grande y Uruguay" */
const CROSSING = /\S (y|&) \p{L}/u;
/** "A.GDE.Y URUGUAY", "C.MA. RAMIREZ" */
const ABBREVIATED = /\p{L}\.[\p{L}\d]|(^|\s)\p{L}\./u;

/**
 * Bus stops named after the crossing they are at, where a name is abbreviated or several have
 * it: six stops along the Garibaldi are called that.
 */
function withCrossings(stops: readonly TransitousStop[]): (TransitousStop & { called?: string })[] {
  const uses = Map.groupBy(stops, (s) => s.name);
  return stops.map((stop) => {
    const { name = "", description = "" } = stop;
    const isShared = uses.get(name)?.some((s) => s.description !== description);
    return CROSSING.test(description) && (isShared || ABBREVIATED.test(name))
      ? { ...stop, name: description, called: name }
      : stop;
  });
}

/** Most answers take a second or two, those for a whole country much longer. */
const TIMEOUT_MS = 8_000;
const WIDE_TIMEOUT_MS = 20_000;
/** Trains are asked for before buses: when it hung for those, nobody waits for it again. */
const SILENT_MS = 10_000;
let silentUntil = 0;

/** Enough for a large country, in quarters of quarters. */
const MAX_SPLITS = 3;

/** Stops from timetables. It refuses boxes with too many stops, so those are asked for in quarters. */
async function stopsFromTimetables(
  [w, s, e, n]: Bounds,
  buses: boolean,
  request: { signal: AbortSignal; timeoutMs: number },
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
  if (Date.now() < silentUntil) throw new SourceError("Timetables: still no answer");
  try {
    stops = await ask(`${TRANSITOUS_URL}?${params}`, {
      ...request,
      read: (text) => JSON.parse(text) as TransitousStop[],
    });
  } catch (err) {
    if (err instanceof SourceError && err.isTimeout) silentUntil = Date.now() + SILENT_MS;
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
    const parts = quarters.map((box) => stopsFromTimetables(box, buses, request, splits + 1));
    return (await Promise.all(parts)).flat();
  }
  const named: ReturnType<typeof withCrossings> = buses ? withCrossings(stops) : stops;
  return named.flatMap(({ name, called, stopId, lat, lon, importance = 0, modes = [] }) => {
    const known = [
      ...new Set(modes.flatMap((m) => (wanted.includes(m) ? TIMETABLE_MODES[m] : []))),
    ];
    if (!name?.trim() || known.length === 0) return [];
    if (TECHNICAL.test(name) && known.some((mode) => RAILWAYS.includes(mode))) return [];
    return [
      {
        ref: `transitous:${stopId}`,
        name: name.trim(),
        ...(called && { altNames: [called] }),
        lng: lon,
        lat,
        modes: known,
        isScheduled: true,
        importance,
      },
    ];
  });
}

const loadStops = ({ playArea, signal }: FetchContext, buses: boolean) =>
  stopsFromTimetables(areaBox(playArea), buses, {
    signal,
    timeoutMs: isWide(playArea) ? WIDE_TIMEOUT_MS : TIMEOUT_MS,
  });

/** Transitous, which joins the timetables that transport companies publish. */
export const timetables = {
  name: "Timetables",
  load: async (ctx) => ({ stops: await loadStops(ctx, false) }),
  buses: {
    // They know how important each stop is.
    priority: 1,
    load: (ctx) => loadStops(ctx, true),
  },
} satisfies StationSource;
