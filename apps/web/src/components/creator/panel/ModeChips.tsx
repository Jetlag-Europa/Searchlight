import { Plus } from "lucide-react";
import { useDeferredValue, useEffect, useMemo } from "react";

import { MODE_ICONS } from "@/components/creator/icons";
import { Chip, Count } from "@/components/creator/panel/parts";
import { setStationMode } from "@/lib/creator/build/build";
import { MODE_GROUPS, type ModeGroup, stationsByGroup, wouldAdd } from "@/lib/creator/modes";
import { $ui, useDoc } from "@/lib/creator/state/store";

/** Chosen kinds of transport with their stations, then the ones to add with what they would bring. */
export function ModeChips() {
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
