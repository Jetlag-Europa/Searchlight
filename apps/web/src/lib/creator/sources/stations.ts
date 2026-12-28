import type { Bounds } from "@searchlight/shared";

import { pointInPlayAreaMask } from "@/lib/creator/osmGeometry";
import { askOverpass, overpassBox, type OverpassElement } from "@/lib/creator/overpass";
import type { StationTypeId } from "@/lib/creator/presets";
import { askQlever, osmRef, parseWktPoint, touching } from "@/lib/creator/qlever";
import { areaBox, areaWkt, FOR_PLACES } from "@/lib/creator/sources/areaShape";
import { Grid, type LngLat, metersBetween } from "@/lib/creator/sources/grid";
import { ask, firstAnswer, SourceError } from "@/lib/creator/sources/net";
import {
  coreName,
  withoutDecoration,
  withoutLineType,
  withoutTown,
} from "@/lib/creator/sources/stationNames";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Station } from "@/lib/creator/state/doc";

/** The most important first: a train station with a tram stop is a train station. */
const MODE_PRIORITY: Record<StationTypeId, number> = {
  rail: 6,
  suburban: 5,
  metro: 4,
  tram: 3,
  ferry: 2,
  cable: 2,
  bus: 1,
};

const isHeavy = (mode: StationTypeId) => MODE_PRIORITY[mode] >= 4;

/** A stop as one source has it. */
export interface Stop extends LngLat {
  ref: string;
  name: string;
  nameEn?: string;
  modes: StationTypeId[];
  /** How important the timetable finds it; 0 when it isn't in there. */
  importance: number;
  /** Mapped as a station without saying of what. */
  isVague?: boolean;
}

/** A line with the places it stops at. */
export interface Line {
  names: string[];
  mode: StationTypeId;
  stops: LngLat[];
}

const inTimetable = (stop: Stop) => stop.ref.startsWith("transitous:");

// ── OpenStreetMap ──────────────────────────────────────────────────────────

const ROUTE_MODES: Record<string, StationTypeId> = {
  train: "rail",
  subway: "metro",
  light_rail: "suburban",
  monorail: "metro",
  tram: "tram",
  funicular: "cable",
  ferry: "ferry",
};

function modeOf(tags: Record<string, string>): StationTypeId {
  if (tags.station === "subway" || tags.subway === "yes") return "metro";
  if (tags.railway === "tram_stop" || tags.station === "tram") return "tram";
  if (tags.station === "light_rail") return "suburban";
  if (tags.station === "monorail") return "metro";
  if (tags.station === "funicular" || tags.aerialway) return "cable";
  if (tags.amenity === "ferry_terminal") return "ferry";
  if (tags.highway === "bus_stop" || tags.amenity === "bus_station") return "bus";
  return "rail";
}

/** Names of the lines of a route: "DT;Z" is two; a train number stands for its kind of train. */
export function lineNames({ ref, name, from, to }: Record<string, string>): string[] {
  const refs = (ref ?? "")
    .split(";")
    .map((r) => r.replace(/\s+/g, ""))
    .filter((r) => r && r.length <= 6 && !/\d{3,}$/.test(r));
  if (refs.length > 0) return refs;
  if (ref) return [ref.replace(/[\s\d]+$/, "") || ref];
  if (from && to) return [[from, to].sort().join(" – ")];
  return name ? [name.replace(/\s*(=>|→|->).*$/, "")] : [];
}

/** All stations, then every route followed by its stops. */
function stationsQuery(box: Bounds): string {
  const within = `(${overpassBox(box)})`;
  const routes = Object.keys(ROUTE_MODES).join("|");
  return `(nwr[railway~"^(station|halt|tram_stop)$"][name]${within};nwr[amenity=ferry_terminal][name]${within};nwr[aerialway=station][name]${within};);out center tags;rel[type=route][route~"^(${routes})$"]${within}->.r;foreach.r->.x(.x out tags;node(r.x)${within};out skel qt;);`;
}

const isInUse = (tags: Record<string, string>) =>
  tags.disused !== "yes" &&
  tags.abandoned !== "yes" &&
  !/miniature/.test(tags.usage ?? tags.station ?? "");

function toStop({ type, id, tags, lat, lon, center }: OverpassElement): Stop[] {
  const at = center ?? { lat, lon };
  if (!tags?.name || at.lat === undefined || at.lon === undefined || !isInUse(tags)) return [];
  return [
    {
      ref: `${type}/${id}`,
      name: tags.name,
      nameEn: tags["name:en"],
      lng: at.lon,
      lat: at.lat,
      modes: [modeOf(tags)],
      importance: 0,
      isVague: Boolean(tags.railway) && !tags.station && !tags.train,
    },
  ];
}

function readOverpass(elements: OverpassElement[]): { stops: Stop[]; lines: Line[] } {
  const stops: Stop[] = [];
  const lines: Line[] = [];
  for (const el of elements) {
    if (el.type === "relation" && el.tags?.type === "route") {
      lines.push({ names: lineNames(el.tags), mode: ROUTE_MODES[el.tags.route], stops: [] });
    } else if (lines.length === 0) {
      stops.push(...toStop(el));
    } else if (el.lat !== undefined && el.lon !== undefined) {
      lines[lines.length - 1].stops.push({ lng: el.lon, lat: el.lat });
    }
  }
  return { stops, lines };
}

/** The second choice: it can't tell which lines stop where. */
async function stopsFromQlever(ctx: FetchContext, signal: AbortSignal): Promise<Stop[]> {
  const rows = await askQlever(
    `SELECT DISTINCT ?s ?railway ?station ?amenity ?aerialway ?name ?name_en ?disused (geof:centroid(?wkt) AS ?at) WHERE {
{ VALUES ?railway { "station" "halt" "tram_stop" } ?s osmkey:railway ?railway }
UNION { ?s osmkey:amenity "ferry_terminal" . BIND("ferry_terminal" AS ?amenity) }
UNION { ?s osmkey:aerialway "station" . BIND("station" AS ?aerialway) }
?s osmkey:name ?name . ${touching(areaWkt(ctx.playArea, FOR_PLACES))}
OPTIONAL { ?s <https://www.openstreetmap.org/wiki/Key:name:en> ?name_en }
OPTIONAL { ?s osmkey:station ?station } OPTIONAL { ?s osmkey:disused ?disused } }`,
    signal,
  );
  return rows.flatMap(({ s, at, name, name_en: nameEn, ...rest }) => {
    const lngLat = parseWktPoint(at ?? "");
    const tags = Object.fromEntries(
      Object.entries(rest).filter((entry): entry is [string, string] => Boolean(entry[1])),
    );
    if (!lngLat || !name || !isInUse(tags)) return [];
    const [lng, lat] = lngLat;
    return [{ ref: osmRef(s), name, nameEn, lng, lat, modes: [modeOf(tags)], importance: 0 }];
  });
}

// ── Timetables ─────────────────────────────────────────────────────────────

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
    return [
      { ref: `transitous:${stopId}`, name: name.trim(), lng: lon, lat, modes: known, importance },
    ];
  });
}

async function busStopsFromOsm(ctx: FetchContext): Promise<Stop[]> {
  const within = `(${overpassBox(areaBox(ctx.playArea))})`;
  const elements = await askOverpass(
    `(node[highway=bus_stop][name]${within};nwr[amenity=bus_station][name]${within};);out center tags;`,
    ctx.signal,
    ctx.customEndpoint,
  );
  return elements.flatMap(toStop);
}

// ── One list from both ─────────────────────────────────────────────────────

interface Member extends Stop {
  core: string;
  words: string[];
  heavy: boolean;
}

interface MergedStation {
  /** The best one first: its name and place are used. */
  members: Member[];
  lines: Set<string>;
  /** Kinds of lines that stop there. */
  lineModes: Set<StationTypeId>;
}

const SAME_NAME_METERS = 300;
const SAME_BIG_STATION_METERS = 600;
const ALIKE_METERS = 300;
const SAME_SPOT_METERS = 100;

/** Whether two stops are one station: the same name nearby, or big stations with one name inside the other. */
function isSame(a: Member, b: Member): boolean {
  const meters = metersBetween(a, b);
  if (a.core === b.core) {
    return meters <= (a.heavy || b.heavy ? SAME_BIG_STATION_METERS : SAME_NAME_METERS);
  }
  if (!a.heavy || !b.heavy || meters > ALIKE_METERS) return false;
  const [short, long] = a.words.length <= b.words.length ? [a, b] : [b, a];
  const shared = short.words.filter((w) =>
    long.words.some(
      (x) => x === w || (w.length > 3 && x.startsWith(w)) || (x.length > 3 && w.startsWith(x)),
    ),
  );
  if (short.core.length > 2 && shared.length === short.words.length) return true;
  if (meters < ALIKE_METERS / 2 && shared.length >= 2 && shared.length * 2 >= long.words.length) {
    return true;
  }
  // "Langnau i.E." is "Langnau im Emmental".
  return meters < SAME_SPOT_METERS && shared.some((w) => w.length > 4);
}

function mergeStops(stops: readonly Stop[]): MergedStation[] {
  const members = stops
    .map((stop): Member => {
      const core = coreName(stop.name);
      return { ...stop, core, words: core.split(" "), heavy: stop.modes.some(isHeavy) };
    })
    .sort(
      (a, b) =>
        Number(b.heavy) - Number(a.heavy) ||
        Number(inTimetable(a)) - Number(inTimetable(b)) ||
        b.importance - a.importance ||
        a.name.length - b.name.length,
    );
  const merged: MergedStation[] = [];
  const nearby = new Grid<MergedStation>(SAME_BIG_STATION_METERS);
  for (const stop of members) {
    let twin: MergedStation | undefined;
    let nearest = Infinity;
    for (const station of nearby.near(stop)) {
      const meters = metersBetween(stop, station.members[0]);
      if (meters < nearest && station.members.some((m) => isSame(stop, m))) {
        twin = station;
        nearest = meters;
      }
    }
    if (twin) {
      twin.members.push(stop);
    } else {
      const station: MergedStation = { members: [stop], lines: new Set(), lineModes: new Set() };
      merged.push(station);
      nearby.add(stop, station);
    }
  }
  return merged;
}

const LINE_REACH_METERS = 250;
/** A tram's stop is rather the tram stop than the metro station a little closer. */
const OTHER_MODE_METERS = 100;

/** Notes on each station which lines stop there: each stop counts for the nearest station. */
function addLines(stations: readonly MergedStation[], lines: readonly Line[]): void {
  const nearby = new Grid<{ stop: Member; station: MergedStation }>(LINE_REACH_METERS);
  for (const station of stations) {
    for (const stop of station.members) nearby.add(stop, { stop, station });
  }
  for (const { names, mode, stops } of lines) {
    for (const at of stops) {
      let nearest = LINE_REACH_METERS;
      let served: MergedStation | undefined;
      for (const { stop, station } of nearby.near(at)) {
        const meters =
          metersBetween(stop, at) + (stop.modes.includes(mode) ? 0 : OTHER_MODE_METERS);
        if (meters < nearest) {
          nearest = meters;
          served = station;
        }
      }
      for (const name of names) served?.lines.add(name);
      served?.lineModes.add(mode);
    }
  }
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const byNumber = new Intl.Collator("en", { numeric: true });

/** Tells apart what OpenStreetMap tags alike: a funicular's station, or light rail that is a tram. */
function modesOf({ members, lineModes }: MergedStation): StationTypeId[] {
  const scheduled = new Set(members.filter(inTimetable).flatMap((m) => m.modes));
  const isTram = !scheduled.has("suburban") && (scheduled.has("tram") || scheduled.has("metro"));
  const modes = members.flatMap((m) =>
    m.modes.filter((mode) => {
      if (inTimetable(m)) return true;
      if (mode === "suburban") return !isTram;
      return !m.isVague || mode !== "rail" || lineModes.size === 0 || lineModes.has("rail");
    }),
  );
  const known = new Set(modes.length > 0 ? modes : lineModes);
  return [...known].sort((a, b) => MODE_PRIORITY[b] - MODE_PRIORITY[a]);
}

function toStation(station: MergedStation, englishNames: boolean, allKnown: boolean): Station {
  const { members, lines } = station;
  const [best] = members;
  // "Berlin Hauptbahnhof (tief)" is mapped next to "Berlin Hauptbahnhof": the plain name wins.
  const plain = members
    .filter((m) => !inTimetable(m) && m.core === best.core)
    .reduce((a, b) => (b.name.length < a.name.length ? b : a), best);
  const english = englishNames && members.find((m) => m.nameEn)?.nameEn;
  const modes = modesOf(station);
  return {
    uid: `st-${best.ref}`,
    osmId: best.ref,
    name:
      english || (inTimetable(plain) ? withoutDecoration(plain.name) : withoutLineType(plain.name)),
    lng: round6(best.lng),
    lat: round6(best.lat),
    enabled: true,
    modes,
    modePriority: MODE_PRIORITY[modes[0]],
    importance: Math.max(...members.map((m) => m.importance)),
    ...(lines.size > 0 && { lines: [...lines].sort(byNumber.compare) }),
    ...(allKnown && lines.size === 0 && !members.some(inTimetable) && { unserved: true }),
  };
}

const townsOf = ({ playArea }: FetchContext): string[] =>
  playArea.features.flatMap(({ properties }) => {
    const name: unknown = properties?.name;
    return typeof name === "string" ? [name.replace(/ and around$/, "")] : [];
  });

/** All stations in the play area with their lines, from OpenStreetMap and timetables together. */
export async function loadStations(ctx: FetchContext, withBuses: boolean): Promise<Station[]> {
  const box = areaBox(ctx.playArea);
  const [osm, timetables, buses] = await Promise.allSettled([
    firstAnswer(
      async (signal) =>
        readOverpass(await askOverpass(stationsQuery(box), signal, ctx.customEndpoint)),
      async (signal) => ({ stops: await stopsFromQlever(ctx, signal), lines: [] as Line[] }),
      ctx.signal,
    ),
    stopsFromTimetables(box, false, ctx.signal),
    withBuses
      ? stopsFromTimetables(box, true, ctx.signal).then((stops) =>
          stops.length > 0 ? stops : busStopsFromOsm(ctx),
        )
      : [],
  ]);
  ctx.signal.throwIfAborted();
  // One source is enough for a list, but not when it has nothing to say about this area.
  const { stops, lines } = osm.status === "fulfilled" ? osm.value : { stops: [], lines: [] };
  const known = [...stops, ...(timetables.status === "fulfilled" ? timetables.value : [])];
  if (osm.status === "rejected" && known.length === 0) throw osm.reason;
  if (buses.status === "rejected") throw buses.reason;

  const inside = [...known, ...buses.value].filter((s) =>
    pointInPlayAreaMask(s.lng, s.lat, ctx.playArea),
  );
  const merged = mergeStops(inside);
  addLines(merged, lines);
  // A station that no line or timetable has is a museum railway's or closed, if they have the others.
  const scheduled = merged.filter((m) => m.members.some(inTimetable)).length;
  const allKnown = lines.length > 0 || scheduled > merged.length / 2;
  const stations = merged.map((m) => toStation(m, ctx.englishNames, allKnown));
  const names = withoutTown(
    stations.map((s) => s.name),
    townsOf(ctx),
  );
  return stations
    .map((s, i) => ({ ...s, name: names[i] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
