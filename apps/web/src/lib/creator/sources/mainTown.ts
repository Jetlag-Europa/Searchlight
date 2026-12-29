import type { Bounds, PlayAreaFeatureCollection } from "@searchlight/shared";

import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import { playAreaBounds } from "@/lib/creator/playArea";
import { askPhoton } from "@/lib/creator/sources/geocoders";
import { metersBetween } from "@/lib/creator/sources/grid";

interface PhotonTown {
  name?: string;
  osm_value: string;
  /** West, north, east, south. */
  extent?: Bounds;
}

/** The greater ones first. */
const KINDS = ["city", "town", "village"];
/** A small area may have its town's center outside. */
const LEAST_KM = 5;
const MOST_KM = 200;
const TIMEOUT_MS = 2500;

const sizeOf = ([west, north, east, south]: Bounds) => (east - west) * (north - south);

/** The biggest town in an area, else the one next to its middle. Null when that can't be told. */
export async function mainTownIn(area: PlayAreaFeatureCollection): Promise<string | null> {
  const [west, south, east, north] = playAreaBounds(area);
  const middle = { lng: (west + east) / 2, lat: (south + north) / 2 };
  const reach = metersBetween(middle, { lng: east, lat: north }) / 1000;
  // Of a whole country only the towns around the middle would be found.
  if (reach > MOST_KM) return null;
  const query = new URLSearchParams({
    lon: middle.lng.toFixed(4),
    lat: middle.lat.toFixed(4),
    radius: Math.max(LEAST_KM, reach).toFixed(0),
    limit: "50",
  });
  for (const kind of KINDS) query.append("osm_tag", `place:${kind}`);
  // Nearest first.
  const towns = await askPhoton<PhotonTown>(
    "reverse",
    query,
    AbortSignal.timeout(TIMEOUT_MS),
  ).catch(() => []);
  const inside = towns
    .filter(({ geometry: { coordinates } }) => {
      const [lng, lat] = coordinates;
      return pointInPlayAreaMask(lng, lat, area);
    })
    .sort(
      ({ properties: a }, { properties: b }) =>
        KINDS.indexOf(a.osm_value) - KINDS.indexOf(b.osm_value) ||
        (b.extent ? sizeOf(b.extent) : 0) - (a.extent ? sizeOf(a.extent) : 0),
    );
  return (inside[0] ?? towns[0])?.properties.name ?? null;
}
