import * as SwitchPrimitive from "@radix-ui/react-switch";
import * as React from "react";

import { cn } from "@/lib/utils";

/** Finger-sized on touch screens, while it looks the same. */
export const Switch = React.forwardRef<
  React.ElementRef<typeof SwitchPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SwitchPrimitive.Root>
>(({ className, ...props }, ref) => (
  <SwitchPrimitive.Root
    ref={ref}
    className={cn(
      "group/switch grid h-6 w-10 shrink-0 cursor-pointer place-items-center rounded-full outline-none disabled:opacity-50 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11",
      className,
    )}
    {...props}
  >
    <span className="block h-6 w-10 rounded-full bg-secondary p-0.5 transition-colors group-focus-visible/switch:ring-2 group-focus-visible/switch:ring-ring group-focus-visible/switch:ring-offset-2 group-focus-visible/switch:ring-offset-background group-data-[state=checked]/switch:bg-primary">
      <SwitchPrimitive.Thumb className="block size-5 rounded-full bg-muted-foreground transition-transform data-[state=checked]:translate-x-4 data-[state=checked]:bg-primary-foreground" />
    </span>
  </SwitchPrimitive.Root>
));
Switch.displayName = SwitchPrimitive.Root.displayName;
