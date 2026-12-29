import { useStore } from "@nanostores/react";
import { useEffect, useRef, useState } from "react";

import { $editing, $level, $towns, loadedTowns } from "@/components/creator/area/areaState";
import { type Area, areaKm2, playAreaFrom } from "@/lib/creator/areaOps";
import { loadTowns } from "@/lib/creator/build/build";
import { playAreaBounds } from "@/lib/creator/playArea";

/** Asks again for towns further out once the area has grown this much. */
const GROWTH = 1.5;

/** Whether the towns loaded for one area are also those around another. */
function isStillAround(area: Area, loadedFor: Area): boolean {
  const [west, south, east, north] = playAreaBounds(playAreaFrom(area, ""));
  const box = playAreaBounds(playAreaFrom(loadedFor, ""));
  const [lng, lat] = [(west + east) / 2, (south + north) / 2];
  const isInside = lng > box[0] && lng < box[2] && lat > box[1] && lat < box[3];
  return isInside && areaKm2(area) < areaKm2(loadedFor) * GROWTH;
}

/** Loads what a click picks, for the area and what is around it. Returns whether that failed. */
export function useTowns(): boolean {
  const level = useStore($level);
  const { area } = useStore($editing);
  const [hasFailed, setFailed] = useState(false);
  // With the last town taken out, there are still those to pick another one from.
  const last = useRef<Area>(null);

  useEffect(() => {
    setFailed(false);
    last.current = area ?? last.current;
    const around = last.current;
    if (!around) return $towns.set([]);
    const loaded = loadedTowns.get(level);
    $towns.set(loaded?.towns ?? null);
    if (loaded && isStillAround(around, loaded.area)) return;
    const request = new AbortController();
    loadTowns(playAreaFrom(around, ""), level, request.signal).then(
      (towns) => {
        loadedTowns.set(level, { area: around, towns });
        $towns.set(towns);
      },
      () => {
        if (request.signal.aborted) return;
        setFailed(true);
        $towns.set(loaded?.towns ?? []);
      },
    );
    return () => request.abort();
  }, [level, area]);
  return hasFailed;
}
