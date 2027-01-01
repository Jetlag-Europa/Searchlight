import { useEffect, useState } from "react";

import { showCount, showDay, showMinutes, showWindow } from "@/lib/creator/departures";
import { departuresAt, type DirectionAt } from "@/lib/creator/sources/departures";
import { type ServiceKind, serviceKindOf } from "@/lib/creator/sources/departures/service";
import type { Station } from "@/lib/creator/state/doc";
import { useDoc } from "@/lib/creator/state/store";

const MOST_DIRECTIONS = 12;

/** How often something leaves a station at the time of the game, and where to. */
export function Departures({ station }: { station: Station }) {
  const rule = useDoc((doc) => doc.stationRules.departures);
  const chosen = useDoc((doc) => doc.stationRules.modes);
  const playArea = useDoc((doc) => doc.playArea);
  const [directions, setDirections] = useState<DirectionAt[] | null>(null);
  const isCounted = station.departures !== undefined;
  useEffect(() => {
    setDirections(null);
    if (!rule || !playArea || !isCounted) return;
    const request = new AbortController();
    departuresAt(station, playArea, rule, chosen, request.signal).then(
      (found) => !request.signal.aborted && setDirections(found),
      () => {}, // The count is there all the same.
    );
    return () => request.abort();
    // The limit doesn't change what leaves.
  }, [station.uid, rule && showWindow(rule), rule?.basedOn, chosen, playArea, isCounted]);
  if (!rule || !station.departures) return null;

  const kinds = new Set(chosen.map(serviceKindOf));
  const counts = Object.entries(station.departures).filter(
    ([kind]) => !station.modes || kinds.has(kind as ServiceKind),
  );
  if (counts.length === 0) return null;
  const known = counts.flatMap(([, count]) => count ?? []);
  if (known.length === 0) {
    return <p className="px-0.5 text-xs text-muted-foreground">In no timetable</p>;
  }
  const best = directions?.[0];
  const most = Math.max(...known.map(({ count }) => count));
  const longestWait = Math.min(...known.map((own) => own.longestWait));
  const others = [...new Set(directions?.map(({ date }) => date))].filter((d) => d !== rule.date);
  const about = (
    <span className="min-w-0">
      <span className="font-medium text-foreground">{showCount(most, rule)}</span>
      {best && ` to ${best.to}`}
      <span className="block">
        {showWindow(rule)}
        {others.length > 0 && ` (going by ${others.map(showDay).join(" and ")})`}
      </span>
      {most > 0 && <span className="block">Longest wait {longestWait} min</span>}
    </span>
  );
  if (!directions?.length) {
    return <p className="px-0.5 text-xs text-muted-foreground">{about}</p>;
  }
  return (
    <details className="px-0.5 text-xs text-muted-foreground">
      <summary className="cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {about}
      </summary>
      <ul className="mt-1.5 grid max-h-40 gap-1 overflow-y-auto pl-3.5">
        {directions.slice(0, MOST_DIRECTIONS).map(({ kind, to, minutes }) => (
          <li key={`${kind} ${to}`} className="tabular-nums">
            <span className="text-foreground">{to}</span> {minutes.length}
            <span className="block">{showMinutes(minutes, rule)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
