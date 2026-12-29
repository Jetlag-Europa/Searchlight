import type { DistanceUnit } from "@searchlight/shared";
import { type ComponentProps, useRef, useState } from "react";

import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { checkDistance, showDistance } from "@/lib/creator/distance";
import { cn } from "@/lib/utils";

const INPUT =
  "min-w-0 rounded-md border border-transparent bg-transparent outline-none transition-colors hover:border-input focus:border-blue-500 focus:bg-background focus:ring-2 focus:ring-blue-500/30 max-md:text-base";

/**
 * Text that turns into a field when clicked. Saves on Enter or on leaving it,
 * Escape brings the old text back. `onSave` returns why it can't use the text,
 * if so. Uncontrolled, so typing never redraws the panel.
 */
export function TextField({
  value,
  onSave,
  className,
  ...props
}: { value: string; onSave: (text: string) => string | void } & Omit<
  ComponentProps<"input">,
  "value" | "defaultValue" | "onBlur" | "onKeyDown"
>) {
  const [problem, setProblem] = useState<{ text: string; at: HTMLInputElement } | null>(null);
  return (
    <>
      <input
        key={value}
        defaultValue={value}
        spellCheck={false}
        autoComplete="off"
        className={cn(INPUT, className)}
        onBlur={(e) => {
          const input = e.currentTarget;
          const text = input.value.trim();
          if (text === value) return;
          input.value = value;
          const refused = text && onSave(text);
          if (refused) setProblem({ text: refused, at: input });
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
      {problem && (
        <ProblemBubble at={problem.at} onClose={() => setProblem(null)}>
          {problem.text}
        </ProblemBubble>
      )}
    </>
  );
}

/** Says under a field why its text wasn't used, until the next click. */
export function ProblemBubble({
  at,
  onClose,
  children,
}: {
  at: HTMLElement;
  onClose: () => void;
  children: string;
}) {
  return (
    <Popover open onOpenChange={onClose}>
      <PopoverAnchor virtualRef={{ current: at }} />
      <PopoverContent
        align="end"
        className="w-auto max-w-64 px-3 py-2 text-xs"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => e.preventDefault()}
      >
        <p role="alert">{children}</p>
      </PopoverContent>
    </Popover>
  );
}

/** A size that can be typed: "600", "1.5 km". Null when it stands for several. */
export function SizeField({
  value,
  unit,
  onSave,
  className,
  ...props
}: {
  value: number | null;
  unit: DistanceUnit;
  onSave: (value: number) => void;
} & Omit<ComponentProps<typeof TextField>, "value" | "onSave">) {
  return (
    <TextField
      value={value === null ? "Mixed" : showDistance(value, unit)}
      onSave={(text) => {
        const checked = checkDistance(text, unit);
        if ("problem" in checked) return checked.problem;
        onSave(checked.value);
      }}
      onFocus={(e) => e.currentTarget.select()}
      inputMode="decimal"
      className={cn(
        "w-[4.5rem] px-1.5 py-1 text-right font-semibold tabular-nums [@media(pointer:coarse)]:min-h-11",
        value === null && "font-normal text-muted-foreground",
        className,
      )}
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
