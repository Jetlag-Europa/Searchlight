import type { DistanceUnit } from "@searchlight/shared";
import { type ComponentProps, useRef, useState } from "react";

import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { checkDistance, showDistance } from "@/lib/creator/distance";
import { cn } from "@/lib/utils";

const INPUT =
  "min-w-0 rounded-md border border-transparent bg-transparent outline-none transition-colors hover:border-input focus:border-blue-500 focus:bg-background focus:ring-2 focus:ring-blue-500/30 aria-[invalid=true]:border-red-400 max-md:text-base";

/**
 * Text that turns into a field when clicked. Saves on Enter or on leaving it,
 * Escape brings the old text back. `onSave` returns why it can't use the text,
 * if so: then it stays, to be corrected. Uncontrolled, so typing never redraws
 * the panel.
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
  const [refused, setRefused] = useState<Refused | null>(null);
  // Undo may have changed the value since.
  const problem = refused?.value === value ? refused : null;
  return (
    <>
      <input
        key={value}
        defaultValue={value}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={problem !== null}
        className={cn(INPUT, className)}
        onBlur={(e) => {
          const input = e.currentTarget;
          const text = input.value.trim();
          const reason = text && text !== value && onSave(text);
          if (!reason) input.value = value;
          setRefused(reason ? { value, reason, at: input, isTold: false } : null);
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
      {problem && !problem.isTold && (
        <ProblemBubble at={problem.at} onClose={() => setRefused({ ...problem, isTold: true })}>
          {problem.reason}
        </ProblemBubble>
      )}
    </>
  );
}

interface Refused {
  /** What the field had, and still has. */
  value: string;
  reason: string;
  at: HTMLInputElement;
  isTold: boolean;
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
        "w-[4.5rem] border-input bg-background/60 px-1.5 py-1 text-right font-semibold tabular-nums [@media(pointer:coarse)]:min-h-11",
        value === null && "font-normal text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

/** Arrow keys pressed within this time belong together. */
const BURST_MS = 1000;
let bursts = 0;

/** A slider over usual values. `onChange` gets a name for each drag or burst of arrow keys: one step to undo. */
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
  const burst = useRef({ id: 0, isDrag: false, lastAt: 0 });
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
      onPointerDown={() => (burst.current = { id: ++bursts, isDrag: true, lastAt: 0 })}
      onPointerUp={() => (burst.current.isDrag = false)}
      onValueChange={([i]) => {
        const { isDrag, lastAt } = burst.current;
        const now = Date.now();
        if (!isDrag && now - lastAt > BURST_MS) burst.current.id = ++bursts;
        burst.current.lastAt = now;
        onChange(steps[i], `slider ${burst.current.id}`);
      }}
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
