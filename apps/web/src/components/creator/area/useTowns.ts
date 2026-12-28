import { useStore } from "@nanostores/react";
import { useEffect, useRef, useState } from "react";

import { $editing, $level, $towns, type Level } from "@/components/creator/area/areaState";
import { type Area, areaKm2, playAreaFrom } from "@/lib/creator/areaOps";
import { loadTowns, type Town } from "@/lib/creator/build/build";

/** Asks again for towns further out once the area has grown this much. */
const GROWTH = 1.5;

/** Loads what a click picks, for the area and what is around it. Returns whether that failed. */
export function useTowns(): boolean {
  const level = useStore($level);
  const { area } = useStore($editing);
  const [hasFailed, setFailed] = useState(false);
  const known = useRef(new Map<Level, { area: Area; towns: Town[] }>()).current;

  useEffect(() => {
    setFailed(false);
    if (!area) return $towns.set([]);
    const before = known.get(level);
    $towns.set(before?.towns ?? null);
    const isEnough =
      before && (area === before.area || areaKm2(area) < areaKm2(before.area) * GROWTH);
    if (isEnough) return;
    const request = new AbortController();
    loadTowns(playAreaFrom(area, ""), level, request.signal).then(
      (towns) => {
        known.set(level, { area, towns });
        $towns.set(towns);
      },
      () => {
        if (request.signal.aborted) return;
        setFailed(true);
        $towns.set(before?.towns ?? []);
      },
    );
    return () => request.abort();
  }, [level, area, known]);
  return hasFailed;
}
