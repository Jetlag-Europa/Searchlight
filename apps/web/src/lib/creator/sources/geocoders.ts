import type { Position } from "@searchlight/shared";

import { ask } from "@/lib/creator/sources/net";

const TIMEOUT_MS = 5000;

export interface PhotonFeature<Properties> {
  properties: Properties;
  geometry: { coordinates: Position };
}

/** Asks Photon, which is made for asking while typing: by name ("api/") or by place ("reverse"). */
export const askPhoton = <Properties>(
  path: "api/" | "reverse",
  query: URLSearchParams,
  signal: AbortSignal,
): Promise<PhotonFeature<Properties>[]> =>
  ask(`https://photon.komoot.io/${path}?${query}`, {
    signal,
    timeoutMs: TIMEOUT_MS,
    read: (text) => (JSON.parse(text) as { features: PhotonFeature<Properties>[] }).features,
  });

export interface NominatimPlace {
  osm_type: string;
  osm_id: number;
  lat: string;
  lon: string;
  name: string;
  display_name: string;
  addresstype?: string;
  /** South, north, west, east. */
  boundingbox: [string, string, string, string];
  address?: Partial<Record<string, string>>;
}

/**
 * Asks Nominatim, which finds more. Its rules forbid asking while someone types, so only
 * do it when they press Enter or a button.
 */
export const searchNominatim = (
  text: string,
  options: Record<string, string>,
  signal: AbortSignal,
): Promise<NominatimPlace[]> =>
  ask(
    `https://nominatim.openstreetmap.org/search?${new URLSearchParams({
      q: text,
      format: "jsonv2",
      addressdetails: "1",
      ...options,
    })}`,
    { signal, timeoutMs: TIMEOUT_MS, read: (answer) => JSON.parse(answer) as NominatimPlace[] },
  );
