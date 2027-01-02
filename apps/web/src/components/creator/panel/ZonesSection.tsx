import { useStore } from "@nanostores/react";
import { ChevronRight } from "lucide-react";
import { useDeferredValue, useMemo } from "react";

import { DeparturesRow } from "@/components/creator/panel/DeparturesPanel";
import { FareZonesRow } from "@/components/creator/panel/FareZonesPanel";
import { SizeField, StepSlider } from "@/components/creator/panel/fields";
import { FailedJob } from "@/components/creator/panel/JobRow";
import { ModeChips } from "@/components/creator/panel/ModeChips";
import { Chip, Count, Section } from "@/components/creator/panel/parts";
import { SpacingRow } from "@/components/creator/panel/SpacingPanel";
import { StationChoiceLine } from "@/components/creator/panel/StationChoice";
import { Tooltip } from "@/components/ui/tooltip";
import { zoneCoverage } from "@/lib/creator/coverage";
import { tierOf, zoneCount } from "@/lib/creator/derive";
import { showDistance, ZONE_STEPS } from "@/lib/creator/distance";
import { $jobs } from "@/lib/creator/jobs";
import type { CreatorDoc, Station } from "@/lib/creator/state/doc";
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
      <FareZonesRow />
      <DeparturesRow />
      <SpacingRow />
      <ZoneSize />
      <StationChoiceLine />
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
  const tiers = useDoc((doc) => doc.tiers);
  const unit = useDoc((doc) => doc.unit);
  const hasStations = useDoc((doc) => doc.stations.length > 0);
  const hasOwnSize = (doc: CreatorDoc, s: Station) => Boolean(doc.tiers[tierOf(doc, s) ?? ""]);
  const isMixed = useDoc((doc) => doc.stations.some((s) => s.enabled && hasOwnSize(doc, s)));
  // As in a game with a size for each kind of transport: this one would change nothing.
  const isUnused = useDoc(
    (doc) => zoneCount(doc) > 0 && doc.stations.every((s) => !s.enabled || hasOwnSize(doc, s)),
  );
  const sizes = 1 + Object.keys(tiers).length;
  const isCustomized = isMixed || isUnused || sizes > 1;
  const save = (value: number, group?: string) =>
    dispatch({ type: "set", patch: { radius: value } }, { group });

  return (
    <div className="mt-2.5 text-[13px]">
      <div className="flex items-center gap-x-3">
        <Tooltip label="Hiding zone radius from each station">
          <span className="shrink-0 text-muted-foreground">Radius</span>
        </Tooltip>
        {hasStations && (
          <Chip
            data-opens="radius"
            on={isCustomized}
            aria-label={
              isCustomized
                ? `Hiding radius: ${sizes} radii`
                : "Customize hiding radius by transport type"
            }
            onClick={() => openPanel({ id: "stations", radius: true })}
            className="ml-auto min-w-0"
          >
            <span className="truncate">{isCustomized ? `${sizes} radii` : "By type"}</span>
            <ChevronRight aria-hidden />
          </Chip>
        )}
      </div>
      {!isUnused && (
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3">
          <StepSlider
            aria-label="Hiding radius"
            aria-valuetext={showDistance(radius, unit)}
            steps={ZONE_STEPS[unit]}
            value={radius}
            onChange={save}
          />
          <SizeField
            aria-label="Hiding radius, typed"
            value={radius}
            unit={unit}
            onSave={save}
            className="shrink-0"
          />
        </div>
      )}
    </div>
  );
}
