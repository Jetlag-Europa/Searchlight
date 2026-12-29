import { useStore } from "@nanostores/react";
import { useEffect, useRef, useState } from "react";

import { $editing, $level, $towns, loadedTowns } from "@/components/creator/area/areaState";
import { type Area, playAreaFrom, reachesBeyond } from "@/lib/creator/areaOps";
import { loadTowns } from "@/lib/creator/build/build";

/** Several towns clicked one after the other are one change. */
const CLICKS_MS = 400;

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
    // The towns around an added town are neighbours now, too.
    if (loaded && !reachesBeyond(around, loaded.area)) return;
    const request = new AbortController();
    const load = async () => {
      try {
        const towns = await loadTowns(playAreaFrom(around, ""), level, request.signal);
        loadedTowns.set(level, { area: around, towns });
        $towns.set(towns);
      } catch {
        if (request.signal.aborted) return;
        setFailed(true);
        $towns.set(loaded?.towns ?? []);
      }
    };
    const timer = setTimeout(() => void load(), loaded ? CLICKS_MS : 0);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [level, area]);
  return hasFailed;
}
