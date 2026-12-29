import { useDeferredValue, useMemo, useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { StepSlider, SwitchRow } from "@/components/creator/panel/fields";
import { ModeChips } from "@/components/creator/panel/ModeChips";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/creator/checks/tip";
import { spaceOut } from "@/lib/creator/checks/zones";
import { showDistance } from "@/lib/creator/distance";
import { MODE_GROUPS, stationsByGroup } from "@/lib/creator/modes";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { reduce } from "@/lib/creator/state/doc";
import { $doc, dispatch, useDoc } from "@/lib/creator/state/store";

const STEPS = [
  0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000,
];
const LABEL = "Least distance between stations";

const useSpacingText = (meters: number) => {
  const unit = useDoc((doc) => doc.unit);
  return meters ? showDistance(convertDistanceUnit(meters, "meters", unit), unit) : "Any";
};

/** Which stations are used and why, to change it. */
export function StationChoice() {
  const isRule = useDoc((doc) => doc.stations.some((s) => !s.custom));
  return isRule ? <ChosenByRules /> : <SpaceOutOnce />;
}

/** "Train and tram, at least 600 m apart: 360 of 739" */
function ChosenByRules() {
  const stationRules = useDoc((doc) => doc.stationRules);
  const { spacing, keepRail } = stationRules;
  const stations = useDoc((doc) => doc.stations);
  const text = useSpacingText(spacing);
  const { names, used, found } = useMemo(() => {
    const byGroup = stationsByGroup({ stations, stationRules });
    const near = stations.filter((s) => s.off !== "area" && s.off !== "mode");
    return {
      names: listNames(MODE_GROUPS.filter((g) => byGroup.has(g)).map((g) => g.name)),
      used: near.filter((s) => s.enabled).length,
      found: near.length,
    };
  }, [stations, stationRules]);
  return (
    <Disclosure
      title={
        <>
          {[names, spacing > 0 && `at least ${text} apart`].filter(Boolean).join(", ") || "All"}
          <span className="font-normal tabular-nums text-muted-foreground">
            : {used.toLocaleString("en")} of {found.toLocaleString("en")}
          </span>
        </>
      }
    >
      <ModeChips />
      <div className="mt-3 flex items-baseline justify-between">
        <h3>Least distance apart</h3>
        <span className="font-semibold tabular-nums">{text}</span>
      </div>
      <StepSlider
        aria-label={LABEL}
        aria-valuetext={text}
        steps={STEPS}
        value={spacing}
        onChange={(value, group) =>
          dispatch({ type: "stations/rules", patch: { spacing: value } }, { group })
        }
      />
      <SwitchRow
        checked={keepRail}
        onCheckedChange={(on) => dispatch({ type: "stations/rules", patch: { keepRail: on } })}
      >
        Always keep train and metro
      </SwitchRow>
    </Disclosure>
  );
}

/** "Train, metro and tram" */
const listNames = ([first, ...others]: string[]) =>
  first &&
  new Intl.ListFormat("en-GB").format([first, ...others.map((name) => name.toLowerCase())]);

/** Stations of a game or a file were chosen by somebody: they only go when asked to. */
function SpaceOutOnce() {
  const [spacing, setSpacing] = useState(0);
  const text = useSpacingText(spacing);
  const settled = useDeferredValue(spacing);
  const stations = useDoc((doc) => doc.stations);
  const fewer = useMemo(() => {
    const doc = $doc.get();
    const used = (list: typeof stations) => list.filter((s) => s.enabled).length;
    return settled ? used(stations) - used(reduce(doc, spaceOut(doc, settled)).stations) : 0;
  }, [stations, settled]);
  return (
    <Disclosure title="Spacing" value={text}>
      <StepSlider
        aria-label={LABEL}
        aria-valuetext={text}
        steps={STEPS}
        value={spacing}
        onChange={setSpacing}
      />
      <Button
        size="sm"
        variant="secondary"
        className="mt-1 w-full tabular-nums max-md:h-11"
        disabled={fewer === 0}
        onClick={() =>
          dispatchWithUndo(
            spaceOut($doc.get(), spacing),
            `${count(fewer, "station", "stations")} removed`,
          )
        }
      >
        Space them out{fewer > 0 && ` (−${fewer})`}
      </Button>
    </Disclosure>
  );
}
