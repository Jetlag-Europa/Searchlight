import { useStore } from "@nanostores/react";

import {
  $editing,
  applyShape,
  change,
  dropShape,
  type NewShape,
} from "@/components/creator/area/areaState";
import { StepSlider, TextField } from "@/components/creator/panel/fields";
import { Chip, Segments } from "@/components/creator/panel/parts";
import { Button } from "@/components/ui/button";
import type { AreaMode } from "@/lib/creator/areaOps";
import { readDistance, showDistance } from "@/lib/creator/distance";

const TITLES: Record<NewShape["id"], string> = {
  corners: "Your shape",
  circle: "Everything within",
  stations: "Around the stations",
  file: "From the file",
};
const KM_STEPS = [0.5, 1, 2, 3, 5, 7.5, 10, 15, 20, 30, 50, 75, 100, 150, 200];

/** What the new shape is and what it does to the area. */
export function ShapeControls({ shape }: { shape: NewShape }) {
  const { area, mode } = useStore($editing);
  const isDrawing = shape.id === "corners" && !shape.isClosed;
  return (
    <section className="grid gap-3 border-b px-3.5 py-3 max-md:px-4">
      <h3 className="font-semibold">{TITLES[shape.id]}</h3>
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
            disabled={isDrawing}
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
  return (
    <div className="flex items-center gap-3">
      <StepSlider
        steps={KM_STEPS}
        value={km}
        onChange={onChange}
        aria-label="Distance"
        aria-valuetext={showDistance(km, "kilometers")}
      />
      <TextField
        aria-label="Distance"
        value={showDistance(km, "kilometers")}
        onFocus={(e) => e.currentTarget.select()}
        onSave={(text) => {
          const typed = readDistance(text, "kilometers");
          if (typed) onChange(Math.min(typed, 2000));
        }}
        inputMode="decimal"
        className="w-[4.5rem] shrink-0 px-1.5 py-1 text-right font-semibold tabular-nums"
      />
    </div>
  );
}
