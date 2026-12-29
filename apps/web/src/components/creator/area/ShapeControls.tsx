import { useStore } from "@nanostores/react";

import {
  $editing,
  applyShape,
  change,
  dropShape,
  isDrawing,
  type NewShape,
} from "@/components/creator/area/areaState";
import { showWholeArea } from "@/components/creator/area/finishArea";
import { SpotFinder } from "@/components/creator/map/SpotFinder";
import { SizeField, StepSlider } from "@/components/creator/panel/fields";
import { Chip, Segments } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import type { AreaMode } from "@/lib/creator/areaOps";
import { type Limits, showDistance } from "@/lib/creator/distance";
import { convertDistanceUnit } from "@/lib/creator/presets";
import { useDoc } from "@/lib/creator/state/store";

const TITLES: Record<NewShape["id"], string> = {
  corners: "Your shape",
  circle: "Everything within",
  stations: "Around the stations",
  file: "From the file",
};
/** Kilometers, or miles on a map in miles. */
const STEPS = [0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 50, 75, 100, 150, 200];

/** From a neighborhood to a country, in meters. */
const REACHES: Limits = [100, 2_000_000];

/** What the new shape is and what it does to the area. */
export function ShapeControls({ shape }: { shape: NewShape }) {
  const { area, mode } = useStore($editing);
  return (
    <section className="grid gap-3 border-b px-3.5 py-3 max-md:px-4">
      <h3 className="font-semibold">{TITLES[shape.id]}</h3>
      {shape.id === "circle" && (
        <SpotFinder
          isInline
          label="Address or place"
          getWhere={() => ({ near: shape.center })}
          onChoose={({ lng, lat }) => {
            change({ shape: { ...shape, center: [lng, lat] } });
            showWholeArea();
          }}
        />
      )}
      {(shape.id === "circle" || shape.id === "stations") && (
        <Distance
          km={shape.km}
          onChange={(km, group) => change({ shape: { ...shape, km } }, group)}
        />
      )}
      {shape.id === "file" && shape.parts.length > 1 && (
        <div className="flex flex-wrap gap-1.5">
          {[null, ...shape.parts.keys()].map((chosen) => (
            <Chip
              key={chosen}
              on={chosen === shape.chosen}
              aria-pressed={chosen === shape.chosen}
              onClick={() => change({ shape: { ...shape, chosen } })}
            >
              {chosen === null ? "All" : shape.parts[chosen].name}
            </Chip>
          ))}
        </div>
      )}
      {area && (
        <Segments<AreaMode>
          label="What it does"
          value={mode}
          onChange={(next) => change({ mode: next })}
          options={[
            { value: "add", name: "Add" },
            { value: "cut", name: "Cut out" },
            { value: "only", name: "Only this" },
          ]}
        />
      )}
      <div className="flex gap-2">
        <Button variant="outline" size="sm" onClick={dropShape} className="flex-1 max-md:h-11">
          Discard
        </Button>
        {area && (
          <Button
            variant="secondary"
            size="sm"
            onClick={applyShape}
            disabled={isDrawing(shape)}
            className="flex-1 max-md:h-11"
          >
            Use it
          </Button>
        )}
      </div>
    </section>
  );
}

function Distance({
  km,
  onChange,
}: {
  km: number;
  onChange: (km: number, group?: string) => void;
}) {
  const unit = useDoc((doc) => (doc.unit === "miles" ? "miles" : "kilometers"));
  const save = (value: number, group?: string) =>
    onChange(convertDistanceUnit(value, unit, "kilometers"), group);
  const value = convertDistanceUnit(km, "kilometers", unit);
  return (
    <div className="flex flex-wrap items-center gap-3 [&>:first-child]:w-auto [&>:first-child]:flex-1">
      <StepSlider
        steps={STEPS}
        value={value}
        onChange={save}
        aria-label="Distance"
        aria-valuetext={showDistance(value, unit)}
      />
      <SizeField
        aria-label="Distance"
        value={value}
        unit={unit}
        limits={REACHES}
        onSave={save}
        className="shrink-0"
      />
    </div>
  );
}
