import { useStore } from "@nanostores/react";
import { LoaderCircle, Plus } from "lucide-react";
import { useDeferredValue, useEffect, useMemo } from "react";

import { MODE_ICONS } from "@/components/creator/icons";
import { Chip, Count } from "@/components/creator/panel/parts";
import { findStations, setStationMode } from "@/lib/creator/build/build";
import { $jobs, isOpen } from "@/lib/creator/jobs";
import {
  addableModes,
  knowsModes,
  MODE_GROUPS,
  type ModeGroup,
  stationsByGroup,
} from "@/lib/creator/modes";
import type { StationRules } from "@/lib/creator/state/curate";
import type { Station } from "@/lib/creator/state/doc";
import { $ui, useDoc } from "@/lib/creator/state/store";

/** What each kind of transport not chosen would add. Takes a moment, so it follows the rest. */
function useWouldAdd(stations: Station[], stationRules: StationRules) {
  const settled = useDeferredValue(
    useMemo(() => ({ stations, stationRules }), [stations, stationRules]),
  );
  return useMemo(() => addableModes(settled), [settled]);
}

/** The kinds of transport: chosen ones with their stations, others with what they would add. */
export function ModeChips() {
  const stations = useDoc((doc) => doc.stations);
  const stationRules = useDoc((doc) => doc.stationRules);
  const job = useStore($jobs).stations;
  const isFinding = job !== undefined && isOpen(job);
  const byGroup = useMemo(
    () => stationsByGroup({ stations, stationRules }),
    [stations, stationRules],
  );
  const others = useWouldAdd(stations, stationRules);

  useEffect(() => () => $ui.setKey("ghosts", []), []);

  if (!knowsModes({ stations })) {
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
      {/* Always in the same order, for a second click to undo the first. */}
      {MODE_GROUPS.map((group) => {
        const own = byGroup.get(group);
        if (own) {
          const Icon = MODE_ICONS[group.modes[0]];
          return (
            <Chip key={group.name} on aria-pressed onClick={() => toggle(group, false)}>
              <Icon aria-hidden />
              {group.name}
              <Count>{own.length}</Count>
            </Chip>
          );
        }
        const other = others.find((o) => o.group === group);
        if (!other) return null;
        const show = () => $ui.setKey("ghosts", other.adds ?? []);
        const hide = () => $ui.setKey("ghosts", []);
        return (
          <Chip
            key={group.name}
            dashed
            aria-pressed={false}
            onClick={() => toggle(group, true)}
            onPointerEnter={show}
            onPointerLeave={hide}
            onFocus={show}
            onBlur={hide}
          >
            <Plus aria-hidden />
            {group.name}
            {other.adds && <Count>{other.adds.length}</Count>}
          </Chip>
        );
      })}
    </div>
  );
}
