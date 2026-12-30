import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { coreName, coreNamesOf } from "@/lib/creator/names";
import type { StationTypeId } from "@/lib/creator/presets";
import { areaBox } from "@/lib/creator/sources/areaShape";
import {
  type FareNetwork,
  type FareStop,
  type FareStopKind,
  type FareStops,
  type FareZone,
  loadFareNetworks,
  loadFareStops,
} from "@/lib/creator/sources/fareZones/service";
import { Grid, type LngLat, metersBetween } from "@/lib/creator/sources/grid";
import { sleep } from "@/lib/creator/sources/net";
import { mapInSlices } from "@/lib/creator/sources/slices";
import type { FetchContext } from "@/lib/creator/sources/types";
import type { Station } from "@/lib/creator/state/doc";

/** From the platforms of a large station to where the network has it. */
const SAME_NAME_METERS = 600;
/** With another name, it has to be right there. */
const OTHER_NAME_METERS = 150;

/** The play area's box with room for stops just behind the border, which can be those of a station inside. */
const boxOf = (area: PlayAreaFeatureCollection) => areaBox(area, SAME_NAME_METERS / 1000);

const isInBox = ({ lng, lat }: LngLat, [west, south, east, north]: Bounds) =>
  lng >= west && lng <= east && lat >= south && lat <= north;

/** The networks that may have stops here. */
export async function fareNetworksIn(
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<FareNetwork[]> {
  const [west, south, east, north] = boxOf(area);
  return (await loadFareNetworks(signal)).filter(
    ({ bounds: [w, s, e, n] }) => w <= east && e >= west && s <= north && n >= south,
  );
}

const loadAll = (
  id: string,
  kinds: readonly FareStopKind[],
  signal: AbortSignal,
): Promise<FareStops[]> => Promise.all(kinds.map((kind) => loadFareStops(id, kind, signal)));

/** Sources don't agree on which trains are those of the city. */
const trains = (mode: StationTypeId): StationTypeId => (mode === "suburban" ? "rail" : mode);

/** What some call trams, others call trains. */
const ON_RAILS: readonly StationTypeId[] = ["rail", "suburban", "metro", "tram", "cable"];

/**
 * How well a stop tells the zones of a station with this kind of transport: 2 when it is the same
 * one, 1 when it goes on rails as well, 0 when it tells nothing: the bus stop in front of a
 * station can be in another zone.
 */
function likenessTo(mode?: StationTypeId): (stop: FareStop) => 0 | 1 | 2 {
  return ({ modes }) => {
    if (!mode || modes.some((other) => trains(other) === trains(mode))) return 2;
    return ON_RAILS.includes(mode) && modes.some((other) => ON_RAILS.includes(other)) ? 1 : 0;
  };
}

interface Finder {
  zones: readonly FareZone[];
  zonesOf: (station: Station) => readonly string[];
}

/** Finds the zones a station is in: those of the nearest stop called like it, or right there. */
async function finderFor(
  { id, buses }: FareNetwork,
  withBuses: boolean,
  { playArea, signal }: Pick<FetchContext, "playArea" | "signal">,
): Promise<Finder> {
  const box = boxOf(playArea);
  const kinds = buses && withBuses ? (["stations", "buses"] as const) : (["stations"] as const);
  const files = await loadAll(id, kinds, signal);
  const stops = files.flatMap((file) => file.stops.filter((stop) => isInBox(stop, box)));
  const nearby = new Grid<{ stop: FareStop; core: string }>(SAME_NAME_METERS);
  await mapInSlices(stops, signal, (stop) => nearby.add(stop, { stop, core: coreName(stop.name) }));
  const modes = new Set(files.flatMap((file) => file.modes.map(trains)));
  const zonesOf = (station: Station) => {
    // The first is what the station is there for.
    const mode = station.modes?.find((mode) => modes.has(trains(mode)));
    if (station.modes && !mode) return [];
    const likeness = likenessTo(mode);
    const names = coreNamesOf(station);
    let best: FareStop | undefined;
    let bestScore = 0;
    for (const { stop, core } of nearby.near(station)) {
      const meters = metersBetween(station, stop);
      const isNamesake = names.has(core) && meters <= SAME_NAME_METERS;
      const like = likeness(stop);
      if (!isNamesake && meters > OTHER_NAME_METERS) continue;
      // The kind of transport counts most, then the name, then how close it is.
      const score = like && like * 4 + (isNamesake ? 2 : 0) + 1 - meters / (SAME_NAME_METERS + 1);
      if (score > bestScore) [best, bestScore] = [stop, score];
    }
    return best?.zones ?? [];
  };
  return { zones: files.flatMap((file) => file.zones), zonesOf };
}

export interface ZonedStations {
  stations: Station[];
  /** Every zone the stations are in. Undefined when that couldn't be found out. */
  fareZones?: FareZone[];
}

/** Stations don't wait longer than this for their fare zones: without them, there is still a map. */
const GRACE_MS = 4000;

/**
 * Starts looking up the fare zones of an area, at the same time as its stations load. Returns
 * what gives stations theirs, once they are there.
 */
export function lookUpFareZones(
  ctx: Pick<FetchContext, "playArea" | "signal">,
  withBuses = false,
): (loading: Promise<Station[]>, withBuses?: boolean) => Promise<ZonedStations> {
  const { playArea, signal } = ctx;
  const lookUp = (buses: boolean) =>
    fareNetworksIn(playArea, signal)
      .then((networks) => Promise.all(networks.map((network) => finderFor(network, buses, ctx))))
      .catch(() => null);
  let lookingUp = lookUp(withBuses);
  return async (loading, buses = withBuses) => {
    if (buses && !withBuses) {
      withBuses = true;
      lookingUp = lookUp(true);
    }
    const stations = await loading;
    const finders = await Promise.race([lookingUp, sleep(GRACE_MS, signal).then(() => null)]);
    signal.throwIfAborted();
    if (!finders) return { stations };
    if (finders.length === 0) return { stations, fareZones: [] };
    const found = new Set<string>();
    const zoned = await mapInSlices(stations, signal, (station): Station => {
      const zones = finders.flatMap(({ zonesOf }) => zonesOf(station));
      for (const zone of zones) found.add(zone);
      return { ...station, fareZones: zones };
    });
    // Both files of a network have most zones.
    const all = new Map(finders.flatMap(({ zones }) => zones.map((zone) => [zone.id, zone])));
    return { stations: zoned, fareZones: [...all.values()].filter((zone) => found.has(zone.id)) };
  };
}

/** Every stop in the zones with these ids, wherever the play area ends. */
export async function stopsInZones(
  ids: readonly string[],
  withBuses: boolean,
  signal: AbortSignal,
): Promise<FareStop[]> {
  const stopsOf = async (kind: FareStopKind, wanted: readonly string[]) => {
    const networks = [...new Set(wanted.map((id) => id.split(":")[0]))];
    const files = await Promise.all(networks.map((id) => loadFareStops(id, kind, signal)));
    return files.flatMap(({ stops }) =>
      stops.filter((stop) => stop.zones.some((zone) => wanted.includes(zone))),
    );
  };
  const stations = await stopsOf("stations", ids);
  // Even with buses off, each bus-only zone needs its own stops to define its extent.
  const covered = new Set(stations.flatMap((stop) => stop.zones));
  const busZones = withBuses ? ids : ids.filter((id) => !covered.has(id));
  if (!busZones.length) return stations;
  const buses = await stopsOf("buses", busZones);
  for (const stop of buses) for (const zone of stop.zones) covered.add(zone);
  if (ids.some((id) => !covered.has(id))) throw new Error("Missing stops for a selected fare zone");
  return [...stations, ...buses];
}
