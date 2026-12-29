import { useStore } from "@nanostores/react";
import { useMemo, useRef } from "react";

import { $drag } from "@/components/creator/map/mapState";
import { type Look, lookOf } from "@/components/creator/map/pinLooks";
import { worldPerMeter, worldX, worldY } from "@/components/creator/map/world";
import type { ZoneCircle } from "@/components/creator/map/zones";
import { radiusOf, type ZoneSizes } from "@/lib/creator/derive";
import { convertDistanceUnit } from "@/lib/creator/presets";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";

export interface StationDot {
  uid: string;
  name: string;
  x: number;
  y: number;
  look: Look;
}

const STILL = { dx: 0, dy: 0 };

/** Trains and metro are named first. */
const RAIL_PRIORITY = 4;
const isRail = (s: Station) => (s.modePriority ?? RAIL_PRIORITY) >= RAIL_PRIORITY;

type StationsDoc = Pick<CreatorDoc, "stations" | "unit"> & ZoneSizes;

/** A station's zone; `radius` is in world units. */
export interface StationZone extends ZoneCircle {
  uid: string;
}

const sameZones = (a: readonly StationZone[], b: readonly StationZone[]) =>
  a.length === b.length &&
  a.every((zone, i) => {
    const other = b[i];
    return (
      zone.uid === other.uid &&
      zone.x === other.x &&
      zone.y === other.y &&
      zone.radius === other.radius
    );
  });

/** The stations in the game, the most important last, so that they are drawn on top. */
export function useStationDots({ stations, radius, tiers, stationRules, unit }: StationsDoc): {
  dots: readonly StationDot[];
  /** The same array until one moves or changes its size, as drawing them takes the longest. */
  zones: readonly StationZone[];
} {
  const drag = useStore($drag);
  const sorted = useMemo(
    () =>
      stations
        .filter((s) => s.enabled)
        .sort(
          (a, b) =>
            Number(isRail(a)) - Number(isRail(b)) || (a.importance ?? 0) - (b.importance ?? 0),
        ),
    [stations],
  );
  const dots = useMemo(
    () =>
      sorted.map((s): StationDot => {
        const { dx, dy } = drag?.uids.has(s.uid) ? drag : STILL;
        return {
          uid: s.uid,
          name: s.name,
          look: lookOf(s),
          x: worldX(s.lng) + dx,
          y: worldY(s.lat) + dy,
        };
      }),
    [sorted, drag],
  );

  const known = useRef<readonly StationZone[]>([]);
  const zones = useMemo(() => {
    const next = sorted.map((s, i): StationZone => {
      const { uid, x, y } = dots[i];
      const meters = convertDistanceUnit(
        radiusOf({ radius, tiers, stationRules }, s),
        unit,
        "meters",
      );
      return { uid, x, y, radius: meters * worldPerMeter(s.lat) };
    });
    if (!sameZones(known.current, next)) known.current = next;
    return known.current;
  }, [sorted, dots, radius, tiers, stationRules, unit]);
  return { dots, zones };
}
