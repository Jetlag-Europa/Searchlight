import { useDeferredValue, useMemo, useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { StepSlider, SwitchRow } from "@/components/creator/panel/fields";
import { Button } from "@/components/ui/button";
import { spaceOut } from "@/lib/creator/checks/zones";
import { showDistance } from "@/lib/creator/distance";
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

/** How close together stations may be. */
export function Spacing() {
  const isRule = useDoc((doc) => doc.stations.some((s) => !s.custom));
  return isRule ? <SpacingRule /> : <SpaceOutOnce />;
}

/** For downloaded stations a rule, which brings them back when it is eased. */
function SpacingRule() {
  const { spacing, keepRail } = useDoc((doc) => doc.stationRules);
  const leftOut = useDoc((doc) =>
    doc.stations.reduce((n, s) => n + Number(s.off === "spacing"), 0),
  );
  const text = useSpacingText(spacing);
  return (
    <Disclosure title="Spacing" value={leftOut ? `${text} · ${leftOut} left out` : text}>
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

/** Stations of a game or a file were chosen by somebody: they only go when asked to. */
function SpaceOutOnce() {
  const [spacing, setSpacing] = useState(0);
  const text = useSpacingText(spacing);
  const settled = useDeferredValue(spacing);
  const stations = useDoc((doc) => doc.stations);
  const fewer = useMemo(() => {
    const doc = $doc.get();
    const count = (list: typeof stations) => list.filter((s) => s.enabled).length;
    return settled ? count(stations) - count(reduce(doc, spaceOut(doc, settled)).stations) : 0;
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
        className="mt-1 w-full tabular-nums"
        disabled={fewer === 0}
        onClick={() => dispatchWithUndo(spaceOut($doc.get(), spacing), `${fewer} stations removed`)}
      >
        Space them out{fewer > 0 && ` (−${fewer})`}
      </Button>
    </Disclosure>
  );
}
