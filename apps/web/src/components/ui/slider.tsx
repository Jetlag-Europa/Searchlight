import * as SliderPrimitive from "@radix-ui/react-slider";
import * as React from "react";

import { cn } from "@/lib/utils";

/** Moves of a finger below this are part of a tap. */
const TAP_SLACK = 10;

/**
 * Radix sets the value as soon as a finger is down, even when it is about to scroll the page.
 * These handlers keep a finger from it until it has tapped or goes sideways.
 */
function useTouch() {
  const touch = React.useRef<{ id: number; x: number; y: number; isSliding: boolean } | null>(null);

  const follow = (e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return;
    const held = touch.current?.id === e.pointerId ? touch.current : null;
    if (e.type !== "pointermove" && held) touch.current = null;
    if (held && !held.isSliding && e.type !== "pointercancel") {
      const across = Math.abs(e.clientX - held.x);
      const along = Math.abs(e.clientY - held.y);
      held.isSliding =
        e.type === "pointerup"
          ? Math.max(across, along) <= TAP_SLACK
          : across > Math.max(along, TAP_SLACK);
      if (held.isSliding) e.target.dispatchEvent(new PointerEvent("pointerdown", e.nativeEvent));
    }
    if (!held?.isSliding) e.stopPropagation();
  };
  return {
    onPointerDownCapture: (e: React.PointerEvent) => {
      // The one made above is for Radix.
      if (e.pointerType === "mouse" || !e.isTrusted) return;
      touch.current ??= { id: e.pointerId, x: e.clientX, y: e.clientY, isSliding: false };
      // Touches do this by themselves; a pen lifted elsewhere would go unnoticed.
      (e.target as Element).setPointerCapture(e.pointerId);
      e.stopPropagation();
    },
    onPointerMoveCapture: follow,
    onPointerUpCapture: follow,
    onPointerCancelCapture: follow,
  };
}

/** One thumb. Give it an `aria-label`, and an `aria-valuetext` when the number alone says little. */
export const Slider = React.forwardRef<
  React.ElementRef<typeof SliderPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root>
>(({ className, "aria-label": label, "aria-valuetext": valueText, ...props }, ref) => (
  <SliderPrimitive.Root
    ref={ref}
    className={cn(
      "relative flex h-8 w-full touch-pan-y select-none items-center [@media(pointer:coarse)]:h-11",
      className,
    )}
    {...useTouch()}
    {...props}
  >
    <SliderPrimitive.Track className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-secondary">
      <SliderPrimitive.Range className="absolute h-full bg-primary" />
    </SliderPrimitive.Track>
    <SliderPrimitive.Thumb
      aria-label={label}
      aria-valuetext={valueText}
      className="relative block size-[18px] rounded-full after:absolute after:-inset-[13px] bg-primary shadow transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background active:scale-110"
    />
  </SliderPrimitive.Root>
));
Slider.displayName = SliderPrimitive.Root.displayName;
