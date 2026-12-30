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
  /** Kinds of transport that are in its zones; all when left out. */
  modes?: readonly StationTypeId[];
}

/** A zone that tickets are sold for. */
export interface FareZone {
  /** Its network and number, such as "zvv:110": two networks can have a zone 10. */
  id: string;
  /** Who sells the tickets, as people know it: "ZVV". */
  network: string;
  /** What is on the zone map: "110". */
  code: string;
  /** Where that is: "Zürich". None where people only know the number. */
  name?: string;
}

/** A stop as a fare network has it. */
export interface FareStop extends LngLat {
  name: string;
  /** Several for a stop on the border of two zones: a ticket for either is valid there. */
  zones: readonly FareZone[];
}

interface NetworkFile {
  id: string;
  name: string;
  zones: { code: string; name?: string }[];
  stops: [name: string, lng: number, lat: number, zones: string][];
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

export const loadFareStops = (network: string, signal: AbortSignal): Promise<FareStop[]> =>
  load(`networks/${network}`, signal, ({ id, name: network, zones, stops }: NetworkFile) => {
    const byCode = new Map(
      zones.map((zone): [string, FareZone] => [
        zone.code,
        { id: `${id}:${zone.code}`, network, ...zone },
      ]),
    );
    return stops.map(([name, lng, lat, codes]) => ({
      ...{ name, lng, lat },
      zones: codes.split("/").flatMap((code) => byCode.get(code) ?? []),
    }));
  });
