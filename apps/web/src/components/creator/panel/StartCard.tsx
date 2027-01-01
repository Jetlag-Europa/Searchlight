import { ChevronLeft, ChevronRight, FolderOpen, Pencil, Pentagon, Ticket } from "lucide-react";
import { type ComponentProps, useEffect } from "react";

import { onceSheetRests } from "@/components/creator/area/finishArea";
import { openImport } from "@/components/creator/import/flow";
import { $import } from "@/components/creator/import/importState";
import { coversMap } from "@/components/creator/map/covered";
import { showSpot } from "@/components/creator/map/mapState";
import { GamePicker } from "@/components/creator/panel/GamePicker";
import { PlaceSearch } from "@/components/creator/panel/PlaceSearch";
import { RecentMaps } from "@/components/creator/panel/RecentMaps";
import { TicketPart, TicketPicker, useTickets } from "@/components/creator/panel/TicketPicker";
import { FLOATING } from "@/components/creator/ui";
import { Button } from "@/components/ui/button";
import { useIsMobile } from "@/hooks/use-mobile";
import { type PlaceSuggestion, startMap } from "@/lib/creator/build/build";
import { $ui, openPanel, usePanel } from "@/lib/creator/state/store";
import { cn } from "@/lib/utils";

/** Draws the play area by hand, around a place or wherever the map is. */
function draw(around?: PlaceSuggestion): void {
  $ui.set({ ...$ui.get(), panel: { id: "area" }, tool: { id: "draw-area", cut: false } });
  if (!around) return;
  const [lng, lat] = around.at;
  onceSheetRests(() => showSpot({ lng, lat, bounds: around.bounds }));
}

/** The place is left when a file was opened before its outline came. */
const startUnlessImporting: typeof startMap = (...map) => {
  if (!$import.get()) startMap(...map);
};

const leavePage = () => openPanel({ id: "home" });

/** The first screen: pick a place and the map gets made. Everything else is a way around that. */
export function StartCard() {
  const panel = usePanel();
  const tickets = useTickets();
  const isMobile = useIsMobile();
  useEffect(() => () => $ui.setKey("preview", null), []);
  return (
    <>
      {!isMobile && (
        <a
          href="/"
          className={cn(
            FLOATING,
            "absolute left-3 top-3 z-[1005] flex h-11 items-center gap-2 pl-3 pr-4 font-poppins text-[15px] font-semibold outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          <ChevronLeft className="size-4 text-muted-foreground" aria-hidden /> Searchlight
        </a>
      )}
      <div
        ref={isMobile ? coversMap : undefined}
        className={cn(
          "group/start absolute z-[1005] flex flex-col",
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
          {panel.id === "games" ? (
            <GamePicker onBack={leavePage} />
          ) : panel.id === "tickets" && panel.ticket ? (
            <TicketPart ticket={panel.ticket} onStart={startUnlessImporting} onBack={leavePage} />
          ) : panel.id === "tickets" ? (
            <TicketPicker tickets={tickets} onStart={startUnlessImporting} onBack={leavePage} />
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
              <h1 className="mb-[18px] font-poppins text-[28px] font-semibold leading-tight tracking-[-0.02em] max-md:mb-3.5 max-md:text-[22px]">
                Where are you playing?
              </h1>
              <PlaceSearch tickets={tickets} onChoose={startUnlessImporting} onDraw={draw} />
              {tickets.length > 0 && (
                <button
                  type="button"
                  onClick={() => openPanel({ id: "tickets" })}
                  className={cn(
                    "mt-2 flex h-11 w-full items-center gap-2.5 rounded-lg px-3.5 text-left text-[13px] font-medium text-muted-foreground outline-none transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
                    UNLESS_SEARCHING,
                  )}
                >
                  <Ticket className="size-4" aria-hidden /> Tickets by country
                  <ChevronRight className="ml-auto size-4" aria-hidden />
                </button>
              )}
              <div className={cn("mt-3.5 grid grid-cols-3 gap-2 border-t pt-4", UNLESS_SEARCHING)}>
                <Way onClick={() => draw()}>
                  <Pentagon aria-hidden /> Draw area
                </Way>
                <Way onClick={() => openImport()}>
                  <FolderOpen aria-hidden /> {isMobile ? "Open file" : "Open a file"}
                </Way>
                <Way onClick={() => openPanel({ id: "games" })}>
                  <Pencil aria-hidden /> {isMobile ? "Edit game" : "Edit a game"}
                </Way>
              </div>
            </>
          )}
        </div>
        <div className={cn("shrink-0", UNLESS_SEARCHING)}>
          <RecentMaps />
        </div>
      </div>
    </>
  );
}

/** On phones the results leave no room for more, or their outline on the map would be covered. */
const UNLESS_SEARCHING = "max-md:group-has-[[role=option]]/start:hidden";

const Way = (props: ComponentProps<typeof Button>) => (
  <Button variant="outline" className="h-11 gap-1.5 px-1 max-lg:text-[13px]" {...props} />
);
