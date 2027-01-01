import type { PlayAreaFeatureCollection } from "@searchlight/shared";

import { pointInPlayAreaMask } from "@/lib/creator/geometry/mask";
import {
  fareStation,
  type lookUpFareZones,
  type ZonedStations,
} from "@/lib/creator/sources/fareZones";
import { type CreatorAction, serviceOf, type Station } from "@/lib/creator/state/doc";
import { stepsWith } from "@/lib/creator/state/store";

/** Stations by their source id, as the step closest to the current one has them. */
function knownStations(area: PlayAreaFeatureCollection): Map<string, Station> {
  const known = new Map<string, Station>();
  // Most steps share their stations.
  for (const stations of new Set(stepsWith(area).map((step) => step.stations))) {
    for (const s of stations) {
      if (!s.custom && s.osmId && !known.has(s.osmId)) known.set(s.osmId, s);
    }
  }
  return known;
}

interface Fetched extends Omit<ZonedStations, "stations" | "fareZones" | "tickets"> {
  action: Extract<CreatorAction, { type: "stations/fetched" }>;
}

/**
 * Looks up the fare zones and tickets of stations as the map will have them: after a partial
 * download with the transport known from before, and also for stations that didn't come again, as
 * steps can keep those.
 */
export async function fetchedStations(
  area: PlayAreaFeatureCollection,
  loading: Promise<Station[]>,
  lookUp: ReturnType<typeof lookUpFareZones>,
  /** `isPartial` is only known once the stations are there. */
  { withBuses, isPartial }: { withBuses: boolean; isPartial: () => boolean },
): Promise<Fetched> {
  const all = loading.then((stations) => {
    const known = knownStations(area);
    const came = stations.map((s) => {
      if (!s.osmId) return s;
      const old = known.get(s.osmId);
      known.delete(s.osmId);
      return old && isPartial() ? { ...s, ...serviceOf(old) } : s;
    });
    for (const s of known.values()) {
      // Older drafts don't know where it was before it was moved: it keeps its coverage.
      if (s.moved && !s.originalAt) continue;
      const source = fareStation(s);
      // Stops outside of the area aren't looked up.
      if (!pointInPlayAreaMask(source.lng, source.lat, area)) continue;
      came.push({ ...source, fareZones: undefined, tickets: undefined });
    }
    return came;
  });
  const { stations, fareZones, tickets, ...rest } = await lookUp(all, withBuses);
  const count = (await loading).length;
  return {
    ...rest,
    action: {
      type: "stations/fetched",
      stations: stations.slice(0, count),
      others: stations.slice(count),
      ...{ fareZones, tickets, withoutBuses: !withBuses, isPartial: isPartial() },
    },
  };
}
