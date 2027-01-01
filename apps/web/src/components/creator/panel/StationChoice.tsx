import type { DistanceUnit } from "@searchlight/shared";
import { useDeferredValue, useMemo, useState } from "react";

import { dispatchWithUndo } from "@/components/creator/notify";
import { Disclosure } from "@/components/creator/panel/Disclosure";
import { SizeField, SliderRow, StepSlider, SwitchRow } from "@/components/creator/panel/fields";
import { ModeChips } from "@/components/creator/panel/ModeChips";
import { Button } from "@/components/ui/button";
import { count } from "@/lib/creator/checks/tip";
import { spaceOut } from "@/lib/creator/checks/zones";
import { showDistance, SPACINGS, ZONE_STEPS } from "@/lib/creator/distance";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { reduce } from "@/lib/creator/state/doc";
import { $doc, dispatch, openPanel, useDoc } from "@/lib/creator/state/store";
import { isRuled, stationChoice } from "@/lib/creator/stationChoice";

/** In meters, but round in the map's unit. */
const stepsIn = (unit: DistanceUnit) => [
  0,
  ...ZONE_STEPS[unit].map((step) => convertDistanceUnit(step, unit, "meters")),
];
const LABEL = "Minimum distance between stations";

const useSpacingText = (meters: number) => {
  const unit = useDoc((doc) => doc.unit);
  return meters ? showDistance(convertDistanceUnit(meters, "meters", unit), unit) : "Any";
};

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

/** Which stations are used and why, to change it. */
export const StationChoice = ({ isOpen }: { isOpen?: boolean }) =>
  useDoc(isRuled) ? <ChosenByRules isOpen={isOpen} /> : <SpaceOutOnce />;

/** "69 of 215 stations: all train stations, tram stops at least 600 m apart", or what a loaded game could add. */
export function StationChoiceLine() {
  const isChosen = useDoc(isRuled);
  const { how, used, found } = useStationChoice();
  const others = useDoc((doc) => doc.stations.reduce((n, s) => n + Number(s.off === "mode"), 0));
  const spacing = useDoc((doc) => doc.stationRules.spacing);
  const apart = useSpacingText(spacing);
  if (!isChosen || (!how && !others)) return null;
  return (
    <button
      type="button"
      data-opens="choice"
      onClick={() => openPanel({ id: "stations", choice: true })}
      className="-mx-1.5 mt-1.5 block rounded-md px-1.5 py-1 text-left text-xs tabular-nums text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:min-h-11"
    >
      {how ? (
        <>
          {used.toLocaleString("en")} of {found.toLocaleString("en")} stations: {how}
        </>
      ) : (
        <>
          {others.toLocaleString("en")} more stations found
          {spacing > 0 && ` (at least ${apart} apart)`}
        </>
      )}
    </button>
  );
}

/** How far apart stations are at least, where that leaves any out. */
export function Spacing() {
  const isChosen = useDoc(isRuled);
  const { hasSpacing } = useStationChoice();
  const { spacing } = useDoc((doc) => doc.stationRules);
  const unit = useDoc((doc) => doc.unit);
  const text = useSpacingText(spacing);
  if (!isChosen || !hasSpacing) return null;
  const save = (meters: number, group?: string) =>
    dispatch({ type: "stations/rules", patch: { spacing: meters } }, { group });
  return (
    <SliderRow name="Spacing" explanation={LABEL}>
      <StepSlider
        aria-label={LABEL}
        aria-valuetext={text}
        steps={stepsIn(unit)}
        value={spacing}
        onChange={save}
      />
      <SizeField
        aria-label={`${LABEL}, typed`}
        value={convertDistanceUnit(spacing, "meters", unit)}
        unit={unit}
        limits={SPACINGS}
        onSave={(value) => save(convertDistanceUnit(value, unit, "meters"))}
        className="shrink-0"
      />
    </SliderRow>
  );
}

function ChosenByRules({ isOpen }: { isOpen?: boolean }) {
  const { how, hasSpacing, used, found } = useStationChoice();
  const { spacing, keepRail } = useDoc((doc) => doc.stationRules);
  const text = useSpacingText(spacing);
  return (
    <Disclosure
      isOpen={isOpen}
      title="Transport and spacing"
      value={hasSpacing ? (spacing ? text : "None") : "All kept"}
    >
      <ModeChips />
      <Spacing />
      <SwitchRow
        checked={keepRail}
        onCheckedChange={(on) => dispatch({ type: "stations/rules", patch: { keepRail: on } })}
      >
        Spacing keeps every train and metro station
      </SwitchRow>
      {how && (
        <p className="text-xs tabular-nums text-muted-foreground">
          {used.toLocaleString("en")} of {found.toLocaleString("en")} stations: {how}
        </p>
      )}
    </Disclosure>
  );
}

/** Stations of a game or a file were chosen by somebody: they only go when asked to. */
function SpaceOutOnce() {
  const unit = useDoc((doc) => doc.unit);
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
    <Disclosure title="Space out stations" value={spacing ? `${text} apart` : null}>
      <div className="flex items-center gap-3">
        <span className="shrink-0">Min. spacing</span>
        <StepSlider
          aria-label={LABEL}
          aria-valuetext={text}
          steps={stepsIn(unit)}
          value={spacing}
          onChange={setSpacing}
        />
        <span className="shrink-0 font-semibold tabular-nums">{text}</span>
      </div>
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
        {fewer > 0 ? `Remove ${count(fewer, "station", "stations")}` : "No stations closer"}
      </Button>
    </Disclosure>
  );
}
