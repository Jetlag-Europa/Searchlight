import { useStore } from "@nanostores/react";
import { ChevronRight } from "lucide-react";
import { useDeferredValue, useMemo } from "react";

import { SizeField, StepSlider } from "@/components/creator/panel/fields";
import { FailedJob } from "@/components/creator/panel/JobRow";
import { ModeChips } from "@/components/creator/panel/ModeChips";
import { Count, Section } from "@/components/creator/panel/parts";
import { StationChoiceLine } from "@/components/creator/panel/StationChoice";
import { Tooltip } from "@/components/ui/tooltip";
import { zoneCoverage } from "@/lib/creator/coverage";
import { zoneCount } from "@/lib/creator/derive";
import { showDistance, ZONE_STEPS } from "@/lib/creator/distance";
import { $jobs } from "@/lib/creator/jobs";
import { $doc, dispatch, openPanel, useDoc } from "@/lib/creator/state/store";

/** Hiding zones: which stations have one, and how big it is. */
export function ZonesSection() {
  const zones = useDoc(zoneCount);
  const job = useStore($jobs).stations;
  return (
    <Section>
      <div className="flex items-center gap-2">
        <button
          type="button"
          data-opens="stations"
          onClick={() => openPanel({ id: "stations" })}
          className="group -ml-1.5 flex h-7 items-center gap-2 rounded-md px-1.5 text-[13px] font-semibold outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:h-11"
        >
          <h2>Hiding zones</h2>
          <Count>{zones}</Count>
          <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden />
        </button>
        <Coverage />
      </div>
      {job?.state === "failed" ? <FailedJob jobKey="stations" job={job} /> : <ModeChips />}
      <StationChoiceLine />
      <ZoneSize />
    </Section>
  );
}

function Coverage() {
  const doc = useDeferredValue(useStore($doc), null);
  const share = useMemo(
    () => (doc && !doc.extraZones.length ? zoneCoverage(doc) : null),
    [
      doc?.stations,
      doc?.playArea,
      doc?.radius,
      doc?.tiers,
      doc?.stationRules,
      doc?.unit,
      doc?.extraZones,
    ],
  );
  if (!share) return null;
  return (
    <span className="ml-auto text-xs tabular-nums text-muted-foreground">
      {share < 0.01 ? "under 1" : Math.round(share * 100)}% of the area covered
    </span>
  );
}

function ZoneSize() {
  const radius = useDoc((doc) => doc.radius);
  const unit = useDoc((doc) => doc.unit);
  const save = (value: number, group?: string) =>
    dispatch({ type: "set", patch: { radius: value } }, { group });
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 text-[13px]">
      <Tooltip label="From the station to the edge">
        <span className="shrink-0 text-muted-foreground">Zone size</span>
      </Tooltip>
      <StepSlider
        aria-label="Zone size"
        aria-valuetext={showDistance(radius, unit)}
        steps={ZONE_STEPS[unit]}
        value={radius}
        onChange={save}
      />
      <SizeField
        aria-label="Zone size, typed"
        value={radius}
        unit={unit}
        onSave={save}
        className="shrink-0"
      />
    </div>
  );
}
