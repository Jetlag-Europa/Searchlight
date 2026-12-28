import { useStore } from "@nanostores/react";
import { ChevronRight, Plus } from "lucide-react";
import { useDeferredValue, useEffect, useMemo } from "react";

import { MODE_ICONS } from "@/components/creator/icons";
import { zoneCoverage } from "@/components/creator/panel/coverage";
import { SizeField, StepSlider } from "@/components/creator/panel/fields";
import { FailedJob } from "@/components/creator/panel/JobRow";
import {
  MODE_GROUPS,
  type ModeGroup,
  stationsByGroup,
  wouldAdd,
} from "@/components/creator/panel/modes";
import { Chip, Count, Section } from "@/components/creator/panel/parts";
import { Tooltip } from "@/components/ui/tooltip";
import { setStationMode } from "@/lib/creator/build/build";
import { showDistance } from "@/lib/creator/distance";
import { $jobs } from "@/lib/creator/jobs";
import { $doc, $ui, dispatch, openPanel, useDoc } from "@/lib/creator/state/store";

const METER_STEPS = [
  100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000, 1200, 1500, 2000, 2500,
  3000, 4000, 5000,
];
const ZONE_STEPS = {
  meters: METER_STEPS,
  kilometers: METER_STEPS.map((m) => m / 1000),
  miles: [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.4, 0.5, 0.6, 0.75, 1, 1.25, 1.5, 2, 2.5, 3],
};

/** Hiding zones: which stations have one, and how big it is. */
export function ZonesSection() {
  const zones = useDoc(
    (doc) => doc.extraZones.length + doc.stations.reduce((n, s) => n + Number(s.enabled), 0),
  );
  const job = useStore($jobs).stations;
  return (
    <Section>
      <div className="flex items-center gap-2">
        <button
          type="button"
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
      <ZoneSize />
    </Section>
  );
}

function Coverage() {
  const doc = useDeferredValue(useStore($doc), null);
  const share = useMemo(
    () => (doc && !doc.extraZones.length ? zoneCoverage(doc) : null),
    [doc?.stations, doc?.playArea, doc?.radius, doc?.tiers, doc?.unit, doc?.extraZones],
  );
  if (!share) return null;
  return (
    <span className="ml-auto text-xs tabular-nums text-muted-foreground">
      {share < 0.01 ? "under 1" : Math.round(share * 100)}% of the area
    </span>
  );
}

/** Chosen kinds of transport with their stations, then the ones to add with what they would bring. */
function ModeChips() {
  const stations = useDeferredValue(useDoc((doc) => doc.stations));
  const stationRules = useDeferredValue(useDoc((doc) => doc.stationRules));
  const chips = useMemo(() => {
    const byGroup = stationsByGroup({ stations, stationRules });
    const downloaded = stations.some((s) => s.modes);
    const on = MODE_GROUPS.filter((g) => byGroup.has(g));
    const off = MODE_GROUPS.filter((g) => !byGroup.has(g))
      .map((group) => ({ group, adds: wouldAdd({ stations, stationRules }, group) }))
      // Buses are the only ones that don't come with the first download.
      .filter(({ group, adds }) => (adds ? adds.length > 0 : !downloaded || group.name === "Bus"));
    return { on: on.map((group) => ({ group, count: byGroup.get(group)!.length })), off };
  }, [stations, stationRules]);

  useEffect(() => () => $ui.setKey("ghosts", []), []);

  const toggle = ({ modes }: ModeGroup, on: boolean) => {
    $ui.setKey("ghosts", []);
    for (const mode of modes) setStationMode(mode, on);
  };

  return (
    <div role="group" aria-label="Kinds of transport" className="flex flex-wrap gap-1.5 pt-2">
      {chips.on.map(({ group, count }) => {
        const Icon = MODE_ICONS[group.modes[0]];
        return (
          <Chip key={group.name} on aria-pressed onClick={() => toggle(group, false)}>
            <Icon aria-hidden />
            {group.name}
            <Count>{count}</Count>
          </Chip>
        );
      })}
      {chips.off.map(({ group, adds }) => (
        <Chip
          key={group.name}
          dashed
          aria-pressed={false}
          onClick={() => toggle(group, true)}
          onPointerEnter={() => $ui.setKey("ghosts", adds ?? [])}
          onPointerLeave={() => $ui.setKey("ghosts", [])}
          onFocus={() => $ui.setKey("ghosts", adds ?? [])}
          onBlur={() => $ui.setKey("ghosts", [])}
        >
          <Plus aria-hidden />
          {group.name}
          {adds && <Count>{adds.length}</Count>}
        </Chip>
      ))}
    </div>
  );
}

function ZoneSize() {
  const radius = useDoc((doc) => doc.radius);
  const unit = useDoc((doc) => doc.unit);
  const save = (value: number, group?: string) =>
    dispatch({ type: "set", patch: { radius: value } }, { group });
  return (
    <div className="mt-2 flex items-center gap-3 text-[13px]">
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
        className="-mr-1.5 shrink-0"
      />
    </div>
  );
}
