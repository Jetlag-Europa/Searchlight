import type { DistanceUnit } from "@searchlight/shared";
import { type ComponentProps, useEffect, useId, useRef, useState } from "react";

import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Tooltip } from "@/components/ui/tooltip";
import { checkDistance, type Limits, showDistance } from "@/lib/creator/distance";
import { cn } from "@/lib/utils";

const INPUT =
  "min-w-0 rounded-md border border-transparent bg-transparent outline-none transition-colors hover:border-input focus:border-blue-500 focus:bg-background focus:ring-2 focus:ring-blue-500/30 aria-[invalid=true]:border-red-400 max-md:text-base";

/**
 * Text that turns into a field when clicked. Saves on Enter or on leaving it,
 * Escape brings the old text back. `onSave` returns why it can't use the text,
 * if so: Enter then stays in the field, to correct it, and leaving brings the
 * old text back. Uncontrolled, so typing never redraws the panel.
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
  const id = useId();
  const [refused, setRefused] = useState<Refused | null>(null);
  // Undo may have changed the value since.
  const problem = refused?.value === value ? refused : null;
  // Once left, the field has its old text back.
  useEffect(() => {
    if (!refused || document.activeElement?.getAttribute("aria-describedby") === id) return;
    const timer = setTimeout(() => setRefused(null), REFUSED_MS);
    return () => clearTimeout(timer);
  }, [refused, id]);
  return (
    <>
      <input
        key={value}
        defaultValue={value}
        spellCheck={false}
        autoComplete="off"
        aria-invalid={problem !== null}
        aria-describedby={problem ? id : undefined}
        className={cn(INPUT, className)}
        onBlur={(e) => {
          const input = e.currentTarget;
          const text = input.value.trim();
          const reason = text && text !== value && onSave(text);
          input.value = reason || !text ? value : text;
          setRefused(reason ? { value, reason } : null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            e.currentTarget.value = value;
          }
          const input = e.currentTarget;
          const typed = input.value.trim();
          if (e.key === "Escape" || e.key === "Enter") input.blur();
          if (e.key === "Enter" && typed && input.value !== typed) {
            input.value = typed;
            input.focus();
          }
        }}
        {...props}
      />
      {problem && <Problem id={id}>{problem.reason}</Problem>}
    </>
  );
}

/** How long it says why the text wasn't taken. */
const REFUSED_MS = 5000;

interface Refused {
  /** What the field had, and still has. */
  value: string;
  reason: string;
}

const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ block: "nearest" });

/** Says why a field's text can't be used, on a line of its own: what it is in has to wrap. */
export const Problem = ({ id, children }: { id: string; children: string }) => (
  <p ref={reveal} id={id} role="alert" className="basis-full text-right text-xs text-red-400">
    {children}
  </p>
);

/** A size that can be typed: "600", "1.5 km". Null when it stands for several. */
export function SizeField({
  value,
  unit,
  limits,
  zeroText,
  onSave,
  className,
  ...props
}: {
  value: number | null;
  unit: DistanceUnit;
  limits?: Limits;
  /** Label shown when `value === 0` (e.g. "Off" or "Keep all"); typing it or "0" saves 0. */
  zeroText?: string;
  onSave: (value: number) => void;
} & Omit<ComponentProps<typeof TextField>, "value" | "onSave">) {
  const display =
    value === null ? "Mixed" : value === 0 && zeroText ? zeroText : showDistance(value, unit);
  return (
    <TextField
      value={display}
      onSave={(text) => {
        if (zeroText && /^(off|none|any|keep\s*all)$/i.test(text)) {
          onSave(0);
          return;
        }
        const checked = checkDistance(text, unit, limits);
        if ("problem" in checked) return checked.problem;
        onSave(checked.value);
      }}
      onFocus={(e) => e.currentTarget.select()}
      inputMode="decimal"
      className={cn(
        "w-[4.5rem] border-input bg-background/60 px-1.5 py-1 text-right font-semibold tabular-nums [@media(pointer:coarse)]:min-h-11",
        (value === null || (value === 0 && zeroText)) && "font-normal text-muted-foreground",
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
  const off = (i: number) => Math.abs(steps[i] - value);
  const nearest = steps.reduce((best, _, i) => (off(i) <= off(best) ? i : best), 0);
  return (
    <Slider
      className="min-w-0 flex-1"
      max={steps.length - 1}
      value={[nearest]}
      onPointerDown={() => (burst.current = { id: ++bursts, isDrag: true, lastAt: 0 })}
      onLostPointerCapture={() => (burst.current.isDrag = false)}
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

/** A slider with its name before it and what it is set to behind. */
export const SliderRow = ({
  name,
  explanation,
  children,
}: {
  name: string;
  explanation: string;
  children: React.ReactNode;
}) => (
  <div className="mt-2 flex flex-wrap items-center gap-x-3 text-[13px]">
    <Tooltip label={explanation}>
      <span className="w-[3.75rem] shrink-0 text-muted-foreground">{name}</span>
    </Tooltip>
    {children}
  </div>
);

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
