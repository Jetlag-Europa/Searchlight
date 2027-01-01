import { useEffect, useState } from "react";

import { showCount, showDay, showMinutes, showWindow } from "@/lib/creator/departures";
import { countDepartures, departuresAt, type DirectionAt } from "@/lib/creator/sources/departures";
import { type ServiceKind, serviceKindOf } from "@/lib/creator/sources/departures/service";
import type { DepartureCount, DepartureCounts, DepartureRule } from "@/lib/creator/state/curate";
import type { Station } from "@/lib/creator/state/doc";
import { useDoc } from "@/lib/creator/state/store";

const MOST_DIRECTIONS = 12;

const isSameCount = (a: DepartureCount | null | undefined, b: DepartureCount | null | undefined) =>
  a?.count === b?.count && a?.longestWait === b?.longestWait;

/** What the rule goes by: the best of all directions, which can be another one for the wait. */
function showCounted(known: readonly DepartureCount[], rule: DepartureRule): string {
  if (known.length === 0) return "In no timetable";
  const most = Math.max(...known.map(({ count }) => count));
  return rule.strict && most > 0
    ? `Longest wait ${Math.min(...known.map(({ longestWait }) => longestWait))} min`
    : showCount(most, rule);
}

/** What leaves by the timetables there are now, which can be newer than what the map goes by. */
interface Now {
  counts: DepartureCounts;
  directions: DirectionAt[];
}

/** How often something leaves a station at the time of the game, and where to. */
export function Departures({ station }: { station: Station }) {
  const rule = useDoc((doc) => doc.stationRules.departures);
  const chosen = useDoc((doc) => doc.stationRules.modes);
  const playArea = useDoc((doc) => doc.playArea);
  const [now, setNow] = useState<Now | null>(null);
  const isCounted = station.departures !== undefined;
  useEffect(() => {
    setNow(null);
    if (!rule || !playArea || !isCounted) return;
    const request = new AbortController();
    const { signal } = request;
    Promise.all([
      countDepartures([station], playArea, rule, chosen.includes("bus"), signal),
      departuresAt(station, playArea, rule, chosen, signal),
    ]).then(
      ([{ counts }, directions]) =>
        !signal.aborted && setNow({ counts: counts.get(station.uid) ?? {}, directions }),
      () => {}, // The count is there all the same.
    );
    return () => request.abort();
    // The limit doesn't change what leaves.
  }, [station.uid, rule && showWindow(rule), rule?.basedOn, chosen, playArea, isCounted]);
  const { departures } = station;
  if (!rule || !departures) return null;

  const chosenKinds = new Set(chosen.map(serviceKindOf));
  const kindsIn = (counts: object) =>
    (Object.keys(counts) as ServiceKind[]).filter(
      (kind) => !station.modes || chosenKinds.has(kind),
    );
  const kinds = kindsIn(departures);
  if (kinds.length === 0) return null;
  const counted = showCounted(
    kinds.flatMap((kind) => departures[kind] ?? []),
    rule,
  );
  // What stops at a station of a loaded game is only known from the timetable.
  const compared = now && !station.modes ? [...kinds, ...kindsIn(now.counts)] : kinds;
  const isNewer =
    now !== null && !compared.every((kind) => isSameCount(departures[kind], now.counts[kind]));

  const directions = [...(now?.directions ?? [])];
  if (rule.strict) directions.sort((a, b) => a.longestWait - b.longestWait);
  const [best] = directions;
  const others = [...new Set(directions.map(({ date }) => date))].filter((d) => d !== rule.date);
  const goingBy = others.length > 0 && ` (going by ${others.map(showDay).join(" and ")})`;
  const wait = best && `Longest wait ${best.longestWait} min`;
  const about = (
    <span className="min-w-0">
      <span className="font-medium text-foreground">
        {best && !isNewer ? showCount(best.minutes.length, rule) : counted}
      </span>
      {best && !isNewer && ` to ${best.to}`}
      <span className="block">
        {showWindow(rule)}
        {!isNewer && goingBy}
      </span>
      {!isNewer && wait && <span className="block">{wait}</span>}
      {isNewer && (
        <span className="mt-1 block">
          Newer timetable, not used yet:{" "}
          {best ? (
            <>
              {showCount(best.minutes.length, rule)} to {best.to}
              {goingBy}. {wait}
            </>
          ) : (
            showCounted(
              kindsIn(now.counts).flatMap((kind) => now.counts[kind] ?? []),
              rule,
            )
          )}
        </span>
      )}
    </span>
  );
  if (!best) return <p className="px-0.5 text-xs text-muted-foreground">{about}</p>;
  return (
    <details className="px-0.5 text-xs text-muted-foreground">
      <summary className="cursor-pointer rounded outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {about}
      </summary>
      <ul className="mt-1.5 grid max-h-40 gap-1 overflow-y-auto pl-3.5">
        {directions.slice(0, MOST_DIRECTIONS).map(({ kind, to, minutes, longestWait }, i) => (
          <li key={`${kind} ${to} ${i}`} className="tabular-nums">
            <span className="text-foreground">{to}</span> {minutes.length}, longest wait{" "}
            {longestWait} min
            <span className="block">{showMinutes(minutes, rule)}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
