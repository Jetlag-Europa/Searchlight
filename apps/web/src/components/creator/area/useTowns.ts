import { useStore } from "@nanostores/react";
import { useEffect, useRef, useState } from "react";

import { $editing, $level, $towns, loadedTowns } from "@/components/creator/area/areaState";
import { type Area, originOf, reachesBeyond } from "@/lib/creator/areaOps";
import { loadTowns, type Town } from "@/lib/creator/build/build";

/** Several towns clicked one after the other are one change. */
const CLICKS_MS = 400;

export type TownsState = "loading" | "all" | "failed";

/** Loads what a click picks, for the area and what is around it. */
export function useTowns(): { state: TownsState; retry: () => void } {
  const level = useStore($level);
  const { area } = useStore($editing);
  const [state, setState] = useState<TownsState>("loading");
  const [tries, setTries] = useState(0);
  // With the last town taken out, there are still those to pick another one from.
  const last = useRef<Area>(null);

  useEffect(() => {
    last.current = area ?? last.current;
    const around = last.current;
    const loaded = loadedTowns.get(level);
    $towns.set(loaded?.towns ?? (around ? null : []));
    // The towns around an added town are neighbours now, too.
    const isEnough = !around || (loaded?.isAll && !reachesBeyond(around, loaded.area));
    setState(isEnough ? "all" : "loading");
    if (isEnough) return;
    const request = new AbortController();
    const show = (towns: readonly Town[], isAll: boolean) => {
      loadedTowns.set(level, { area: around, towns, isAll });
      $towns.set(towns);
    };
    const load = async () => {
      try {
        // With a list on screen already, it waits for all of the new one.
        const showFirst = (first: Town[]) => loaded || show(first, false);
        show(await loadTowns(originOf(around), level, request.signal, showFirst), true);
        setState("all");
      } catch {
        if (request.signal.aborted) return;
        setState("failed");
        $towns.set($towns.get() ?? []);
      }
    };
    const timer = setTimeout(() => void load(), loaded ? CLICKS_MS : 0);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [level, area, tries]);
  return { state, retry: () => setTries(tries + 1) };
}
