import type { Position } from "@searchlight/shared";
import * as turf from "@turf/turf";

import type { ImportedFolder } from "@/lib/creator/import/parsed";
import { askPhoton } from "@/lib/creator/sources/geocoders";

/** Where a file's pins are; `near` is null when no town is, as with switched coordinates. */
export type Whereabouts = { near: string } | { near: null; switchedNear: string | null };

const NEAR_KM = 100;

export const median = (values: readonly number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/** Where most of them are, whatever a few odd ones say. */
export const middleOf = (points: readonly Position[]): Position => [
  median(points.map(([lng]) => lng)),
  median(points.map(([, lat]) => lat)),
];

/** "Boston, United States" */
async function townNear([lng, lat]: Position, signal: AbortSignal): Promise<string | null> {
  if (Math.abs(lat) > 90) return null;
  const query = new URLSearchParams({
    lon: lng.toFixed(3),
    lat: lat.toFixed(3),
    radius: String(NEAR_KM),
    limit: "1",
    lang: "en",
    layer: "city",
  });
  const [found] = await askPhoton<{ name?: string; country?: string }>("reverse", query, signal);
  if (!found) return null;
  const { name, country } = found.properties;
  return [name, country].filter(Boolean).join(", ");
}

/** Rejects when it can't be asked. */
export async function findWhereabouts(
  folders: readonly ImportedFolder[],
  signal: AbortSignal,
): Promise<Whereabouts> {
  const coordinates = folders.flatMap((f) =>
    f.features.flatMap(({ geometry }) => turf.coordAll(geometry) as Position[]),
  );
  const [lng, lat] = middleOf(coordinates);
  const near = await townNear([lng, lat], signal);
  return near ? { near } : { near, switchedNear: await townNear([lat, lng], signal) };
}
