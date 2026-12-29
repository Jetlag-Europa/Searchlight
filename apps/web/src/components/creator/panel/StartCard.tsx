import { ChevronLeft, FolderOpen, Pencil, Pentagon } from "lucide-react";
import { type ComponentProps, useEffect, useState } from "react";

import { openImport } from "@/components/creator/import/flow";
import { coversMap } from "@/components/creator/map/covered";
import { GamePicker } from "@/components/creator/panel/GamePicker";
import { PlaceSearch } from "@/components/creator/panel/PlaceSearch";
import { RecentMaps } from "@/components/creator/panel/RecentMaps";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { $ui } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** The first screen: pick a place and the map gets made. Everything else is a way around that. */
export function StartCard() {
  const [picking, setPicking] = useState(false);
  const isMobile = useIsMobile();
  useEffect(() => () => $ui.setKey("preview", null), []);
  return (
    <>
      {!isMobile && (
        <a
          href="/"
          aria-label="Map Creator, back to Searchlight"
          className={cn(
            FLOATING,
            "absolute left-3 top-3 z-[1005] flex h-11 items-center gap-2 pl-3 pr-4 font-[Poppins] text-[15px] font-semibold outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <ChevronLeft className="size-4 text-muted-foreground" aria-hidden /> Map Creator
        </a>
      )}
      <div
        ref={isMobile ? coversMap : undefined}
        className={cn(
          "absolute z-[1005] flex flex-col",
          isMobile
            ? "inset-x-0 bottom-0 max-h-[92dvh] rounded-t-[20px] border-t border-input bg-background shadow-[0_-10px_30px_rgba(2,8,23,0.4)]"
            : "pointer-events-none bottom-4 left-6 top-[max(4.5rem,calc(50%-19rem))] w-[400px] *:pointer-events-auto lg:left-[72px] lg:w-[520px]",
        )}
      >
        <div
          className={cn(
            "min-h-0 overflow-y-auto",
            isMobile ? "px-4 pb-2 pt-6" : [FLOATING, "rounded-[20px] p-7 pb-5"],
          )}
        >
          {picking ? (
            <GamePicker onBack={() => setPicking(false)} />
          ) : (
            <>
              {isMobile && (
                <a
                  href="/"
                  className="-mt-3 mb-1 flex h-11 w-fit items-center gap-1 text-[13px] text-muted-foreground"
                >
                  <ChevronLeft className="size-4" aria-hidden /> Searchlight
                </a>
              )}
              <h1 className="mb-[18px] font-[Poppins] text-[28px] font-semibold leading-tight tracking-[-0.02em] max-md:mb-3.5 max-md:text-[22px]">
                Where are you playing?
              </h1>
              <PlaceSearch />
              <div className="mt-3.5 grid grid-cols-3 gap-2 border-t pt-4">
                <Way
                  onClick={() =>
                    $ui.set({
                      ...$ui.get(),
                      panel: { id: "area" },
                      tool: { id: "draw-area", cut: false },
                    })
                  }
                >
                  <Pentagon aria-hidden /> Draw it
                </Way>
                <Way onClick={() => openImport()}>
                  <FolderOpen aria-hidden /> {isMobile ? "Open file" : "Open a file"}
                </Way>
                <Way onClick={() => setPicking(true)}>
                  <Pencil aria-hidden /> {isMobile ? "Edit game" : "Edit a game"}
                </Way>
              </div>
            </>
          )}
        </div>
        <RecentMaps />
      </div>
    </>
  );
}

const Way = (props: ComponentProps<typeof Button>) => (
  <Button variant="outline" className="h-11 gap-1.5 px-1 max-lg:text-[13px]" {...props} />
);
