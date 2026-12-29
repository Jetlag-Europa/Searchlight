import { useStore } from "@nanostores/react";
import { LoaderCircle, Plus } from "lucide-react";
import { useDeferredValue, useEffect, useMemo } from "react";

import { MODE_ICONS } from "@/components/creator/icons";
import { Chip, Count } from "@/components/creator/panel/parts";
import { findStations, setStationMode } from "@/lib/creator/build/build";
import { $jobs, isOpen } from "@/lib/creator/jobs";
import { MODE_GROUPS, type ModeGroup, stationsByGroup, wouldAdd } from "@/lib/creator/modes";
import { $ui, useDoc } from "@/lib/creator/state/store";

/** Chosen kinds of transport with their stations, then the ones to add with what they would bring. */
export function ModeChips() {
  const stations = useDeferredValue(useDoc((doc) => doc.stations));
  const stationRules = useDeferredValue(useDoc((doc) => doc.stationRules));
  const job = useStore($jobs).stations;
  const isFinding = job !== undefined && isOpen(job);
  const chips = useMemo(() => {
    const byGroup = stationsByGroup({ stations, stationRules });
    const off = MODE_GROUPS.filter((g) => !byGroup.has(g))
      .map((group) => ({ group, adds: wouldAdd({ stations, stationRules }, group) }))
      // Buses are the only ones that don't come with the first download.
      .filter(({ group, adds }) => (adds ? adds.length > 0 : group.name === "Bus"));
    return { on: [...byGroup].map(([group, own]) => ({ group, count: own.length })), off };
  }, [stations, stationRules]);

  useEffect(() => () => $ui.setKey("ghosts", []), []);

  // A game knows no kinds of transport. Which ones there are takes a download.
  if (!stations.some((s) => s.modes)) {
    return (
      <div className="pt-2">
        <Chip dashed disabled={isFinding} onClick={() => void findStations()}>
          {isFinding ? (
            <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden />
          ) : (
            <Plus aria-hidden />
          )}
          {isFinding ? "Finding stations" : "More stations"}
        </Chip>
      </div>
    );
  }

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
