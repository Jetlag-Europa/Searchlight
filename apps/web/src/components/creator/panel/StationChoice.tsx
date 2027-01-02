import { ChevronRight } from "lucide-react";
import { useMemo } from "react";

import { openPanel, useDoc } from "@/lib/creator/state/store";
import { isRuled, stationChoice } from "@/lib/creator/stationChoice";

function useStationChoice() {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const fareZones = useDoc((doc) => doc.fareZones);
  const tickets = useDoc((doc) => doc.tickets);
  const unit = useDoc((doc) => doc.unit);
  return useMemo(
    () => stationChoice({ stations, stationRules, fareZones, tickets, unit }),
    [stations, stationRules, fareZones, tickets, unit],
  );
}

/**
 * Clickable summary row showing how many stations are kept and why,
 * opening `StationsPanel` to inspect or manage the full station list and hiding radii.
 */
export function StationChoiceLine() {
  const isChosen = useDoc(isRuled);
  const { how, used, found } = useStationChoice();
  const others = useDoc((doc) => doc.stations.reduce((n, s) => n + Number(s.off === "mode"), 0));
  if (!isChosen || (!how && !others)) return null;
  const isFiltered = found > used;
  const summary = how
    ? isFiltered
      ? `${used.toLocaleString("en")} of ${found.toLocaleString("en")} stations kept`
      : `${used.toLocaleString("en")} stations · ${how}`
    : `${others.toLocaleString("en")} more stations available`;
  return (
    <button
      type="button"
      data-opens="choice"
      onClick={() => openPanel({ id: "stations", choice: true })}
      className="group mt-2.5 flex w-full items-center gap-2 rounded-lg border border-border/70 bg-background/40 px-2.5 py-2 text-left text-xs text-muted-foreground outline-none transition-colors hover:border-muted-foreground/50 hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
    >
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium tabular-nums text-foreground/90 group-hover:text-foreground">
          {summary}
        </div>
        {how && isFiltered && <div className="mt-0.5 truncate text-[11px]">{how}</div>}
      </div>
      <span className="shrink-0 font-medium text-muted-foreground group-hover:text-foreground">
        Manage
      </span>
      <ChevronRight
        className="size-3.5 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 group-hover:text-foreground motion-reduce:transition-none"
        aria-hidden
      />
    </button>
  );
}
