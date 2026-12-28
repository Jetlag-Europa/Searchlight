import type { DistanceUnit } from "@searchlight/shared";
import { type ComponentProps, useRef } from "react";

import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { readDistance, showDistance } from "@/lib/creator/distance";
import { cn } from "@/lib/utils";

const INPUT =
  "min-w-0 rounded-md border border-transparent bg-transparent outline-none transition-colors hover:border-input focus:border-blue-500 focus:bg-background focus:ring-2 focus:ring-blue-500/30 max-md:text-base";

/**
 * Text that turns into a field when clicked. Saves on Enter or on leaving it,
 * Escape brings the old text back. Uncontrolled, so typing never redraws the panel.
 */
export function TextField({
  value,
  onSave,
  className,
  ...props
}: { value: string; onSave: (text: string) => void } & Omit<
  ComponentProps<"input">,
  "value" | "defaultValue" | "onBlur" | "onKeyDown"
>) {
  return (
    <input
      key={value}
      defaultValue={value}
      spellCheck={false}
      autoComplete="off"
      className={cn(INPUT, className)}
      onBlur={(e) => {
        const text = e.currentTarget.value.trim();
        if (text === value) return;
        e.currentTarget.value = value;
        if (text) onSave(text);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          e.currentTarget.value = value;
        }
        if (e.key === "Escape" || e.key === "Enter") e.currentTarget.blur();
      }}
      {...props}
    />
  );
}

/** A size that can be typed: "600", "1.5 km". */
export function SizeField({
  value,
  unit,
  onSave,
  className,
  ...props
}: {
  value: number;
  unit: DistanceUnit;
  onSave: (value: number) => void;
  className?: string;
  "aria-label": string;
}) {
  return (
    <TextField
      value={showDistance(value, unit)}
      onSave={(text) => {
        const size = readDistance(text, unit);
        if (size) onSave(size);
      }}
      onFocus={(e) => e.currentTarget.select()}
      inputMode="decimal"
      className={cn("w-[4.5rem] px-1.5 py-1 text-right font-semibold tabular-nums", className)}
      {...props}
    />
  );
}

/** A slider over usual values. Each drag is one step to undo: `onChange` gets a name for it. */
export function StepSlider({
  steps,
  value,
  onChange,
  ...props
}: {
  steps: readonly number[];
  value: number;
  onChange: (value: number, group: string) => void;
  "aria-label": string;
  "aria-valuetext": string;
}) {
  const drag = useRef(0);
  const above = steps.findIndex((s) => s >= value);
  const nearest =
    above < 0
      ? steps.length - 1
      : above > 0 && value - steps[above - 1] < steps[above] - value
        ? above - 1
        : above;
  return (
    <Slider
      max={steps.length - 1}
      value={[nearest]}
      onValueChange={([i]) => onChange(steps[i], `${props["aria-label"]} ${drag.current}`)}
      onValueCommit={() => drag.current++}
      {...props}
    />
  );
}

/** A switch with its text; the whole row can be clicked. */
export function SwitchRow({
  children,
  className,
  ...props
}: ComponentProps<typeof Switch> & { children: React.ReactNode }) {
  return (
    <label
      className={cn(
        "flex min-h-9 cursor-pointer items-center justify-between gap-3 text-[13px] [@media(pointer:coarse)]:min-h-11",
        className,
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">{children}</span>
      <Switch {...props} />
    </label>
  );
}
