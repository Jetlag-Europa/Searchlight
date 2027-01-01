import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { coreName, coreNamesOf } from "@/lib/creator/names";
import type { StationTypeId } from "@/lib/creator/presets";
import { areaBox } from "@/lib/creator/sources/areaShape";
import {
  asFareZone,
  type FareNetwork,
  type FareStop,
  type FareStopKind,
  type FareStops,
  type FareZone,
  isTicketId,
  loadFareNetworks,
  loadFareStops,
  loadTickets,
  type Ticket,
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

/** Those that may have stops here. */
function reachingInto<T extends { bounds: Bounds }>(
  area: PlayAreaFeatureCollection,
  all: readonly T[],
): T[] {
  const [west, south, east, north] = boxOf(area);
  return all.filter(
    ({ bounds: [w, s, e, n] }) => w <= east && e >= west && s <= north && n >= south,
  );
}

/** The networks that may have stops here. */
export const fareNetworksIn = async (area: PlayAreaFeatureCollection, signal: AbortSignal) =>
  reachingInto(area, await loadFareNetworks(signal));

/** The tickets that may be valid here. */
export const ticketsIn = async (area: PlayAreaFeatureCollection, signal: AbortSignal) =>
  reachingInto(area, await loadTickets(signal));

/** Those of the tickets that are among these fare zones. */
const ticketsOf = (ids: readonly string[], tickets: readonly Ticket[]) =>
  tickets.filter((ticket) => ids.includes(asFareZone(ticket).id));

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
  /**
   * `isExact`: a stop with another name only counts for the same kind of transport, and that of a
   * cable car only for cable cars.
   */
  zonesOf: (station: Station, isExact?: boolean) => readonly string[];
}

/** A hand-edited pin still represents the original stop in the fare data. */
export function fareStation(s: Station): Station {
  if (!s.originalAt && !s.originalName) return s;
  const [lng, lat] = s.originalAt ?? [s.lng, s.lat];
  return { ...s, lng, lat, name: s.originalName ?? s.name, originalName: undefined };
}

/** Finds the zones a station is in: those of the nearest stop called like it, or right there. */
async function finderFor(
  { id, buses }: Pick<FareNetwork, "id" | "buses">,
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
  const zonesOf = (station: Station, isExact = false) => {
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
      const isCable = mode === "cable" || stop.modes.every((other) => other === "cable");
      if (isExact && like < 2 && (!isNamesake || isCable)) continue;
      // The kind of transport counts most, then the name, then how close it is.
      const score = like && like * 4 + (isNamesake ? 2 : 0) + 1 - meters / (SAME_NAME_METERS + 1);
      if (score > bestScore) [best, bestScore] = [stop, score];
    }
    return best?.zones ?? [];
  };
  return { zones: files.flatMap((file) => file.zones), zonesOf };
}

/** Finds networks' zones, each network once: several tickets can be valid in one. */
function finders(withBuses: boolean, ctx: Pick<FetchContext, "playArea" | "signal">) {
  const known = new Map<string, Promise<Finder>>();
  const finderOf = (network: Pick<FareNetwork, "id" | "buses">): Promise<Finder> => {
    const finder = known.get(network.id) ?? finderFor(network, withBuses, ctx);
    known.set(network.id, finder);
    return finder;
  };
  return {
    finderOf,
    /** Finds whether a ticket is valid at a station, as if it were a zone. */
    async finderOfTicket(ticket: Ticket): Promise<Finder> {
      const { in: networks, buses } = ticket;
      const all = await Promise.all(networks.map((id) => finderOf({ id, buses })));
      const zone = asFareZone(ticket);
      // In the zone of the train station, a funicular beside it can still need another ticket.
      const isIn = (s: Station) => all.some(({ zonesOf }) => zonesOf(s, true).length > 0);
      return { zones: [zone], zonesOf: (s) => (isIn(s) ? [zone.id] : []) };
    },
  };
}

/** A ticket, with the stations of the map it is valid at; null when that couldn't be found out. */
export interface TicketHere {
  ticket: Ticket;
  uids: readonly string[] | null;
}

/** The tickets that are valid at any of these stations, those that may be, and the `chosen` ones. */
export async function ticketsAt(
  stations: readonly Station[],
  ctx: Pick<FetchContext, "playArea" | "signal">,
  chosen: readonly string[] = [],
): Promise<TicketHere[]> {
  const withBuses = stations.some((s) => s.modes?.includes("bus"));
  const { finderOfTicket } = finders(withBuses, ctx);
  const listed = await loadTickets(ctx.signal);
  const isChosen = (ticket: Ticket) => chosen.includes(asFareZone(ticket).id);
  const near = new Set([...reachingInto(ctx.playArea, listed), ...listed.filter(isChosen)]);
  const all = [...near].map(async (ticket) => {
    const finder = await finderOfTicket(ticket).catch(() => null);
    ctx.signal.throwIfAborted();
    if (!finder) return { ticket, uids: null };
    // Legacy pins may only have a saved match or their current position to go by.
    const id = asFareZone(ticket).id;
    const isIn = (s: Station) =>
      (s.moved && !s.originalAt && s.tickets?.includes(id)) ||
      finder.zonesOf(fareStation(s)).length > 0;
    const uids = await mapInSlices(stations, ctx.signal, (s) => (isIn(s) ? s.uid : []));
    return { ticket, uids: uids.flat() };
  });
  return (await Promise.all(all)).filter((t) => t.uids?.length !== 0 || isChosen(t.ticket));
}

export interface ZonedStations {
  stations: Station[];
  /** Every zone the stations are in. Undefined when that couldn't be found out. */
  fareZones?: FareZone[];
  /** The chosen tickets that were looked up. */
  tickets: FareZone[];
  /** Ids of those that didn't load. */
  failedTickets: string[];
  /** Ids of those that no bus stop is known for. */
  ticketsWithoutBuses: string[];
}

/** Stations don't wait longer than this for their fare zones: without them, there is still a map. */
const GRACE_MS = 4000;

/**
 * Starts looking up the fare zones of an area, at the same time as its stations load. Returns
 * what gives stations theirs, once they are there. Of tickets, only those among the `chosen` zones
 * are looked up, as there can be many; each on its own, so that none depends on another service.
 */
export function lookUpFareZones(
  ctx: Pick<FetchContext, "playArea" | "signal">,
  withBuses = false,
  chosen: () => readonly string[] = () => [],
): (loading: Promise<Station[]>, withBuses?: boolean) => Promise<ZonedStations> {
  const { playArea, signal } = ctx;
  const chosenTickets = () => [...new Set(chosen().filter(isTicketId))];
  const lookUp = (buses: boolean) => {
    const { finderOf, finderOfTicket } = finders(buses, ctx);
    const networks = fareNetworksIn(playArea, signal)
      .then((all) => Promise.all(all.map(finderOf)))
      .catch(() => null);
    let listed: Promise<Ticket[]> | undefined;
    const known = new Map<string, Promise<Finder | "none" | "failed">>();
    const withoutBuses = new Set<string>();
    const find = async (id: string) => {
      const [ticket] = ticketsOf([id], await (listed ??= loadTickets(signal)));
      // What is known from before stays for one that isn't listed any more.
      if (!ticket) return "none";
      if (!ticket.buses) withoutBuses.add(id);
      const isNear = reachingInto(playArea, [ticket]).length > 0;
      return isNear ? finderOfTicket(ticket) : { zones: [asFareZone(ticket)], zonesOf: () => [] };
    };
    const ticketBy = (id: string) => {
      const finder = known.get(id) ?? find(id).catch(() => "failed" as const);
      known.set(id, finder);
      return finder;
    };
    chosenTickets().forEach(ticketBy);
    return { networks, ticketBy, withoutBuses };
  };
  let lookingUp = lookUp(withBuses);
  return async (loading, buses = withBuses) => {
    if (buses && !withBuses) {
      withBuses = true;
      lookingUp = lookUp(true);
    }
    const stations = await loading;
    const { networks, ticketBy, withoutBuses } = lookingUp;
    const own = await Promise.race([networks, sleep(GRACE_MS, signal).then(() => null)]);
    const found = new Set<string>();
    const zoned = await mapInSlices(stations, signal, (station): Station => {
      if (!own) return station;
      const zones = own.flatMap(({ zonesOf }) => zonesOf(station));
      for (const zone of zones) found.add(zone);
      return { ...station, fareZones: zones };
    });
    // Both files of a network have most zones.
    const all = new Map(own?.flatMap(({ zones }) => zones.map((zone) => [zone.id, zone])));
    const fareZones = own && [...all.values()].filter((zone) => found.has(zone.id));
    // Again when another ticket is chosen while this goes on.
    for (;;) {
      const ids = chosenTickets();
      const asked = await Promise.all(ids.map(async (id) => ({ id, finder: await ticketBy(id) })));
      signal.throwIfAborted();
      const tickets = asked.flatMap(({ finder }) => (typeof finder === "string" ? [] : finder));
      const covered = await mapInSlices(zoned, signal, (station): Station => {
        const own = tickets.flatMap(({ zonesOf }) => zonesOf(station));
        return own.length > 0 ? { ...station, tickets: own } : station;
      });
      if (chosenTickets().some((id) => !ids.includes(id))) continue;
      return {
        stations: covered,
        ...(fareZones && { fareZones }),
        tickets: tickets.flatMap(({ zones }) => zones),
        failedTickets: asked.flatMap(({ id, finder }) => (finder === "failed" ? id : [])),
        ticketsWithoutBuses: [...withoutBuses],
      };
    }
  };
}

/** Whether a ticket is valid at any stop in an area. */
export async function isValidIn(
  ticket: Ticket,
  area: PlayAreaFeatureCollection,
  signal: AbortSignal,
): Promise<boolean> {
  // Those of buses are only needed where there are no others, and a large file.
  for (const kind of ticket.buses ? (["stations", "buses"] as const) : (["stations"] as const)) {
    const files = await Promise.all(ticket.in.map((id) => loadFareStops(id, kind, signal)));
    const isInArea = ({ lng, lat }: LngLat) => pointInPlayAreaMask(lng, lat, area);
    if (files.some(({ stops }) => stops.some(isInArea))) return true;
  }
  return false;
}

/** Every stop in the zones and tickets with these ids, wherever the play area ends. */
export async function stopsInZones(
  ids: readonly string[],
  withBuses: boolean,
  signal: AbortSignal,
): Promise<FareStop[]> {
  const tickets = ids.some(isTicketId) ? ticketsOf(ids, await loadTickets(signal)) : [];
  if (tickets.length < ids.filter(isTicketId).length) throw new Error("A chosen ticket is gone");
  // Zones by their ids, and whole networks, as tickets have them, by theirs.
  const all = [...ids.filter((id) => !isTicketId(id)), ...tickets.flatMap((ticket) => ticket.in)];
  const networkOf = (id: string) => id.split(":")[0];
  const placesOf = (stop: FareStop) => stop.zones.flatMap((zone) => [zone, networkOf(zone)]);
  const stopsOf = async (kind: FareStopKind, wanted: readonly string[]) => {
    const networks = [...new Set(wanted.map(networkOf))];
    const files = await Promise.all(networks.map((id) => loadFareStops(id, kind, signal)));
    return files.flatMap(({ stops }) =>
      stops.filter((stop) => placesOf(stop).some((id) => wanted.includes(id))),
    );
  };
  const stations = await stopsOf("stations", all);
  // Even with buses off, each bus-only zone needs its own stops to define its extent. So does a
  // ticket, which is for all of them.
  const covered = new Set(stations.flatMap(placesOf));
  const onBuses = new Set(tickets.flatMap((ticket) => (ticket.buses ? ticket.in : [])));
  const busZones = withBuses ? all : all.filter((id) => !covered.has(id) || onBuses.has(id));
  if (!busZones.length) return stations;
  const buses = await stopsOf("buses", busZones);
  for (const id of buses.flatMap(placesOf)) covered.add(id);
  if (all.some((id) => !covered.has(id))) throw new Error("Missing stops for a selected fare zone");
  return [...stations, ...buses];
}
