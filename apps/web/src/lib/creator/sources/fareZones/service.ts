import type { Bounds } from "@searchlight/shared";

import type { StationTypeId } from "@/lib/creator/presets";
import type { LngLat } from "@/lib/creator/sources/grid";
import { ask } from "@/lib/creator/sources/net";

/**
 * Collects the zones of fare networks from wherever they are published, and serves them all in
 * the same way: https://github.com/Jetlag-Europa/fare-zones. New ones are added there.
 */
export const FARE_ZONES_URL = "https://fare-zones.jl-e.org";
const TIMEOUT_MS = 10_000;

/** Who sells tickets by zone, such as ZVV. */
export interface FareNetwork {
  /** What the ids of its zones start with: "zvv". Maps are saved with them. */
  id: string;
  /** The box all its stops are in. */
  bounds: Bounds;
  /** Whether it has stops of only buses, which are in a file of their own. */
  buses?: boolean;
}

/** A zone that tickets are sold for. Has a code, a name or both. */
export interface FareZone {
  /** Its network and its id there, such as "zvv:110": two networks can have a zone 10. */
  id: string;
  /** Who sells the tickets, as people know it: "ZVV". */
  network: string;
  /** What is on the zone map: "110". */
  code?: string;
  /** Where that is: "Zürich". */
  name?: string;
}

/** A stop as a fare network has it. */
export interface FareStop extends LngLat {
  name: string;
  /** Several for a stop on the border of two zones: a ticket for either is valid there. */
  zones: readonly string[];
  /** What stops there. */
  modes: readonly StationTypeId[];
}

/** Bus stops are apart, as there are thousands of them and most maps have none. */
export type FareStopKind = "stations" | "buses";

/** Stops of a network with the zones they are in. */
export interface FareStops {
  /** Kinds of transport that its zones hold for, also those that stops are missing of. */
  modes: readonly StationTypeId[];
  /** In the order people know them. */
  zones: readonly FareZone[];
  stops: readonly FareStop[];
}

interface NetworkFile {
  id: string;
  name: string;
  modes: StationTypeId[];
  zones: { id: string; code?: string; name?: string }[];
  /** Without modes, all those of the file stop there. */
  stops: [
    name: string,
    lng: number,
    lat: number,
    zones: string[],
    modes?: StationTypeId[] | null,
  ][];
}

const load = <T>(path: string, signal: AbortSignal, read: (data: never) => T): Promise<T> =>
  ask(`${FARE_ZONES_URL}/v1/${path}.json`, {
    signal,
    timeoutMs: TIMEOUT_MS,
    read: (text) => read(JSON.parse(text) as never),
  });

/** Every network there is. */
export const loadFareNetworks = (signal: AbortSignal): Promise<FareNetwork[]> =>
  load("networks", signal, (data: { networks: FareNetwork[] }) => data.networks);

export const loadFareStops = (
  network: string,
  kind: FareStopKind,
  signal: AbortSignal,
): Promise<FareStops> =>
  load(`networks/${network}/${kind}`, signal, ({ id, name, modes, zones, stops }: NetworkFile) => {
    if (id !== network) throw new Error(`Fare zones of ${id} instead of ${network}`);
    const idOf = (zone: string) => `${network}:${zone}`;
    return {
      modes,
      zones: zones.map(({ id, code, name: zone }) => ({
        ...{ id: idOf(id), network: name },
        ...(code && { code }),
        ...(zone && { name: zone }),
      })),
      stops: stops.map(([stop, lng, lat, own, kinds]) => ({
        ...{ name: stop, lng, lat, zones: own.map(idOf), modes: kinds ?? modes },
      })),
    };
  });
