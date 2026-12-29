import type { ReactNode } from "react";

import { coversMap } from "@/components/creator/map/covered";
import { FLOATING } from "@/components/creator/ui";
import { cn } from "@/lib/utils";

/** A bar at the bottom of the free part of the map; on phones it takes the sheet's place. */
export function MapBar({
  label,
  isAboveTools,
  children,
}: {
  label: string;
  /** Leaves room for the tool bar under it. */
  isAboveTools?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      ref={coversMap}
      role="toolbar"
      aria-label={label}
      className={cn(
        FLOATING,
        "absolute z-[1005] flex items-center p-1.5 text-[13px] animate-in fade-in-0 motion-reduce:animate-none",
        "md:left-[calc(50%+186px)] md:w-max md:max-w-[min(680px,calc(100vw-396px))] md:-translate-x-1/2 md:flex-wrap md:justify-center md:gap-1.5",
        isAboveTools ? "md:bottom-[84px]" : "md:bottom-4",
        "max-md:inset-x-0 max-md:bottom-0 max-md:z-[1010] max-md:flex-col max-md:gap-2 max-md:rounded-b-none max-md:rounded-t-[20px] max-md:p-3 max-md:pb-[max(0.75rem,env(safe-area-inset-bottom))] max-md:slide-in-from-bottom-16",
      )}
    >
      {children}
    </div>
  );
}
