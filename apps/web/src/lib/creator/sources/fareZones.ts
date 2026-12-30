import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { coreName, coreNamesOf } from "@/lib/creator/names";
import { areaBox } from "@/lib/creator/sources/areaShape";
import {
  type FareNetwork,
  type FareStop,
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

/** Finds the zones a station is in: those of the nearest stop called like it, or right there. */
async function zoneFinder(
  { id, modes }: FareNetwork,
  { playArea, signal }: Pick<FetchContext, "playArea" | "signal">,
): Promise<(station: Station) => readonly FareZone[]> {
  const box = boxOf(playArea);
  const stops = (await loadFareStops(id, signal)).filter((stop) => isInBox(stop, box));
  const nearby = new Grid<{ stop: FareStop; core: string }>(SAME_NAME_METERS);
  await mapInSlices(stops, signal, (stop) => nearby.add(stop, { stop, core: coreName(stop.name) }));
  return (station) => {
    if (modes && !station.modes?.some((mode) => modes.includes(mode))) return [];
    const names = coreNamesOf(station);
    let namesake: FareStop | undefined;
    let nearest: FareStop | undefined;
    let toNamesake = SAME_NAME_METERS;
    let toNearest = OTHER_NAME_METERS;
    for (const { stop, core } of nearby.near(station)) {
      const meters = metersBetween(station, stop);
      if (meters <= toNamesake && names.has(core)) {
        namesake = stop;
        toNamesake = meters;
      }
      if (meters <= toNearest) {
        nearest = stop;
        toNearest = meters;
      }
    }
    return (namesake ?? nearest)?.zones ?? [];
  };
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
): (loading: Promise<Station[]>) => Promise<ZonedStations> {
  const { playArea, signal } = ctx;
  const lookingUp = fareNetworksIn(playArea, signal)
    .then((networks) => Promise.all(networks.map((network) => zoneFinder(network, ctx))))
    .catch(() => null);
  return async (loading) => {
    const stations = await loading;
    const finders = await Promise.race([lookingUp, sleep(GRACE_MS, signal).then(() => null)]);
    signal.throwIfAborted();
    if (!finders) return { stations };
    if (finders.length === 0) return { stations, fareZones: [] };
    const found = new Map<string, FareZone>();
    const zoned = await mapInSlices(stations, signal, (station): Station => {
      const zones = finders.flatMap((zonesOf) => zonesOf(station));
      for (const zone of zones) found.set(zone.id, zone);
      return { ...station, fareZones: zones.map((zone) => zone.id) };
    });
    return { stations: zoned, fareZones: [...found.values()] };
  };
}

/** Every stop in the zones with these ids, wherever the play area ends. */
export async function stopsInZones(
  ids: readonly string[],
  signal: AbortSignal,
): Promise<FareStop[]> {
  const networks = new Set(ids.map((id) => id.split(":")[0]));
  const stops = await Promise.all([...networks].map((id) => loadFareStops(id, signal)));
  return stops.flat().filter((stop) => stop.zones.some((zone) => ids.includes(zone.id)));
}
