import { Check } from "lucide-react";
import * as React from "react";

import { cn } from "@/lib/utils";

interface CheckboxProps extends Omit<React.ComponentProps<"button">, "onClick" | "onKeyDown"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

/**
 * The same HTML as Radix's checkbox, which takes over a second longer in a
 * list of thousands: it reads its computed style as it mounts.
 */
function Checkbox({ checked, onCheckedChange, className, disabled, ...props }: CheckboxProps) {
  const state = checked ? "checked" : "unchecked";
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      data-state={state}
      data-disabled={disabled ? "" : undefined}
      disabled={disabled}
      value="on"
      className={cn(
        "peer h-4 w-4 shrink-0 rounded-sm border border-primary ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground",
        className,
      )}
      // As the ARIA pattern has it, Enter doesn't toggle a checkbox.
      onKeyDown={(event) => {
        if (event.key === "Enter") event.preventDefault();
      }}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    >
      {checked && (
        <span
          data-state={state}
          className="pointer-events-none flex items-center justify-center text-current"
        >
          <Check className="h-4 w-4" />
        </span>
      )}
    </button>
  );
}

export { Checkbox };
